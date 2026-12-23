// Whether each agent is installed and logged in, asked of its own program in
// the background. A reader gets what is known now and never waits: a program
// that is not there is reported at once, and an installed one is asked through
// its own status command with a time limit. A program that cannot say, or did
// not answer, has the state `unknown`; nobody is called logged in by a guess.
// No credential file, no Keychain and no token is read here, and no output of
// a status command is kept or returned.
//
// The install commands are the ones each maker's own documentation gives for
// macOS today, with the page they came from.

import { homedir, tmpdir } from "node:os";
import { findOnPath, findProgram, isCommandPath, runLine, systemClock, type Clock, type CommandProgram } from "../platform/index.ts";
import { findGit } from "../platform/git-program.ts";
import { DEFAULT_PI_COMMAND, findPi, signInCommandFor, type PiInstall } from "./pi/pi-install.ts";
import { DEFAULT_AGENT_NAMES, type AgentsSettings } from "./settings.ts";
import { AGENT_PROGRAMS, agentSearchPath, findAgentProgram } from "./programs.ts";

// What an agent's status is now.
export type AgentState = "logged-in" | "needs-login" | "not-installed" | "checking" | "unknown";
type LoginState = Exclude<AgentState, "not-installed" | "checking">;

// What is known of one agent.
export interface AgentStatus {
  readonly state: AgentState;
  readonly installed: boolean;
  readonly loginCommand?: string | undefined;
  // The command its own program is asked with; absent when it cannot say.
  readonly loginCheck?: string | undefined;
  readonly installCommand?: string | undefined;
  readonly installUrl?: string | undefined;
}

// What may be done with an agent: `use` it, `wait` for its first login check, or `leave` it, being not installed
// or not logged in. Only an agent that is there by default is ever left or waited for.
export type DefaultAgentUse = "use" | "wait" | "leave";

export function defaultAgentUse(settings: AgentsSettings, agent: string, state: (agent: string) => AgentState): DefaultAgentUse {
  if (settings.noFile !== true || !DEFAULT_AGENT_NAMES.includes(agent)) return "use";
  const now = state(agent);
  if (now === "checking") return "wait";
  return now === "not-installed" || now === "needs-login" ? "leave" : "use";
}

// The default agent a project's chat takes: the first that is not left, else the first whose program is here.
export function nextDefaultAgent(use: (agent: string) => DefaultAgentUse, installed: (agent: string) => boolean): string | undefined {
  return DEFAULT_AGENT_NAMES.find((agent) => use(agent) !== "leave") ?? DEFAULT_AGENT_NAMES.find(installed) ?? DEFAULT_AGENT_NAMES[0];
}

// Whether a git that runs is there, and on a Mac how to install one.
export interface GitStatus {
  readonly installed: boolean;
  readonly installCommand?: string | undefined;
}

// How long one agent's status command may take.
export const AGENT_STATUS_TIMEOUT_MS = 5_000;

// How often statuses are asked again while a client follows the change stream.
export const AGENT_STATUS_REFRESH_MS = 5_000;

interface AgentSetup {
  readonly loginCommand: string;
  // What its own status command is called, or undefined when the agent has no way to say.
  readonly checkName?: string | undefined;
  readonly installCommand?: string | undefined;
  readonly installUrl: string;
}

// The install commands and their pages, looked up in each maker's own documentation for macOS.
const SETUP: Readonly<Record<string, AgentSetup>> = {
  claude: {
    loginCommand: "claude auth login",
    checkName: "auth status",
    // https://code.claude.com/docs/en/setup#install-claude-code
    installCommand: "curl -fsSL https://claude.ai/install.sh | bash",
    installUrl: "https://code.claude.com/docs/en/setup",
  },
  codex: {
    loginCommand: "codex login",
    checkName: "login status",
    // https://learn.chatgpt.com/docs/codex/cli#1-install-codex
    installCommand: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    installUrl: "https://learn.chatgpt.com/docs/codex/cli",
  },
  pi: {
    loginCommand: "pi auth login",
    checkName: "auth check",
    // https://pi.dev/ and the bundled quickstart of @earendil-works/pi-coding-agent
    installCommand: "curl -fsSL https://pi.dev/install.sh | sh",
    installUrl: "https://pi.dev/",
  },
  grok: {
    loginCommand: "grok login",
    checkName: "whoami",
    // https://docs.grok.com/build/overview#install
    installCommand: "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
    installUrl: "https://docs.grok.com/build/overview",
  },
  agy: {
    loginCommand: "agy login",
    checkName: "login --status",
    // https://antigravity.google/docs/cli
    installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    installUrl: "https://antigravity.google/docs/cli",
  },
};

