/**
 * The MCP servers of other makers a bot is given (owner, 2026-12-20): a local
 * command with its arguments, a fixed version, and the names of the secrets it
 * needs. What is written here is only what a person may see: the values of the
 * secrets are in `mcp-secrets.ts`, apart from `bots.json`.
 */

import { agentServerName } from "../agents/access/mcp.ts";
import { isRecord } from "../platform/support.ts";

/** One server as `bots.json` and the lists keep it: no secret value in it. */
export interface BotMcpServer {
  /** What the agents name its tools after: `mcp__<name>__<tool>`. */
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  /** The names of the environment values the server is given; the values are stored apart. */
  readonly envNames: readonly string[];
  /** True when the person turned it off: it keeps its place, its secrets and its tools as they were first listed, and no session is given it. */
  readonly off?: boolean | undefined;
}

/** One server as a client gives it. A secret is a text; null keeps the value stored for that name. */
export interface McpServerGiven {
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[] | undefined;
  readonly env?: Readonly<Record<string, string | null>> | undefined;
  /** True when the person turned it off. */
  readonly off?: boolean | undefined;
}

/** A server setting that is refused, with the line a person reads. */
export class McpSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpSettingsError";
  }
}

/** Most servers one bot has. */
export const MOST_MCP_SERVERS = 20;

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
/** The longest secret value, in characters. */
const MOST_VALUE = 20_000;
/** The shortest secret: a shorter value cannot be taken out of a text without breaking ordinary words. */
export const LEAST_SECRET = 6;

/** A version that names one release: `1.2.3`, with a pre-release or build part allowed. */
const NODE_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;
const PYTHON_VERSION = /^\d+(?:\.\d+)*(?:(?:a|b|rc|post|dev)\d+|\.post\d+|\.dev\d+)*$/;

const fail = (message: string): never => {
  throw new McpSettingsError(message);
};

/** Whether a server name can be used: letters, digits, "-" and "_", no "__", and not the server's own family. */
export function mcpNameProblem(name: unknown): string | undefined {
  if (typeof name !== "string" || !NAME_PATTERN.test(name)) {
    return 'a server name is letters, digits, "-" and "_", up to 40, and starts with a letter or digit';
  }
  if (name.includes("__")) return 'a server name has no "__"';
  if (agentServerName(name).startsWith("operad")) return `the server name "${name}" is reserved`;
  return undefined;
}

/** What the program's name says of how it runs a package: the ecosystem, and the arguments before the package. */
interface Runner {
  readonly kind: "node" | "python";
  /** The arguments that come before the package's own: `dlx`, `exec`. */
  readonly prefix: readonly string[];
}

function baseName(command: string): string {
  const last = command.split(/[\\/]/).pop() ?? command;
  return last.replace(/\.(?:cmd|exe|ps1|bat)$/i, "").toLowerCase();
}

// The forms of the package managers that are known: the arguments that name the subcommand, and a way to write it.
const MANAGER_FORMS: Readonly<Record<string, { readonly kind: Runner["kind"]; readonly subcommands: readonly (readonly string[])[]; readonly advice: string }>> = {
  npm: { kind: "node", subcommands: [["exec"], ["x"]], advice: "npm exec name@1.2.3" },
  pnpm: { kind: "node", subcommands: [["dlx"], ["exec"]], advice: "pnpm dlx name@1.2.3" },
  yarn: { kind: "node", subcommands: [["dlx"]], advice: "yarn dlx name@1.2.3" },
  bun: { kind: "node", subcommands: [["x"]], advice: "bun x name@1.2.3" },
  pipx: { kind: "python", subcommands: [["run"]], advice: "pipx run name==1.2.3" },
  uv: { kind: "python", subcommands: [["tool", "run"]], advice: "uv tool run name==1.2.3" },
};

