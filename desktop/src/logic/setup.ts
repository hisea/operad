// The agents' card of the first run and of Settings > Agents, and when the
// first run's page shows (the Setup boards). No view here: which state gives
// which row, and the reading and watching of what the server says of the
// agents (`/v1/settings/agents`).
import { OperadApiError, type AgentSetting, type AgentSettingsList, type AgentState, type OperadClient } from "../api/operad-api";
import { followStream } from "./chatstate";
import { Answers } from "./changes";

/** The agents the first run's page lists, in the boards' order. radian is never asked for there. */
export const SETUP_AGENTS: readonly string[] = ["claude", "codex", "pi", "grok", "agy"];

/** Each agent's name as its maker writes it. */
const TITLES: Readonly<Record<string, string>> = { claude: "Claude", codex: "Codex", pi: "pi", grok: "Grok", agy: "Antigravity" };

/** Where the server's commands run: a Terminal here can log in only on this computer's server. */
export type ServerPlace = "this-computer" | "elsewhere";

export interface AgentRow {
  readonly agent: string;
  readonly title: string;
  readonly state: AgentState;
  /** pi needs no program of its own. */
  readonly comesWithOperad: boolean;
  /** The command the Log in button runs, shown under the name. */
  readonly logIn?: string;
  /** A command the person copies and runs themselves. */
  readonly run?: string;
}

function rowOf(agent: AgentSetting, state: AgentState, place: ServerPlace): AgentRow {
  // A state that cannot be told gets the login too: it is all the person can do from the row.
  const login = state === "needs-login" || state === "unknown" ? agent.loginCommand : undefined;
  const run = state === "not-installed" ? agent.installCommand : place === "elsewhere" ? login : undefined;
  return {
    agent: agent.name,
    title: TITLES[agent.name] ?? agent.name,
    state,
    comesWithOperad: agent.name === "pi",
    ...(login === undefined || place === "elsewhere" ? {} : { logIn: login }),
    ...(run === undefined ? {} : { run }),
  };
}

/**
 * A login command as a person reads it. pi's own program is named by two long
 * paths (its Bun or node, and its file): it is shown as `pi`. What runs, and
 * what a person copies, stays the whole command.
 */
