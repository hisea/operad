/**
 * How an MCP tool's name is read, once, for every agent that names its tools
 * `mcp__<server>__<tool>`: the server's own tool (its name is `mcp__operad__`
 * and one of the tools the server offers this session), a tool of another
 * server, or a name that fits neither. A tool passes as the server's own only by
 * its full name, never by the prefix: a name that merely starts with it is
 * another server's, and is judged as one.
 */

import { findGrant, match, MCP_TOOL, type AccessGrant, type AccessProfile, type ToolCall, type Verdict } from "./index.ts";

/** What the server's own tools are named in the agents. */
export const OPERAD_TOOL_PREFIX = "mcp__operad__";

export type McpName =
  | { readonly kind: "own" }
  | { readonly kind: "other"; readonly server: string; readonly tool: string }
  | { readonly kind: "unnamed" };

/** The full name of one of the server's own tools. */
export function operadToolName(tool: string): string {
  return `${OPERAD_TOOL_PREFIX}${tool}`;
}

/** Reads a tool name; undefined when it is not an MCP tool's. `ownTools` are the tools the server offers this session. */
export function readMcpName(name: string, ownTools: readonly string[]): McpName | undefined {
  if (!name.startsWith("mcp__")) return undefined;
  if (ownTools.some((tool) => name === operadToolName(tool))) return { kind: "own" };
  const rest = name.slice("mcp__".length);
  const at = rest.indexOf("__");
  if (at > 0 && at + 2 < rest.length) return { kind: "other", server: rest.slice(0, at), tool: rest.slice(at + 2) };
  return { kind: "unnamed" };
}

/**
 * The name an agent gives a server's tools: its own replacement of every
 * character outside letters, digits and `_` by `_`. Two servers that share it
 * share their tools' names.
 */
export function agentServerName(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, "_").toLowerCase();
}

/** Whether the profile has a rule that a call it cannot place could break. */
export function hasPlacementRules(profile: AccessProfile): boolean {
  return (
    (profile.denyPaths ?? []).length > 0 ||
    (profile.denyCommands ?? []).length > 0 ||
    (profile.level !== undefined && profile.level !== "full")
  );
}

/** What the profile makes of an MCP tool, for claude and pi alike. */
export type McpJudgement =
  /** The name is not an MCP tool's. */
  | { readonly kind: "not-mcp" }
  /** The server's own tool, or one the profile has no rule for. */
  | { readonly kind: "allow" }
  /** A tool the profile cannot place while a rule is set. */
  | { readonly kind: "refuse"; readonly reason: string }
  /** Another server's tool under `allowMcp`: the call the matcher saw, its verdict, and a one-time grant for it. */
  | { readonly kind: "judged"; readonly call: ToolCall; readonly verdict: Verdict; readonly grant: AccessGrant | undefined };

/**
 * The one reading of an MCP tool's name and the one verdict on it. Operad's own
 * tools pass only by their full names; another server's tool is judged by
 * server and tool when the profile has `allowMcp`, and a one-time grant is
 * looked up for that mapped call, never for the raw name.
 */
export function judgeMcpTool(profile: AccessProfile, name: string, ownTools: readonly string[], cwd: string): McpJudgement {
  const mcp = readMcpName(name, ownTools);
  if (mcp === undefined) return { kind: "not-mcp" };
  if (mcp.kind === "own") return { kind: "allow" };
  if (profile.allowMcp !== undefined && mcp.kind === "other") {
    const call: ToolCall = { tool: MCP_TOOL, input: { server: mcp.server, tool: mcp.tool }, cwd };
    return { kind: "judged", call, verdict: match(profile, call), grant: findGrant(profile, call) };
  }
  if (!hasPlacementRules(profile)) return { kind: "allow" };
  return {
    kind: "refuse",
    reason: `tool "${name}" is not one the access profile can check; it is refused while denyPaths or denyCommands is set`,
  };
}
