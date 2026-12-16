/**
 * Normalises the MCP servers a start or resume request names. A request may
 * carry a named list or the older name-to-command map, and may name operad's
 * own tools separately; the adapters receive one named list.
 */

import type {
  AgentMcpServer,
  AgentOperadTools,
  AgentStartRequest,
} from "../adapter.ts";
import { isRecord } from "../../platform/support.ts";

/** The proxy variables Codex passes to operad's tools server. */
export const PROXY_VARIABLES: readonly string[] = [
  "http_proxy",
  "HTTP_PROXY",
  "https_proxy",
  "HTTPS_PROXY",
  "all_proxy",
  "ALL_PROXY",
  "no_proxy",
  "NO_PROXY",
];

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

/** Operad's own tools server entry for one home. */
export function operadMcpServer(tools: AgentOperadTools): AgentMcpServer {
  const args = ["--home", tools.home];
  if (tools.caller !== undefined && tools.caller.length > 0) {
    args.push("--caller", tools.caller);
  }
  return {
    name: "operad",
    command: process.execPath,
    args,
    env: { OPERAD_HOME: tools.home },
    envVars: [...PROXY_VARIABLES],
  };
}

/** The MCP servers one request gives its agent, in order. */
export function mcpServersOf(request: AgentStartRequest): readonly AgentMcpServer[] {
  const servers: AgentMcpServer[] = [];
  const raw = request.mcpServers;
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!isRecord(entry) || typeof entry["name"] !== "string") continue;
      const server = serverOf(entry, entry["name"]);
      if (server !== undefined) servers.push(server);
    }
  } else if (raw !== undefined) {
    for (const [name, entry] of Object.entries(raw)) {
      // Operad's own server is named exactly `operad` and is not a mounted server.
      if (name === "operad") continue;
      const server = serverOf(entry, name);
      if (server !== undefined) servers.push(server);
    }
  }
  const operad = request.operadTools;
  if (operad !== undefined && typeof operad.home === "string" && operad.home.length > 0) {
    return [
      operadMcpServer(operad),
      ...servers.filter((server) => server.name !== "operad"),
    ];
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
