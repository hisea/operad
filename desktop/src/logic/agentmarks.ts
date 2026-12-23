// An agent's mark as an image source, for the desktop app and the phone.

import { AGENT_MARKS } from "./agentmarks.gen";
import { svgColor } from "./icons";

/** The color of a mark in the open list of agents: the chosen one stands out. */
export function listTone(agent: string, chosen: string): "ink" | "mid" {
  return agent === chosen ? "ink" : "mid";
}

/** Agents whose mark is another agent's, as the boards draw them (`opencode-go` has pi's mark). */
const SHARED_MARK: Readonly<Record<string, string>> = { "opencode-go": "pi" };

/** The mark of `agent` in `color` as an image source (a data URI), or undefined for an agent with none. */
export function agentMarkSource(agent: string | undefined, color: string): string | undefined {
  const key = agent !== undefined && Object.hasOwn(SHARED_MARK, agent) ? SHARED_MARK[agent] : agent;
  const svg = key !== undefined && Object.hasOwn(AGENT_MARKS, key) ? AGENT_MARKS[key] : undefined;
  return svg === undefined ? undefined : `data:image/svg+xml,${encodeURIComponent(svg.replaceAll("currentColor", svgColor(color)))}`;
}
