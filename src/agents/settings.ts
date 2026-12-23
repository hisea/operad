/**
 * The home's settings for agents, in `$OPERAD_HOME/agents.json`: their time
 * limits and models. The file's shape and bounds are in `agents.schema.json`
 * beside this module.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";

/** The file name of the agents settings under the operad home. */
export const AGENTS_SETTINGS_FILE = "agents.json";

/** How long one session may run before it is stopped, when its settings do not say. */
export const DEFAULT_AGENT_WALL_TIME_SECS = 3600;

/** How long one session may go without an event while no tool call is open. */
export const DEFAULT_AGENT_STALL_SECS = 600;

/** The longest wall time a session may ask for. */
export const MAX_AGENT_WALL_TIME_SECS = 8 * 3600 - 300;

/** The validated settings of one agent, with every default filled. */
export interface AgentSettings {
  readonly wallTimeSecs: number;
  readonly stallSecs: number;
  /** The model every session of this agent uses; unset uses the agent's own default. */
  readonly model?: string | undefined;
  /**
   * agy only: the tools a read-only run's agent gets, narrowing the list agy's
   * adapter ships. The adapter refuses a tool agy runs without asking.
   */
  readonly readOnlyTools?: readonly string[] | undefined;
}

/** The validated home settings: the agents named in the file, each with its limits. */
export interface AgentsSettings {
  readonly agents: Readonly<Record<string, AgentSettings>>;
  /** Set when the home has no `agents.json`: its agents are there only by default. */
  readonly noFile?: true | undefined;
}

/** What reading the home settings returned. */
export type AgentsSettingsRead =
  | {
      readonly ok: true;
      readonly settings: AgentsSettings;
      readonly oldSessions?: readonly string[] | undefined;
    }
  | { readonly ok: false; readonly settings: AgentsSettings; readonly message: string };

/** The file of the agents settings in an operad home. */
export function agentsSettingsPath(home: string): string {
  return join(home, AGENTS_SETTINGS_FILE);
}

/** The agents a home without `agents.json` tries, in the order the default queue takes them. */
export const DEFAULT_AGENT_NAMES: readonly string[] = ["claude", "pi", "codex", "grok", "agy"];

/** The agents of a home whose `agents.json` names none. */
const FILE_DEFAULT_AGENT_NAMES: readonly string[] = ["claude", "pi", "codex"];

/** The agents a home uses: the ones its settings name, or the fixed default order. */
export function defaultAgentNames(settings?: AgentsSettings): readonly string[] {
  if (settings !== undefined) {
    const named = Object.keys(settings.agents);
    if (named.length > 0) return named;
    if (settings.noFile !== true) return FILE_DEFAULT_AGENT_NAMES;
  }
  return DEFAULT_AGENT_NAMES;
}

/** The empty settings a missing or unreadable file falls back to. */
export function emptyAgentsSettings(): AgentsSettings {
  return { agents: {} };
}

function defaultAgentSettings(): AgentSettings {
  return {
    wallTimeSecs: DEFAULT_AGENT_WALL_TIME_SECS,
    stallSecs: DEFAULT_AGENT_STALL_SECS,
  };
}

/** The settings of one agent; an agent the file does not name gets the defaults. */
export function agentSettingsFor(settings: AgentsSettings, agent: string): AgentSettings {
  return settings.agents[agent] ?? defaultAgentSettings();
}

function invalid(path: string, detail: string): AgentsSettingsRead {
  return {
    ok: false,
    settings: emptyAgentsSettings(),
    message: `the agents settings file "${path}" ${detail}`,
  };
}

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function readAgentSettings(name: string, value: unknown): AgentSettings | string {
  const at = `agents.${name}`;
  if (!isRecord(value)) return `${at} must be an object`;
  for (const key of Object.keys(value)) {
    if (
      key !== "sessions" &&
      key !== "wallTimeSecs" &&
      key !== "stallSecs" &&
      key !== "model" &&
      key !== "readOnlyTools"
    ) {
      return `${at}.${key} is not an agent setting`;
    }
  }
  const defaults = defaultAgentSettings();
  let wallTimeSecs = defaults.wallTimeSecs;
  if (value["wallTimeSecs"] !== undefined) {
    const found = value["wallTimeSecs"];
    if (!positiveNumber(found)) return `${at}.wallTimeSecs must be a positive number of seconds`;
    if (found > MAX_AGENT_WALL_TIME_SECS) {
      return `${at}.wallTimeSecs must be at most ${MAX_AGENT_WALL_TIME_SECS}`;
    }
    wallTimeSecs = found;
  }
  let stallSecs = defaults.stallSecs;
  if (value["stallSecs"] !== undefined) {
    const found = value["stallSecs"];
    if (!positiveNumber(found)) return `${at}.stallSecs must be a positive number of seconds`;
    stallSecs = found;
  }
  let model: string | undefined;
  if (value["model"] !== undefined) {
    const found = value["model"];
    if (typeof found !== "string" || found.trim().length === 0) {
      return `${at}.model must be a non-empty string`;
    }
    model = found;
  }
  let readOnlyTools: string[] | undefined;
  if (value["readOnlyTools"] !== undefined) {
    if (name !== "agy") return `${at}.readOnlyTools is read only for agy`;
    const found = value["readOnlyTools"];
    if (
      !Array.isArray(found) ||
      found.length === 0 ||
      !found.every((item): item is string => typeof item === "string" && item.length > 0)
    ) {
      return `${at}.readOnlyTools must be a non-empty list of tool names`;
    }
    const seen = new Set<string>();
    for (const item of found) {
      if (seen.has(item)) return `${at}.readOnlyTools names ${item} more than once`;
      seen.add(item);
    }
    readOnlyTools = found;
  }
  return {
    wallTimeSecs,
    stallSecs,
    ...(model === undefined ? {} : { model }),
    ...(readOnlyTools === undefined ? {} : { readOnlyTools }),
  };
}

/**
 * Validates the home's agents settings. A missing file is empty settings; a
 * file that cannot be read, is not valid JSON or breaks the schema is reported
 * with the file's path and treated as empty.
 */
export async function readAgentsSettings(home: string): Promise<AgentsSettingsRead> {
  const path = agentsSettingsPath(home);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, settings: { ...emptyAgentsSettings(), noFile: true } };
    return invalid(path, `cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return invalid(path, `is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) return invalid(path, "must be a JSON object");
  for (const key of Object.keys(raw)) {
    if (key !== "agents") return invalid(path, `has unknown field "${key}"`);
  }
  const rawAgents = raw["agents"];
  if (rawAgents === undefined) return { ok: true, settings: emptyAgentsSettings() };
  if (!isRecord(rawAgents)) return invalid(path, "agents must be an object");
  const agents: Record<string, AgentSettings> = {};
  // `sessions` is from an older version: it is read, has no effect, and `doctor` names who has it.
  const oldSessions: string[] = [];
  for (const [name, value] of Object.entries(rawAgents)) {
    if (name.length === 0) return invalid(path, "an agent name must be a non-empty string");
    const read = readAgentSettings(name, value);
    if (typeof read === "string") return invalid(path, read);
    agents[name] = read;
    if (isRecord(value) && value["sessions"] !== undefined) oldSessions.push(name);
  }
  return { ok: true, settings: { agents }, ...(oldSessions.length === 0 ? {} : { oldSessions }) };
}
