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
import { agentServerName } from "../access/mcp.ts";

/**
 * Whether a name given from outside is the server's own or can take its tools'
 * names: after the agents' own replacement of other characters by `_`, and in
 * lower case, it starts with `operad`. Every name of that family is refused,
 * so no tool of another server can be named `mcp__operad__...`.
 */
function isOperadFamily(name: string): boolean {
  return agentServerName(name).startsWith("operad");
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
      tools: [...own.tools],
    });
  }
  const raw = request.mcpServers;
  const replaced = new Set<string>();
  const unique = (name: string): void => {
    const key = agentServerName(name);
    if (replaced.has(key)) throw new Error(`two MCP servers have the name "${key}" in the agents`);
    replaced.add(key);
  };
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!isRecord(entry) || typeof entry["name"] !== "string") continue;
      const name = entry["name"];
      if (isOperadFamily(name)) {
        throw new Error('the MCP server name "operad" is reserved');
      }
      unique(name);
      const server = serverOf(entry, name);
      if (server !== undefined) servers.push(server);
    }
  } else if (raw !== undefined) {
    for (const [name, entry] of Object.entries(raw)) {
      if (isOperadFamily(name)) {
        throw new Error('the MCP server name "operad" is reserved');
      }
      unique(name);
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
