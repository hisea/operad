/**
 * What each agent can carry, read from its adapter: the access levels its
 * adapter enforces and the efforts it knows. A form that offers an agent's
 * choices asks here; no other list of them exists.
 */

import { ACCESS_LEVELS, type AccessLevel } from "./access/index.ts";
import { ACCESS_LEVELS_CARRIED as AGY_ACCESS, EFFORT_LEVELS as AGY_EFFORTS } from "./agy/index.ts";
import { EFFORT_LEVELS as CLAUDE_EFFORTS } from "./claude/index.ts";
import { ACCESS_LEVELS_CARRIED as CODEX_ACCESS, EFFORT_LEVELS as CODEX_EFFORTS } from "./codex/index.ts";
import { ACCESS_LEVELS_CARRIED as GROK_ACCESS, EFFORT_LEVELS as GROK_EFFORTS } from "./grok/index.ts";

/** What one agent carries. */
export interface AgentCapabilities {
  /** The access levels the agent can carry, in the order a menu shows them. */
  readonly access: readonly AccessLevel[];
  /** The efforts the agent knows; none for an agent without them. */
  readonly efforts: readonly string[];
}

const BY_AGENT: Readonly<Record<string, AgentCapabilities>> = {
  claude: { access: ACCESS_LEVELS, efforts: CLAUDE_EFFORTS },
  codex: { access: CODEX_ACCESS, efforts: CODEX_EFFORTS },
  grok: { access: GROK_ACCESS, efforts: GROK_EFFORTS },
  agy: { access: AGY_ACCESS, efforts: AGY_EFFORTS },
  radian: { access: ACCESS_LEVELS, efforts: [] },
  pi: { access: ACCESS_LEVELS, efforts: [] },
};

/** What an agent carries; an agent no adapter of ours names carries every level and has no efforts. */
export function agentCapabilities(agent: string): AgentCapabilities {
  return BY_AGENT[agent] ?? { access: ACCESS_LEVELS, efforts: [] };
}
