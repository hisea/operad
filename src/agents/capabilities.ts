/**
 * What each agent can carry, read from its adapter: the access levels its
 * adapter enforces and the efforts it knows. A form that offers an agent's
 * choices asks here; no other list of them exists.
 */

import { ACCESS_LEVELS, type AccessLevel, type AccessProfile } from "./access/index.ts";
import { ACCESS_LEVELS_CARRIED as AGY_ACCESS, EFFORT_LEVELS as AGY_EFFORTS } from "./agy/index.ts";
import { EFFORT_LEVELS as CLAUDE_EFFORTS } from "./claude/index.ts";
import { ACCESS_LEVELS_CARRIED as CODEX_ACCESS, EFFORT_LEVELS as CODEX_EFFORTS } from "./codex/index.ts";
import { THINKING_LEVELS as PI_EFFORTS } from "./pi/index.ts";
import { ACCESS_LEVELS_CARRIED as GROK_ACCESS, EFFORT_LEVELS as GROK_EFFORTS } from "./grok/index.ts";

/** What one agent carries. */
export interface AgentCapabilities {
  /** The access levels the agent can carry, in the order a menu shows them. */
  readonly access: readonly AccessLevel[];
  /** The access levels at which the agent can go on in a session it started. */
  readonly goesOn: readonly AccessLevel[];
  /** The efforts the agent knows; none for an agent without them. */
  readonly efforts: readonly string[];
  /** Whether the agent is given skill folders, loaded by itself or listed in its prompt; false for an agent that ignores them. */
  readonly skills: boolean;
  /** Whether the agent can be given operad's own tools as an MCP server. */
  readonly mcp: boolean;
}

const BY_AGENT: Readonly<Record<string, AgentCapabilities>> = {
  claude: { access: ACCESS_LEVELS, goesOn: ACCESS_LEVELS, efforts: CLAUDE_EFFORTS, skills: true, mcp: true },
  codex: { access: CODEX_ACCESS, goesOn: ACCESS_LEVELS, efforts: CODEX_EFFORTS, skills: true, mcp: true },
  grok: { access: GROK_ACCESS, goesOn: ACCESS_LEVELS, efforts: GROK_EFFORTS, skills: true, mcp: true },
  // agy loads a session with the agent it was opened with, so a read-only one cannot be held to it again.
  agy: { access: AGY_ACCESS, goesOn: ACCESS_LEVELS.filter((level) => level !== "plan"), efforts: AGY_EFFORTS, skills: true, mcp: true },
  radian: { access: ACCESS_LEVELS, goesOn: ACCESS_LEVELS, efforts: [], skills: false, mcp: true },
  pi: { access: ACCESS_LEVELS, goesOn: ACCESS_LEVELS, efforts: PI_EFFORTS, skills: true, mcp: true },
};

/** What an agent carries; an agent no adapter of ours names carries every level and has no efforts. */
export function agentCapabilities(agent: string): AgentCapabilities {
  return BY_AGENT[agent] ?? { access: ACCESS_LEVELS, goesOn: ACCESS_LEVELS, efforts: [], skills: false, mcp: false };
}

/** Whether an agent can go on in a session under this access profile; a read-only profile is the plan level. */
export function agentGoesOn(agent: string, access: AccessProfile): boolean {
  return agentCapabilities(agent).goesOn.includes(access.readOnly === true ? "plan" : (access.level ?? "full"));
}