/** Programs that run a package with no subcommand. */
const DIRECT_RUNNERS: Readonly<Record<string, Runner["kind"]>> = { npx: "node", bunx: "node", pnpx: "node", uvx: "python" };

/**
 * How a command runs a package. A program that is a known package manager must be given one of the
 * forms that are known, and nothing else (no option before the subcommand, no other subcommand):
 * a form that cannot be checked is refused with the way to write one that can.
 */
function runnerOf(
  command: string,
  args: readonly string[],
): { readonly runner: Runner; readonly rest: readonly string[] } | { readonly problem: string } | undefined {
  const program = baseName(command);
  const direct = DIRECT_RUNNERS[program];
  if (direct !== undefined) return { runner: { kind: direct, prefix: [] }, rest: args };
  const manager = MANAGER_FORMS[program];
  if (manager === undefined) return undefined;
  const form = manager.subcommands.find((names) => names.every((name, index) => args[index] === name));
  if (form !== undefined) return { runner: { kind: manager.kind, prefix: form }, rest: args.slice(form.length) };
  const first = args[0];
  const given = first === undefined ? program : first.startsWith("-") ? `the option ${first} of ${program}` : `"${program} ${first}"`;
  return { problem: `${given} is not supported: the package it runs cannot be checked; write ${manager.advice}` };
}

// What a runner is allowed to be given before its program: a list of what is allowed, and anything else is refused.
interface RunnerOptions {
  /** Options with no value. */
  readonly plain: ReadonlySet<string>;
  /** Options whose value is a package to fetch; each is checked. */
  readonly packages: ReadonlySet<string>;
  /** Options whose value is something else that cannot fetch a package. */
  readonly values: ReadonlySet<string>;
}

const NODE_OPTIONS: RunnerOptions = {
  plain: new Set(["-y", "--yes", "-q", "--quiet", "--silent", "--no", "--no-install", "--prefer-offline", "--bun"]),
  packages: new Set(["-p", "--package"]),
  values: new Set(),
};
const PYTHON_OPTIONS: RunnerOptions = {
  plain: new Set(["-q", "--quiet", "--isolated", "--no-progress"]),
  packages: new Set(["--from", "--with", "--spec"]),
  values: new Set(["--python", "-p"]),
};

/**
 * Every package a runner is told to fetch: the values of its package options
 * (also written with "="), and, when none of them names the program's own
 * package, the first argument that is not an option. What comes after that
 * argument is the program's own. An option not in the allowed list is refused.
 */
function scanRunner(program: string, kind: Runner["kind"], rest: readonly string[]): { readonly packages: string[]; readonly problem?: string } {
  const rules = kind === "node" ? NODE_OPTIONS : PYTHON_OPTIONS;
  const packages: string[] = [];
  let named = false;
  let positional: string | undefined;
  for (let index = 0; index < rest.length && positional === undefined; index += 1) {
    const item = rest[index] ?? "";
    if (item === "--") {
      positional = rest[index + 1] ?? "";
      break;
    }
    if (!item.startsWith("-")) {
      positional = item;
      break;
    }
    const equals = item.indexOf("=");
    const flag = equals > 0 ? item.slice(0, equals) : item;
    const inline = equals > 0 ? item.slice(equals + 1) : undefined;
    if (rules.plain.has(flag) && inline === undefined) continue;
    if (rules.packages.has(flag) || rules.values.has(flag)) {
      const value = inline ?? rest[(index += 1)];
      if (value === undefined || value.length === 0) return { packages, problem: `${flag} of ${program} needs a value` };
      if (rules.packages.has(flag)) {
        packages.push(value);
        if (flag !== "--with") named = true;
      }
      continue;
    }
    return { packages, problem: `the option ${flag} of ${program} is not supported: the packages it fetches cannot be checked` };
  }
  if (!named && positional !== undefined) packages.push(positional);
  return { packages };
}

