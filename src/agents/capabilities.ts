/**
 * What each agent can carry, read from its adapter: the access levels its
 * adapter enforces and the efforts it knows. A form that offers an agent's
 * choices asks here; no other list of them exists.
 */

import { ACCESS_LEVELS, type AccessLevel } from "./access/index.ts";
import { ACCESS_LEVELS_CARRIED as AGY_ACCESS, EFFORT_LEVELS as AGY_EFFORTS } from "./agy/index.ts";
import { EFFORT_LEVELS as CLAUDE_EFFORTS } from "./claude/index.ts";
import { ACCESS_LEVELS_CARRIED as CODEX_ACCESS, EFFORT_LEVELS as CODEX_EFFORTS } from "./codex/index.ts";
import { THINKING_LEVELS as PI_EFFORTS } from "./pi/index.ts";
import { ACCESS_LEVELS_CARRIED as GROK_ACCESS, EFFORT_LEVELS as GROK_EFFORTS } from "./grok/index.ts";

/** What one agent carries. */
export interface AgentCapabilities {
  /** The access levels the agent can carry, in the order a menu shows them. */
  readonly access: readonly AccessLevel[];
  /** The efforts the agent knows; none for an agent without them. */
  readonly efforts: readonly string[];
  /** Whether the agent takes skill folders; false for an agent that ignores them. */
  readonly skills: boolean;
  /** Whether the agent uses a given skill when a message says `/<name>`; another is given the skill's text. */
  readonly slashSkills: boolean;
  /** Whether the agent can be given operad's own tools as an MCP server. */
  readonly mcp: boolean;
}

const BY_AGENT: Readonly<Record<string, AgentCapabilities>> = {
  claude: { access: ACCESS_LEVELS, efforts: CLAUDE_EFFORTS, skills: true, slashSkills: true, mcp: true },
  codex: { access: CODEX_ACCESS, efforts: CODEX_EFFORTS, skills: false, slashSkills: false, mcp: true },
  grok: { access: GROK_ACCESS, efforts: GROK_EFFORTS, skills: false, slashSkills: false, mcp: true },
  agy: { access: AGY_ACCESS, efforts: AGY_EFFORTS, skills: false, slashSkills: false, mcp: true },
  radian: { access: ACCESS_LEVELS, efforts: [], skills: false, slashSkills: false, mcp: true },
  pi: { access: ACCESS_LEVELS, efforts: PI_EFFORTS, skills: true, slashSkills: false, mcp: true },
};

/** What an agent carries; an agent no adapter of ours names carries every level and has no efforts. */
export function agentCapabilities(agent: string): AgentCapabilities {
  return BY_AGENT[agent] ?? { access: ACCESS_LEVELS, efforts: [], skills: false, slashSkills: false, mcp: false };
}
