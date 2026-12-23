import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_STATUS_REFRESH_MS,
  AGENT_STATUS_TIMEOUT_MS,
  createAgentStatusService,
  type AgentState,
  type AgentStatusService,
} from "../../src/agents/index.ts";
import { defaultAgentUse, nextDefaultAgent } from "../../src/agents/status.ts";
import { grokWhoamiState } from "../../src/agents/status.ts";
import { findGit, type GitFinderHost } from "../../src/platform/git-program.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

function writeProgram(bin: string, name: string, script: string): void {
  mkdirSync(bin, { recursive: true });
  const path = join(bin, name);
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

function scriptFor(agent: string, state: "logged-in" | "needs-login" | "unknown"): string {
  if (agent === "grok") {
    if (state === "logged-in") return "#!/bin/sh\nprintf '%s\\n' '✓ Logged in as person@example.com'\n";
    if (state === "needs-login") return "#!/bin/sh\nprintf '%s\\n' 'Not logged in: run grok login' >&2\n";
    return "#!/bin/sh\nprintf '%s\\n' 'something else'\n";
  }
  if (state === "logged-in") return "#!/bin/sh\nexit 0\n";
  if (state === "needs-login") return "#!/bin/sh\nexit 1\n";
  return "#!/bin/sh\nexit 3\n";
}

async function serviceAt(root: string, options: Parameters<typeof createAgentStatusService>[0] = {}): Promise<{
  service: AgentStatusService;
  bin: string;
}> {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const service = createAgentStatusService({
    home: join(root, "home"),
    userHome: join(root, "user"),
    path: bin,
    folders: [],
    cwd: root,
    git: () => "/usr/bin/git",
    ...options,
  });
  return { service, bin };
}

async function settled(
  service: AgentStatusService,
  agent: string,
  expected: AgentState,
  model?: string,
): Promise<ReturnType<AgentStatusService["read"]>> {
  const done = Promise.withResolvers<void>();
  const stop = service.watch(() => {
    if (service.read(agent, model).state !== "checking") done.resolve();
  });
  const first = service.read(agent, model);
  if (first.state !== "checking") {
    stop();
    return first;
  }
  await done.promise;
  stop();
  return service.read(agent, model);
}

interface Row {
  readonly agent: string;
  readonly state: "logged-in" | "needs-login" | "not-installed" | "unknown";
  readonly installed: boolean;
  readonly loginCommand?: string;
  readonly loginCheck?: string;
  readonly installCommand: string;
  readonly installUrl: string;
}

const INSTALL = {
  claude: {
    installCommand: "curl -fsSL https://claude.ai/install.sh | bash",
    installUrl: "https://code.claude.com/docs/en/setup",
  },
  codex: {
    installCommand: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
    installUrl: "https://learn.chatgpt.com/docs/codex/cli",
  },
  pi: {
    installCommand: "curl -fsSL https://pi.dev/install.sh | sh",
    installUrl: "https://pi.dev/",
  },
  grok: {
    installCommand: "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
    installUrl: "https://docs.grok.com/build/overview",
  },
  agy: {
    installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    installUrl: "https://antigravity.google/docs/cli",
  },
} as const;

const LOGIN = {
  claude: { loginCommand: "claude auth login", loginCheck: "claude auth status" },
  codex: { loginCommand: "codex login", loginCheck: "codex login status" },
  pi: { loginCommand: "pi auth login opencode-go", loginCheck: "pi auth check --provider opencode-go" },
  grok: { loginCommand: "grok login", loginCheck: "grok whoami" },
  agy: { loginCommand: "agy login", loginCheck: "agy login --status" },
} as const;

const ROWS: readonly Row[] = (["claude", "codex", "pi", "grok", "agy"] as const).flatMap((agent) => {
  const states: readonly Row["state"][] =
    agent === "pi"
      ? ["logged-in", "needs-login", "unknown"]
      : ["logged-in", "needs-login", "not-installed", "unknown"];
  return states.map((state) => ({
    agent,
    state,
    installed: state !== "not-installed",
    ...LOGIN[agent],
    ...INSTALL[agent],
  }));
});

describe("the agents' status", () => {
  test.each([...ROWS])("$agent is $state with its own stand-in program", async (row) => {
    const root = await tempRoot();
    const clock = manualClock();
    const { service, bin } = await serviceAt(root, { clock });
    try {
      if (row.state !== "not-installed") {
        writeProgram(bin, row.agent, scriptFor(row.agent, row.state));
      }
      const status = await settled(service, row.agent, row.state);
      expect(status).toEqual({
        state: row.state,
        installed: row.installed,
        loginCommand: row.loginCommand,
        loginCheck: row.loginCheck,
        installCommand: row.installCommand,
        installUrl: row.installUrl,
      });
    } finally {
      service.close();
    }
  });

  test("pi is never not installed and its login names the configured provider, or opencode-go by default", async () => {
    const root = await tempRoot();
    const clock = manualClock();
    const { service, bin } = await serviceAt(root, { clock });
    try {
      const absent = service.read("pi");
      expect(absent).toMatchObject({
        state: "unknown",
        installed: true,
        loginCommand: "pi auth login opencode-go",
        loginCheck: "pi auth check --provider opencode-go",
      });
      writeProgram(
        bin,
        "pi",
        "#!/bin/sh\n[ \"$1\" = auth ] && [ \"$2\" = check ] && [ \"$3\" = --provider ] && [ \"$4\" = xai ] && exit 0\nexit 1\n",
      );
      clock.advance(AGENT_STATUS_REFRESH_MS);
      const done = Promise.withResolvers<void>();
      const stop = service.watch(() => {
        if (service.read("pi", "xai/grok-4.7").state !== "checking") done.resolve();
      });
      expect(service.read("pi", "xai/grok-4.7").state).toBe("unknown");
      await done.promise;
      stop();
      const found = service.read("pi", "xai/grok-4.7");
      expect(found).toMatchObject({
        state: "logged-in",
        installed: true,
        loginCommand: "pi auth login xai",
        loginCheck: "pi auth check --provider xai",
      });
    } finally {
      service.close();
    }
  });

  test("an agent with no way to say has the state unknown, not logged in", async () => {
    const root = await tempRoot();
    const clock = manualClock();
    const { service, bin } = await serviceAt(root, { clock });
    try {
      writeProgram(bin, "radian", "#!/bin/sh\nexit 0\n");
      expect(service.read("radian")).toEqual({ state: "unknown", installed: true });
    } finally {
      service.close();
    }
  });

  test("a program that hangs is stopped at the time limit and its state is unknown", async () => {
    const root = await tempRoot();
    const clock = manualClock();
    const { service, bin } = await serviceAt(root, { clock, timeoutMs: 1_000, refreshMs: 5_000 });
    const pidFile = join(root, "pid");
    writeProgram(bin, "claude", `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 30\n`);
    try {
      const first = service.read("claude");
      expect(first.state).toBe("checking");
      const done = Promise.withResolvers<void>();
      const stop = service.watch(() => {
        if (service.read("claude").state === "unknown") done.resolve();
      });
      await clock.when(() => clock.timers.some((timer) => timer.ms === 1_000));
      clock.fireTimeoutsOf(1_000);
      await done.promise;
      stop();
      expect(service.read("claude").state).toBe("unknown");
    } finally {
      service.close();
    }
  });

  test("it does not poll while nobody holds a watch, and stops its timer when the last hold goes", async () => {
    const root = await tempRoot();
    const clock = manualClock();
    const { service } = await serviceAt(root, { clock });
    try {
      service.read("claude");
      expect(clock.timers.filter((timer) => timer.ms === AGENT_STATUS_REFRESH_MS)).toHaveLength(0);
      const stopWatch = service.watch(() => undefined);
      service.read("claude");
      expect(clock.timers.filter((timer) => timer.ms === AGENT_STATUS_REFRESH_MS)).toHaveLength(0);
      const stopHold = service.hold();
      expect(clock.timers.filter((timer) => timer.ms === AGENT_STATUS_REFRESH_MS)).toHaveLength(1);
      stopHold();
      expect(clock.timers.filter((timer) => timer.ms === AGENT_STATUS_REFRESH_MS)).toHaveLength(0);
      stopWatch();
    } finally {
      service.close();
    }
  });

  test("grok whoami text says signed out, signed in, or unknown", () => {
    expect(grokWhoamiState("✓ Logged in as person@example.com")).toBe("logged-in");
    expect(grokWhoamiState("Logged in as person@example.com")).toBe("logged-in");
    expect(grokWhoamiState("Not logged in: no credential")).toBe("needs-login");
    expect(grokWhoamiState("not signed in; run grok login")).toBe("needs-login");
    expect(grokWhoamiState("authentication required")).toBe("needs-login");
    expect(grokWhoamiState("something else")).toBe("unknown");
    expect(grokWhoamiState("")).toBe("unknown");
  });

  test("pi found in a usual folder is run by its absolute path with a short PATH", async () => {
    const root = await tempRoot();
    const clock = manualClock();
    const userHome = join(root, "user");
    const agent = join(userHome, ".pi", "agent");
    const launcher = join(agent, "bin", "pi");
    mkdirSync(join(agent, "bin"), { recursive: true });
    writeFileSync(launcher, "#!/bin/sh\n[ \"$1\" = auth ] && [ \"$2\" = check ] && exit 0\nexit 1\n");
    chmodSync(launcher, 0o755);
    const version = "1.10.0";
    const pkg = join(agent, "install", "releases", version, "node_modules", "@earendil-works", "pi-coding-agent");
    mkdirSync(join(pkg, "dist", "bundle"), { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "@earendil-works/pi-coding-agent", version, exports: { ".": "./dist/index.js" }, bin: { pi: "dist/bundle/cli.js" } }),
    );
    writeFileSync(join(pkg, "dist", "index.js"), "");
    writeFileSync(join(pkg, "dist", "bundle", "cli.js"), "#!/usr/bin/env node\n");
    mkdirSync(join(agent, "install"), { recursive: true });
    writeFileSync(join(agent, "install", "current-version"), `${version}\n`);
    const { service } = await serviceAt(root, {
      clock,
      path: "",
      userHome,
      folders: [],
      env: { PATH: "/usr/bin:/bin" },
    });
    try {
      expect(service.read("pi")).toMatchObject({ state: "checking", installed: true });
      const status = await settled(service, "pi", "logged-in");
      expect(status).toMatchObject({ state: "logged-in", installed: true });
      expect(status.loginCommand).toStartWith("pi auth login ");
    } finally {
      service.close();
    }
  });

  test.each([126, 127])("when the check of the pi on PATH ends %i, operad's own pi answers and is the one to log in with", async (code) => {
    const root = await tempRoot();
    const clock = manualClock();
    const pkg = join(root, "home", "plugins", "node_modules", "@earendil-works", "pi-coding-agent");
    mkdirSync(join(pkg, "dist"), { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "1.10.0", exports: { ".": "./dist/index.js" }, bin: { pi: "dist/cli.js" } }),
    );
    writeFileSync(join(pkg, "dist", "index.js"), "");
    // Its own pi says it needs a login.
    writeFileSync(join(pkg, "dist", "cli.js"), "process.exit(process.argv[2] === \"auth\" ? 1 : 0);\n");
    const { service, bin } = await serviceAt(root, { clock });
    writeProgram(bin, "pi", `#!/bin/sh\nexit ${code}\n`);
    try {
      const status = await settled(service, "pi", "needs-login");
      expect(status.state).toBe("needs-login");
      expect(status.loginCommand).toContain(join(pkg, "dist", "cli.js"));
      expect(status.loginCommand).toEndWith(" auth login opencode-go");
      expect(status.loginCheck).toContain(join(pkg, "dist", "cli.js"));
    } finally {
      service.close();
    }
  });

  test("a program installed in a usual folder after the server started is found with a short PATH", async () => {
    const root = await tempRoot();
    const clock = manualClock();
    const bin = join(root, ".local", "bin");
    const { service } = await serviceAt(root, { clock, path: "", folders: [bin] });
    try {
      expect(service.read("claude")).toMatchObject({ state: "not-installed", installed: false });
      writeProgram(bin, "claude", "#!/bin/sh\nexit 0\n");
      clock.advance(AGENT_STATUS_REFRESH_MS);
      expect(service.read("claude").installed).toBe(true);
      const status = await settled(service, "claude", "logged-in");
      expect(status).toMatchObject({ state: "logged-in", installed: true });
    } finally {
      service.close();
    }
  });

  test("with no folders given, a program in a usual folder of the person's home is found", async () => {
    const root = await tempRoot();
    const userHome = join(root, "user");
    writeProgram(join(userHome, ".local", "bin"), "agy", "#!/bin/sh\nexit 0\n");
    const { service } = await serviceAt(root, { clock: manualClock(), path: "", userHome, folders: undefined });
    try {
      expect(await settled(service, "agy", "logged-in")).toMatchObject({ state: "logged-in", installed: true });
    } finally {
      service.close();
    }
  });

  test("on a Mac a git stub is missing, asks xcode-select -p and never opens the installer", async () => {
    const root = await tempRoot();
    const clock = manualClock();
    const runs: string[][] = [];
    const host: GitFinderHost = {
      platform: "darwin",
      env: { PATH: "" },
      which: () => "/usr/bin/git",
      exists: (path) => path === "/usr/bin/git",
      run: (cmd) => {
        runs.push([...cmd]);
        return { code: 2, out: "" };
      },
    };
    const { service } = await serviceAt(root, {
      clock,
      platform: "darwin",
      git: () => findGit(host),
    });
    try {
      expect(service.readGit()).toEqual({ installed: false, installCommand: "xcode-select --install" });
      expect(runs).toEqual([["/usr/bin/xcode-select", "-p"]]);
    } finally {
      service.close();
    }
  });

  test("the default time limit is short enough for one program", () => {
    expect(AGENT_STATUS_TIMEOUT_MS).toBeGreaterThan(0);
    expect(AGENT_STATUS_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });
});

