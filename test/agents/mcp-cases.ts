// One table of MCP tool calls that claude's judge and pi's judge both answer.
// The profile lists `other.ping` and nothing else; the server offers `ping`.

import type { AccessProfile } from "../../src/agents/access/index.ts";

export const OWN_TOOLS: readonly string[] = ["ping"];

export interface McpCase {
  readonly name: string;
  readonly passes: boolean;
}

export const MCP_CASES: readonly McpCase[] = [
  // The server's own tool, by its full name.
  { name: "mcp__operad__ping", passes: true },
  // The prefix alone is no pass: this name is not one the server offers.
  { name: "mcp__operad__ping__wipe", passes: false },
  { name: "mcp__operad__x__wipe", passes: false },
  // Another server's tool: a listed one passes, an unlisted one is refused.
  { name: "mcp__other__ping", passes: true },
  { name: "mcp__third__ping", passes: false },
];

export function mcpCaseProfile(denyPath: string): AccessProfile {
  return { defaultAsks: false, background: true, denyPaths: [denyPath], allowMcp: ["other.ping"] };
}
