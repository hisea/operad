// One table of MCP tool calls that claude's judge and pi's judge both answer.
// The server offers `ping`. Each row names the profile it runs under.

import type { AccessProfile } from "../../src/agents/access/index.ts";

export const OWN_TOOLS: readonly string[] = ["ping"];

export interface McpCase {
  readonly label: string;
  readonly name: string;
  readonly profile: (denyPath: string) => AccessProfile;
  readonly passes: boolean;
}

/** Lists `other.ping` and nothing else. */
const listed = (denyPath: string): AccessProfile => ({ defaultAsks: false, background: true, denyPaths: [denyPath], allowMcp: ["other.ping"] });

export const MCP_CASES: readonly McpCase[] = [
  // The server's own tool, by its full name.
  { label: "the server's own tool", name: "mcp__operad__ping", profile: listed, passes: true },
  // The prefix alone is no pass: these names are not ones the server offers.
  { label: "a name that only starts like the server's own", name: "mcp__operad__ping__wipe", profile: listed, passes: false },
  { label: "another such name", name: "mcp__operad__x__wipe", profile: listed, passes: false },
  // Another server's tool: a listed one passes, an unlisted one is refused.
  { label: "a listed tool", name: "mcp__other__ping", profile: listed, passes: true },
  { label: "an unlisted tool", name: "mcp__third__ping", profile: listed, passes: false },
  // A profile with no way to place the tool and no rule it could break leaves it alone.
  {
    label: "a readOnly-only profile",
    name: "mcp__third__ping",
    profile: () => ({ defaultAsks: false, background: true, readOnly: true }),
    passes: true,
  },
  {
    label: "an ask-only profile",
    name: "mcp__third__ping",
    profile: () => ({ defaultAsks: false, background: true, askCommands: ["git push"] }),
    passes: true,
  },
  // A one-time grant is looked up for the mapped call, and the host uses it up.
  {
    label: "a granted unlisted tool",
    name: "mcp__third__ping",
    profile: (denyPath) => ({ ...listed(denyPath), grants: [{ waitId: "w1", kind: "command", value: "mcp third.ping" }] }),
    passes: true,
  },
];