describe("what may be done with an agent", () => {
  const byDefault = { agents: {}, noFile: true } as const;
  test.each([
    ["logged-in", "use"],
    ["unknown", "use"],
    ["checking", "wait"],
    ["needs-login", "leave"],
    ["not-installed", "leave"],
  ] as const)("one there by default that is %s: %s", (state, use) => {
    expect(defaultAgentUse(byDefault, "codex", () => state)).toBe(use);
  });

  test("one of a home with a file, or one that is not a default, is used and its state is not asked", () => {
    const unasked = (): never => {
      throw new Error("asked");
    };
    expect(defaultAgentUse({ agents: {} }, "codex", unasked)).toBe("use");
    expect(defaultAgentUse(byDefault, "radian", unasked)).toBe("use");
  });

  test("a project's chat takes the first that is not left, else the first whose program is here", () => {
    const left = (names: readonly string[]) => (agent: string) => (names.includes(agent) ? "leave" : "use");
    const none = left(["claude", "pi", "codex", "grok", "agy"]);
    expect(nextDefaultAgent(left(["claude", "pi"]), () => true)).toBe("codex");
    expect(nextDefaultAgent(none, (agent) => agent === "pi")).toBe("pi");
    expect(nextDefaultAgent(none, () => false)).toBe("claude");
  });
});