// The provider pi's login names: the configured model's, else the one operad uses by default.
export function piLoginProvider(model: string | undefined): string {
  if (model !== undefined) {
    const slash = model.indexOf("/");
    if (slash > 0) {
      const provider = model.slice(0, slash).trim();
      if (provider.length > 0) return provider;
    }
  }
  return "opencode-go";
}

function shellWord(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}

interface RunOutcome {
  readonly code: number | null;
  readonly tail: string;
}

async function runStatus(
  argv: readonly string[],
  timeoutMs: number,
  clock: Clock,
  cwd: string,
  signal: AbortSignal,
  env?: Readonly<Record<string, string>>,
): Promise<RunOutcome | undefined> {
  const line = argv.map(shellWord).join(" ");
  try {
    const outcome = await runLine({ line, cwd, signal, timeoutMs, clock, ...(env === undefined ? {} : { env }) });
    if (outcome.spawnError !== undefined || outcome.timedOut || outcome.cancelled || outcome.stalled) return undefined;
    return { code: outcome.exitCode, tail: outcome.tail.join("\n") };
  } catch {
    return undefined;
  }
}

function exitState(code: number | null, loggedIn: number, needsLogin: readonly number[]): LoginState {
  if (code === loggedIn) return "logged-in";
  if (code !== null && needsLogin.includes(code)) return "needs-login";
  return "unknown";
}

