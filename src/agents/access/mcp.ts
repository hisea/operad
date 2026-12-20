/**
 * How an MCP tool's name is read, once, for every agent that names its tools
 * `mcp__<server>__<tool>`: the server's own tool (its name is `mcp__operad__`
 * and one of the tools the server offers this session), a tool of another
 * server, or a name that fits neither. A tool passes as the server's own only by
 * its full name, never by the prefix: a name that merely starts with it is
 * another server's, and is judged as one.
 */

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