export function shownCommand(command: string): string {
  const provider = /[\\/]pi-coding-agent[\\/][^'"]*[\\/]cli\.js['"]? auth login (\S+)$/.exec(command)?.[1];
  return provider === undefined ? command : `pi auth login ${provider}`;
}

/** Where the server of a connection runs, as a Log in needs to know it. */
export function serverPlace(state: { readonly kind: "local" | "remote" }): ServerPlace {
  return state.kind === "local" ? "this-computer" : "elsewhere";
}

/** A row for each agent the server tells the state of, the known ones first in the boards' order. An older server tells none. */
export function agentRows(list: AgentSettingsList, place: ServerPlace): readonly AgentRow[] {
  const at = (name: string): number => {
    const found = SETUP_AGENTS.indexOf(name);
    return found < 0 ? SETUP_AGENTS.length : found;
  };
  return [...list.agents]
    .sort((left, right) => at(left.name) - at(right.name))
    .flatMap((agent) => (agent.state === undefined ? [] : [rowOf(agent, agent.state, place)]));
}

/** The first run's rows: the five it sets up, and no other, whatever the settings name. */
export function setupRows(rows: readonly AgentRow[]): readonly AgentRow[] {
  return rows.filter((row) => SETUP_AGENTS.includes(row.agent));
}

/** Whether a bot can be made: an agent is logged in, or its state cannot be told. */
export function anyUsable(rows: readonly AgentRow[]): boolean {
  return rows.some((row) => row.state === "logged-in" || row.state === "unknown");
}

/** The agent the first bot is made on: the first of the rows that is logged in. */
export function readyAgent(rows: readonly AgentRow[]): string | undefined {
  return rows.find((row) => row.state === "logged-in")?.agent;
}

/**
 * The agent the first bot's form is on once the agents are read again. What the person chose stays while it is logged in;
 * else it is the first that is. None while no agent is logged in.
 */
export function firstBotAgent(rows: readonly AgentRow[], chosen: string | undefined): string | undefined {
  return rows.some((row) => row.agent === chosen && row.state === "logged-in") ? chosen : readyAgent(rows);
}

/**
 * What the New bot card of the first run holds: the first bot's name, agent and Create while an agent is logged in; else
 * the New bot button, which cannot be pressed while no agent can be used.
 */
export type BotCardKind = "create" | "new-bot" | "blocked";

export function botCardKind(rows: readonly AgentRow[]): BotCardKind {
  if (readyAgent(rows) !== undefined) return "create";
  return anyUsable(rows) ? "new-bot" : "blocked";
}

/** The missing git's install command, when the server has one; undefined when git is there or the server does not say. */
export function missingGit(list: AgentSettingsList): { readonly command?: string } | undefined {
  if (list.git === undefined || list.git.installed) return undefined;
  return list.git.installCommand === undefined ? {} : { command: list.git.installCommand };
}

/** What the page's showing depends on; a part that was not read yet is undefined. */
export interface SetupFacts {
  /** The person skipped it, or the home had a bot or a project. */
  readonly done: boolean | undefined;
  readonly bots: number | undefined;
  readonly projects: number | undefined;
  /** The first run's rows; none for a server that does not tell the agents' states. */
  readonly rows: readonly AgentRow[] | undefined;
}

/** Whether the first run's page stands where the empty inbox would: only once everything says it is a first run. */
export function showsSetup(facts: SetupFacts): boolean {
  return facts.done === false && facts.bots === 0 && facts.projects === 0 && (facts.rows?.length ?? 0) > 0;
}

/** Whether it is decided what stands where the inbox would: the first run's page, or the inbox itself. */
export function setupKnown(facts: SetupFacts): boolean {
  if (facts.done === undefined) return false;
  if (facts.done) return true;
  if (facts.bots === undefined || facts.projects === undefined) return false;
  return endsSetup(facts) || facts.rows !== undefined;
}

/** Whether the home now has what ends the page for good. */
export function endsSetup(facts: Pick<SetupFacts, "bots" | "projects">): boolean {
  return (facts.bots ?? 0) > 0 || (facts.projects ?? 0) > 0;
}

/** The name the settings file keeps a server's ended page under: this computer's whatever its port. */
export function setupServer(state: { readonly kind: "local" | "remote"; readonly url: string }): string {
  return state.kind === "local" ? "local" : state.url;
}

type Wait = (ms: number, signal: AbortSignal) => Promise<void>;

/** The agents of the server in use, read again on each change while something follows them. */
export class AgentList {
  private readonly answers = new Answers();
  private list: AgentSettingsList | undefined;
  private following: AbortController | undefined;
  private shown: string | undefined;
  private dropped = false;
  /** Told when the server does not know the route. */
  missing: () => void = () => undefined;

  constructor(
    private readonly client: Pick<OperadClient, "readAgentSettings" | "watchAgentStatus">,
    private readonly changed: (list: AgentSettingsList) => void,
    private readonly wait?: Wait,
  ) {}

  /** Reads the agents. A server that does not answer leaves what is held. */
  async read(): Promise<void> {
    const ticket = this.answers.ticket();
    try {
      const list = await this.client.readAgentSettings();
      if (this.dropped || !this.answers.accept(ticket)) return;
      this.list = list;
      // The same answer again changes nothing on the screen.
      const shown = JSON.stringify(list);
      if (shown === this.shown) return;
      this.shown = shown;
      this.changed(list);
    } catch (error) {
      // Nothing to show of it: the page never stands in the way.
      if (!this.dropped && error instanceof OperadApiError && error.status === 404 && this.answers.accept(ticket)) this.missing();
    }
  }

  /** The connection this list read is gone: no answer of it is told, also one already on its way. */
  drop(): void {
    this.dropped = true;
    this.following?.abort();
  }

  /**
   * Reads, then holds the server's watch of the agents, so it asks them again, and reads at each change. A server that
   * told no state has no watch, so none is asked for. Returns what lets go.
   */
  follow(): () => void {
    this.following?.abort();
    const control = new AbortController();
    this.following = control;
    const run = async (): Promise<void> => {
      await this.read();
      if (control.signal.aborted || this.list?.agents.some((agent) => agent.state !== undefined) !== true) return;
      await followStream<unknown>({
        open: (_last, signal) => this.client.watchAgentStatus(signal),
        from: "",
        onEvent: () => void this.read(),
        // What changed before the watch was live is not known.
        onState: (state) => {
          if (state === "live") void this.read();
        },
        signal: control.signal,
        ...(this.wait === undefined ? {} : { wait: this.wait }),
      });
    };
    void run();
    return () => control.abort();
  }
}