const GROK_SIGNED_OUT = /not logged in|not signed in|not authenticated|authentication required|run [`'"]?grok login/i;
const GROK_LOGGED_IN = /logged in as|✓/i;

// What `grok whoami` says of the person: signed out, signed in, or something this does not know.
export function grokWhoamiState(text: string): LoginState {
  if (GROK_SIGNED_OUT.test(text)) return "needs-login";
  if (GROK_LOGGED_IN.test(text)) return "logged-in";
  return "unknown";
}

function grokState(outcome: RunOutcome): LoginState {
  const state = grokWhoamiState(outcome.tail);
  if (state === "logged-in" && outcome.code !== 0) return "unknown";
  return state;
}

// Options of the status service; a test injects its own programs, clock and folders.
export interface AgentStatusOptions {
  // The operad home, where pi may be installed.
  readonly home?: string | undefined;
  // The person's home folder, for the usual program folders.
  readonly userHome?: string | undefined;
  // The PATH to search first; defaults to the process's own.
  readonly path?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  // Replaces the usual folders agents are installed in.
  readonly folders?: readonly string[] | undefined;
  // The clock the time limit and refresh wait on.
  readonly clock?: Clock | undefined;
  readonly timeoutMs?: number | undefined;
  readonly refreshMs?: number | undefined;
  // The folder a status command is started in; defaults to the machine's temporary folder.
  readonly cwd?: string | undefined;
  // Whether git is there; defaults to `findGit`.
  readonly git?: (() => string | undefined) | undefined;
  // The configured model of an agent, for pi's provider.
  readonly modelOf?: ((agent: string) => string | undefined) | undefined;
  // The environment a status command runs with; defaults to the process's own.
  readonly env?: Readonly<Record<string, string>> | undefined;
}

interface Entry {
  installed?: boolean | undefined;
  loginState?: LoginState | undefined;
  checkedAt?: number | undefined;
  running: boolean;
}

// The reader and watcher of the agents' statuses.
export interface AgentStatusService {
  // What is known of one agent now; starts its question in the background when one is due.
  read(agent: string, model?: string | undefined): AgentStatus;
  // Whether a git that runs is there now.
  readGit(): GitStatus;
  // Calls `listener` when a status changes; it does not start the refresh timer.
  watch(listener: () => void): () => void;
  // Keeps the statuses asked again until the returned function is called.
  hold(): () => void;
  close(): void;
}

export function createAgentStatusService(options: AgentStatusOptions = {}): AgentStatusService {
  const platform = options.platform ?? process.platform;
  const clock = options.clock ?? systemClock;
  const now = (): number => clock.now?.() ?? Date.now();
  const timeoutMs = options.timeoutMs ?? AGENT_STATUS_TIMEOUT_MS;
  const refreshMs = options.refreshMs ?? AGENT_STATUS_REFRESH_MS;
  const cwd = options.cwd ?? tmpdir();
  const home = options.home;
  const userHome = options.userHome ?? homedir();
  const basePath = options.path ?? process.env.PATH ?? "";
  const searchPath = agentSearchPath(basePath, userHome, platform, options.folders);
  const entries = new Map<string, Entry>();
  const models = new Map<string, string | undefined>();
  const listeners = new Set<() => void>();
  let holds = 0;
  const abort = new AbortController();
  let timer: unknown;
  let closed = false;
  let gitShown: boolean | undefined;

  const setupOf = (agent: string): AgentSetup | undefined => SETUP[agent];

  const programOf = (agent: string): CommandProgram | undefined => {
    if (agent === "fake") return undefined;
    return findAgentProgram(agent, {
      path: basePath,
      home: userHome,
      platform,
      cwd,
      ...(options.folders === undefined ? {} : { folders: options.folders }),
    });
  };

  // Set while the pi on PATH does not run and the one that comes with operad answers for it.
  let ownPi = false;
  // With no PATH to search, pi's lookup gives the one that comes with operad.
  const piPath = (): string => (ownPi ? "" : searchPath);

  const piInstallOf = (path: string): PiInstall | undefined => {
    try {
      return findPi(DEFAULT_PI_COMMAND, { path, home, platform, cwd });
    } catch {
      return undefined;
    }
  };

  const locatedWords = (command: string): readonly string[] | undefined => {
    const located = findOnPath(command, searchPath, cwd);
    if (located !== undefined) {
      const found = findProgram(located.path, { platform, path: searchPath, cwd });
      return found === undefined ? [located.path] : [...found.argv];
    }
    const found = findProgram(command, { platform, path: searchPath, cwd });
    return found === undefined ? undefined : [...found.argv];
  };

  const piWords = (): readonly string[] | undefined => {
    const install = piInstallOf(searchPath);
    if (install !== undefined) {
      if (isCommandPath(install.command, platform)) return [install.command, ...install.args];
      const words = locatedWords(install.command);
      if (words !== undefined) return [...words, ...install.args];
    }
    return locatedWords(DEFAULT_PI_COMMAND);
  };

  const providerOf = (agent: string): string => {
    const model = models.get(agent) ?? options.modelOf?.(agent);
    return piLoginProvider(model);
  };

  const loginCommandOf = (agent: string): string | undefined => {
    const setup = setupOf(agent);
    if (setup === undefined) return undefined;
    if (agent !== "pi") return setup.loginCommand;
    return signInCommandFor(providerOf(agent), DEFAULT_PI_COMMAND, {
      path: piPath(),
      ...(home === undefined ? {} : { home }),
      platform,
      cwd,
    });
  };

  const loginCheckOf = (agent: string): string | undefined => {
    const setup = setupOf(agent);
    if (setup?.checkName === undefined) return undefined;
    if (agent !== "pi") return `${AGENT_PROGRAMS[agent] ?? agent} ${setup.checkName}`;
    const base = signInCommandFor(undefined, DEFAULT_PI_COMMAND, {
      path: piPath(),
      ...(home === undefined ? {} : { home }),
      platform,
      cwd,
    });
    return `${base} auth check --provider ${providerOf(agent)}`;
  };

  const statusOf = (agent: string, entry: Entry): AgentStatus => {
    const setup = setupOf(agent);
    const installed = entry.installed === true;
    const state: AgentState = !installed
      ? "not-installed"
      : setup === undefined || setup.checkName === undefined
        ? "unknown"
        : (entry.loginState ?? "checking");
    const loginCommand = loginCommandOf(agent);
    const loginCheck = loginCheckOf(agent);
    return {
      state,
      installed,
      ...(loginCommand === undefined ? {} : { loginCommand }),
      ...(loginCheck === undefined ? {} : { loginCheck }),
      ...(setup === undefined ? {} : { installUrl: setup.installUrl }),
      ...(setup?.installCommand === undefined ? {} : { installCommand: setup.installCommand }),
    };
  };

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A listener that failed does not stop the others.
      }
    }
  };

  const previousState = (agent: string, entry: Entry): AgentState => statusOf(agent, entry).state;

  const ask = async (agent: string, entry: Entry): Promise<void> => {
    if (entry.running || closed) return;
    entry.running = true;
    try {
      const setup = setupOf(agent);
      const before = previousState(agent, entry);
      if (agent === "fake") {
        entry.installed = true;
        entry.loginState = "unknown";
      } else if (agent === "pi") {
        // pi comes with operad: never not installed.
        entry.installed = true;
        if (setup?.checkName === undefined) {
          entry.loginState = "unknown";
        } else {
          const words = piWords();
          const provider = providerOf(agent);
          const check = async (program: readonly string[]): Promise<RunOutcome | undefined> =>
            await runStatus([...program, "auth", "check", "--provider", provider], timeoutMs, clock, cwd, abort.signal, options.env);
          let outcome = words === undefined ? undefined : await check(words);
          // 126 and 127: its program did not run, such as one whose node is not there.
          const own = outcome?.code === 126 || outcome?.code === 127 ? piInstallOf("") : undefined;
          if (own !== undefined) outcome = await check([own.command, ...own.args]);
          ownPi = own !== undefined;
          entry.loginState = outcome === undefined ? "unknown" : exitState(outcome.code, 0, [1, 2]);
        }
      } else {
        const found = programOf(agent);
        entry.installed = found !== undefined;
        if (found === undefined) {
          entry.loginState = undefined;
        } else if (setup?.checkName === undefined) {
          entry.loginState = "unknown";
        } else if (agent === "grok") {
          const args = setup.checkName.split(" ");
          const outcome = await runStatus([...found.argv, ...args], timeoutMs, clock, cwd, abort.signal, options.env);
          entry.loginState = outcome === undefined ? "unknown" : grokState(outcome);
        } else {
          const args = setup.checkName.split(" ");
          const outcome = await runStatus([...found.argv, ...args], timeoutMs, clock, cwd, abort.signal, options.env);
          entry.loginState = outcome === undefined ? "unknown" : exitState(outcome.code, 0, [1]);
        }
      }
      entry.checkedAt = now();
      if (!closed && before !== previousState(agent, entry)) notify();
    } finally {
      entry.running = false;
    }
  };

  const gitStatus = (): GitStatus => {
    const found = (options.git ?? (() => findGit()))();
    return {
      installed: found !== undefined,
      ...(platform === "darwin" ? { installCommand: "xcode-select --install" } : {}),
    };
  };

  const refresh = (): void => {
    if (closed) return;
    for (const [agent, entry] of entries) {
      if (!entry.running) void ask(agent, entry);
    }
    const git = gitStatus();
    if (gitShown !== undefined && gitShown !== git.installed) notify();
    gitShown = git.installed;
  };

  const arm = (): void => {
    if (closed || holds === 0 || entries.size === 0 || timer !== undefined) return;
    timer = clock.setTimeout(() => {
      timer = undefined;
      if (closed || holds === 0 || entries.size === 0) return;
      refresh();
      arm();
    }, refreshMs);
  };

  const stopTimer = (): void => {
    if (timer === undefined) return;
    clock.clearTimeout(timer);
    timer = undefined;
  };

  return {
    read(agent, model) {
      models.set(agent, model);
      let entry = entries.get(agent);
      if (entry === undefined) {
        entry = { running: false };
        entries.set(agent, entry);
      }
      // A missing program is cheap to look up again, so a program that appeared is seen on the next read too.
      const before = previousState(agent, entry);
      if (agent === "pi" || agent === "fake") {
        entry.installed = true;
      } else if (!entry.running) {
        const found = programOf(agent);
        entry.installed = found !== undefined;
        if (!entry.installed) entry.loginState = undefined;
      }
      const due =
        entry.loginState === undefined ||
        entry.checkedAt === undefined ||
        now() - entry.checkedAt >= refreshMs;
      if (entry.installed === true && setupOf(agent)?.checkName !== undefined && !entry.running && due) {
        void ask(agent, entry);
      }
      if (before !== previousState(agent, entry)) notify();
      arm();
      return statusOf(agent, entry);
    },
    readGit() {
      const git = gitStatus();
      if (gitShown !== undefined && gitShown !== git.installed) notify();
      gitShown = git.installed;
      return git;
    },
    watch(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hold() {
      holds += 1;
      arm();
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        holds = Math.max(0, holds - 1);
        if (holds === 0) stopTimer();
      };
    },
    close() {
      if (closed) return;
      closed = true;
      stopTimer();
      abort.abort();
      holds = 0;
      listeners.clear();
      entries.clear();
    },
  };
}