/** Why one package of a runner has no fixed version, or undefined when it has one. */
function versionProblem(kind: Runner["kind"], spec: string): string | undefined {
  if (kind === "node") {
    const at = spec.lastIndexOf("@");
    // "@scope/name" alone has its "@" first: no version is written.
    const version = at > 0 ? spec.slice(at + 1) : undefined;
    if (version === undefined) return `"${spec}" has no version: write ${spec}@1.2.3`;
    if (!NODE_VERSION.test(version)) {
      return `"${spec}" is not a fixed version: "@${version}" can change; write the exact release, such as ${spec.slice(0, at)}@1.2.3`;
    }
    return undefined;
  }
  const exact = /^([A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9,._-]+\])?)(?:==|@)(.+)$/.exec(spec);
  if (exact === null) return `"${spec}" has no fixed version: write ${spec.replace(/[<>=!~@].*$/, "")}==1.2.3`;
  const version = exact[2] ?? "";
  if (!PYTHON_VERSION.test(version)) {
    return `"${spec}" is not a fixed version: "${version}" can change; write the exact release, such as ${exact[1] ?? spec}==1.2.3`;
  }
  return undefined;
}

/** Why a command is refused, or undefined when it may run: a program on this computer, and a package runner only at a fixed version. */
export function mcpCommandProblem(command: unknown, args: readonly string[]): string | undefined {
  if (typeof command !== "string" || command.trim().length === 0) return "a server needs a command";
  // The program as it will run: spaces round it do not hide what it is.
  const program = command.trim();
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(program)) {
    return "a server at a web address is not supported: give a command that runs on this computer";
  }
  if (/\s/.test(program)) return "the command is the program only: give its arguments as a list";
  const remote = "a server at a web address is not supported: give a command that runs on this computer";
  if (baseName(program) === "mcp-remote") return remote;
  const found = runnerOf(program, args);
  if (found === undefined) return undefined;
  if ("problem" in found) return found.problem;
  const scanned = scanRunner(baseName(program), found.runner.kind, found.rest);
  if (scanned.problem !== undefined) return scanned.problem;
  const packages = scanned.packages;
  if (packages.length === 0) return `${baseName(program)} is given no package: name it with its version`;
  for (const spec of packages) {
    if (/^mcp-remote(?:@|$)/.test(spec)) return remote;
    const problem = versionProblem(found.runner.kind, spec);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

function textList(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    return fail(`${label} is a list of texts`);
  }
  return value.map(String);
}

/** The servers a list gives, checked: names, commands, versions, secrets' names. Throws `McpSettingsError`. */
export function checkMcpServers(given: unknown): McpServerGiven[] {
  if (!Array.isArray(given)) return fail("the servers are a list");
  if (given.length > MOST_MCP_SERVERS) return fail(`a bot has at most ${MOST_MCP_SERVERS} servers`);
  const made: McpServerGiven[] = [];
  const seen = new Set<string>();
  for (const entry of given) {
    if (!isRecord(entry)) return fail("each server is an object with a name and a command");
    const name = entry["name"];
    const nameProblem = mcpNameProblem(name);
    if (nameProblem !== undefined) return fail(nameProblem);
    const label = `server "${String(name)}"`;
    const key = agentServerName(String(name));
    if (seen.has(key)) return fail(`${label}: another server has the same name`);
    seen.add(key);
    const args = textList(entry["args"], `${label}: the arguments`);
    const command = entry["command"];
    const problem = mcpCommandProblem(command, args);
    if (problem !== undefined) return fail(`${label}: ${problem}`);
    const env: Record<string, string | null> = {};
    const given = entry["env"];
    if (given !== undefined) {
      if (!isRecord(given)) return fail(`${label}: env is a list of names with their values`);
      for (const [variable, value] of Object.entries(given)) {
        if (!ENV_NAME_PATTERN.test(variable)) return fail(`${label}: "${variable}" is not a name of an environment value`);
        if (value !== null && (typeof value !== "string" || value.length < LEAST_SECRET || value.length > MOST_VALUE || value.includes("\0"))) {
          return fail(`${label}: the value of ${variable} is ${LEAST_SECRET} to ${MOST_VALUE} characters: a shorter one cannot be hidden from what is shown`);
        }
        env[variable] = value === null ? null : String(value);
      }
    }
    made.push({
      name: String(name),
      command: String(command).trim(),
      args,
      ...(Object.keys(env).length === 0 ? {} : { env }),
      ...(entry["off"] === true ? { off: true } : {}),
    });
  }
  return made;
}

