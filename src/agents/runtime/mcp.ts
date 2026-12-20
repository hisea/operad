/**
 * Normalises the MCP servers a start or resume request names. A request may
 * carry a named list or the older name-to-command map; the adapters receive
 * one named list. The name `operad` is reserved and refused in both forms.
 */

import type {
  AgentMcpServer,
  AgentStartRequest,
} from "../adapter.ts";
import { isRecord } from "../../platform/support.ts";

/**
 * Whether a name is the server's own or sanitises to it: a tool of a server
 * called `operad_` or `operad-` would be named `mcp__operad___<tool>`, which the
 * agents' checks take for the server's own.
 */
function isOperadName(name: string): boolean {
  return name.toLowerCase().replace(/[^a-z0-9]+$/, "") === "operad";
}

function strings(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function envOf(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(value)) return undefined;
  const found: Record<string, string> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (typeof entry === "string") found[name] = entry;
  }
  return Object.keys(found).length === 0 ? undefined : found;
}

function serverOf(value: unknown, name: string): AgentMcpServer | undefined {
  if (!isRecord(value) || name.length === 0 || name.includes("__")) return undefined;
  const command = value["command"];
  if (typeof command !== "string" || command.length === 0) return undefined;
  const args = strings(value["args"]) ?? [];
  const env = envOf(value["env"]);
  const envVars = strings(value["envVars"]);
  return {
    name,
    command,
    args: [...args],
    ...(env === undefined ? {} : { env }),
    ...(envVars === undefined ? {} : { envVars: [...envVars] }),
  };
}

/** The MCP servers one request gives its agent, in order. */
export function mcpServersOf(request: AgentStartRequest): readonly AgentMcpServer[] {
  const servers: AgentMcpServer[] = [];
  const own = request.operad;
  if (own !== undefined) {
    servers.push({
      name: "operad",
      command: own.command,
      args: [...own.args],
    });
  }
  const raw = request.mcpServers;
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!isRecord(entry) || typeof entry["name"] !== "string") continue;
      const name = entry["name"];
      if (isOperadName(name)) {
        throw new Error('the MCP server name "operad" is reserved');
      }
      const server = serverOf(entry, name);
      if (server !== undefined) servers.push(server);
    }
  } else if (raw !== undefined) {
    for (const [name, entry] of Object.entries(raw)) {
      if (isOperadName(name)) {
        throw new Error('the MCP server name "operad" is reserved');
      }
      const server = serverOf(entry, name);
      if (server !== undefined) servers.push(server);
    }
  }
  return servers;
}

/** The MCP servers in the shape ACP's `session/new` and `session/load` take. */
export function acpMcpServersOf(servers: readonly AgentMcpServer[]): readonly Record<string, unknown>[] {
  return servers.map((server) => ({
    name: server.name,
    command: server.command,
    args: [...server.args],
    ...(server.env === undefined ? {} : { env: { ...server.env } }),
  }));
}