/** The keys one pasted entry may have. */
const PASTED_KEYS = new Set(["command", "args", "env", "type"]);
const REMOTE_TYPES = new Set(["http", "sse", "streamable-http", "streamableHttp", "ws", "websocket"]);

/**
 * The servers of pasted `mcpServers` JSON: `{"mcpServers": {...}}` or the inner
 * object alone. A server at a web address is refused with the reason. Throws
 * `McpSettingsError`.
 */
export function parseMcpServersText(text: string): McpServerGiven[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail("the servers text is not valid JSON");
  }
  const servers = isRecord(value) && isRecord(value["mcpServers"]) ? value["mcpServers"] : value;
  if (!isRecord(servers)) return fail("the servers text is an object of servers by name");
  const given: unknown[] = [];
  for (const [name, entry] of Object.entries(servers)) {
    if (!isRecord(entry)) return fail(`server "${name}" is an object with a command`);
    if (entry["url"] !== undefined || entry["serverUrl"] !== undefined || REMOTE_TYPES.has(String(entry["type"]))) {
      return fail(`server "${name}" is at a web address: that is not supported, give a command that runs on this computer`);
    }
    for (const key of Object.keys(entry)) {
      if (!PASTED_KEYS.has(key)) return fail(`server "${name}": "${key}" is not supported`);
    }
    if (entry["type"] !== undefined && entry["type"] !== "stdio") return fail(`server "${name}": "${String(entry["type"])}" is not supported`);
    given.push({ name, command: entry["command"], args: entry["args"], env: entry["env"] });
  }
  return checkMcpServers(given);
}

/** What a stored list says of one server: no secret. */
export function mcpServerOf(given: McpServerGiven): BotMcpServer {
  return {
    name: given.name,
    command: given.command,
    args: [...(given.args ?? [])],
    envNames: Object.keys(given.env ?? {}),
    ...(given.off === true ? { off: true } : {}),
  };
}

/** A stored server given again as it is: each secret keeps the value stored for its name. */
export function givenOf(server: BotMcpServer): McpServerGiven {
  return {
    name: server.name,
    command: server.command,
    args: [...server.args],
    ...(server.envNames.length === 0 ? {} : { env: Object.fromEntries(server.envNames.map((name) => [name, null])) }),
    ...(server.off === true ? { off: true } : {}),
  };
}

/** One server as a stored object holds it; anything that is not a server is left out. */
export function decodeMcpServers(value: unknown): readonly BotMcpServer[] {
  if (!Array.isArray(value)) return [];
  const found: BotMcpServer[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry["name"] !== "string" || typeof entry["command"] !== "string") continue;
    const args = Array.isArray(entry["args"]) ? entry["args"].filter((item): item is string => typeof item === "string") : [];
    const envNames = Array.isArray(entry["envNames"]) ? entry["envNames"].filter((item): item is string => typeof item === "string") : [];
    found.push({ name: entry["name"], command: entry["command"], args, envNames, ...(entry["off"] === true ? { off: true } : {}) });
  }
  return found;
}

/** A copy of one server's definition that shares no list with the stored one. */
export function copyMcpServer(server: BotMcpServer) {
  return {
    name: server.name,
    command: server.command,
    args: [...server.args],
    envNames: [...server.envNames],
    ...(server.off === true ? { off: true } : {}),
  };
}
