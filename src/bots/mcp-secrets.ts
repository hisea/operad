/**
 * The secrets of a bot's MCP servers: the values of the environment names its
 * servers list. They are kept in `$OPERAD_HOME/mcp-secrets.json`, a file only
 * the person's account reads (mode 600), apart from `bots.json`. The values are
 * never sent back to a client, and no text here, an error's included, holds one.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "../platform/index.ts";
import { isMissingFile, isRecord } from "../platform/support.ts";

/** The file's name under the operad home. */
export const MCP_SECRETS_FILE = "mcp-secrets.json";

/** The `$id` of the shipped schema, in `mcp-secrets.schema.json` beside this module. */
export const MCP_SECRETS_SCHEMA = "https://operad.io/schemas/mcp-secrets.schema.json";

/** The schema file name beside the module. */
export const MCP_SECRETS_SCHEMA_FILE = "mcp-secrets.schema.json";

/** The mode of the file: the person's account only. */
export const MCP_SECRETS_MODE = 0o600;

/** The values of one bot's servers: server name, then environment name, then value. */
export type BotMcpSecrets = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The secrets file cannot be read; it says nothing of what is in it. */
export class McpSecretsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpSecretsError";
  }
}

export const mcpSecretsPath = (home: string): string => join(home, MCP_SECRETS_FILE);

const BOT_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const SERVER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const ENV_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const LEAST_VALUE = 6;
const MOST_VALUE = 20_000;

/** A name of the file, cut short so a line that names it stays one line. */
function shown(name: string): string {
  const flat = name.replace(/\s+/g, " ");
  return flat.length > 60 ? `${flat.slice(0, 59)}…` : flat;
}

interface Read {
  /** The secrets of the bots whose entry keeps to the schema. */
  readonly found: Record<string, BotMcpSecrets>;
  /** For a bot whose entry breaks the schema: the line that says which name, never a value. */
  readonly bad: Record<string, string>;
  /** The entries that break the schema as the file has them, so a write for another bot leaves them alone. */
  readonly raw: Record<string, unknown>;
}

// One bot's entry against `mcp-secrets.schema.json`: the first name or value that breaks it is named.
function problemOf(entry: unknown): string | undefined {
  if (!isRecord(entry)) return "the file of secrets has no list of servers for this bot, so its secrets are not used";
  for (const [server, values] of Object.entries(entry)) {
    if (!SERVER_PATTERN.test(server)) return `the file of secrets has a name that is not allowed: "${shown(server)}", so the secrets of this bot are not used`;
    if (!isRecord(values)) return `the file of secrets has no list of values under "${shown(server)}", so the secrets of this bot are not used`;
    for (const [name, value] of Object.entries(values)) {
      if (!ENV_PATTERN.test(name)) return `the file of secrets has a name that is not allowed: "${shown(name)}", so the secrets of this bot are not used`;
      if (typeof value !== "string" || value.length < LEAST_VALUE || value.length > MOST_VALUE) {
        return `the file of secrets has a value of ${name} that is not a text of ${LEAST_VALUE} to ${MOST_VALUE} characters, so the secrets of this bot are not used`;
      }
    }
  }
  return undefined;
}

function readAll(home: string): Read {
  let text: string;
  try {
    text = readFileSync(mcpSecretsPath(home), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { found: {}, bad: {}, raw: {} };
    throw new McpSecretsError("the file of secrets cannot be read");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new McpSecretsError("the file of secrets is not valid JSON, so nothing in it is used");
  }
  if (!isRecord(parsed)) throw new McpSecretsError("the file of secrets is not an object, so nothing in it is used");
  const found: Record<string, BotMcpSecrets> = {};
  const bad: Record<string, string> = {};
  const raw: Record<string, unknown> = {};
  for (const [bot, entry] of Object.entries(parsed)) {
    const problem = BOT_PATTERN.test(bot) ? problemOf(entry) : `the file of secrets has a name that is not allowed: "${shown(bot)}", so it is not used`;
    if (problem !== undefined) {
      bad[bot] = problem;
      raw[bot] = entry;
    } else {
      found[bot] = entry as BotMcpSecrets;
    }
  }
  return { found, bad, raw };
}

/** Every text of the file that could be a value: all bots, even an entry that breaks its schema. None when the file is missing or cannot be read. */
export function allMcpSecretValues(home: string): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(mcpSecretsPath(home), "utf8"));
  } catch {
    return [];
  }
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      if (value.length >= LEAST_VALUE) found.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item);
    } else if (isRecord(value)) {
      for (const item of Object.values(value)) walk(item);
    }
  };
  walk(parsed);
  return [...found];
}

const writeListeners = new Set<(home: string) => void>();

/** Calls `listener` with the home after the file of secrets was written here; returns how to stop. */
export function onMcpSecretsWritten(listener: (home: string) => void): () => void {
  writeListeners.add(listener);
  return () => void writeListeners.delete(listener);
}

/** The secrets of one bot's servers; none when it has none. Throws `McpSecretsError` when the file cannot be read or the bot's entry breaks its schema (the line names the name, never a value). */
export function readMcpSecrets(home: string, bot: string): BotMcpSecrets {
  const read = readAll(home);
  const problem = read.bad[bot];
  if (problem !== undefined) throw new McpSecretsError(problem);
  return read.found[bot] ?? {};
}

/** Replaces the secrets of one bot, the others kept; an empty set removes its entry. */
export async function writeMcpSecrets(home: string, bot: string, secrets: BotMcpSecrets): Promise<void> {
  const read = readAll(home);
  const all: Record<string, unknown> = { ...read.raw, ...read.found };
  const empty = Object.values(secrets).every((row) => Object.keys(row).length === 0);
  if (empty && all[bot] === undefined) return;
  if (empty) delete all[bot];
  else all[bot] = secrets;
  await writeJsonAtomic(mcpSecretsPath(home), all, { space: 2, mode: MCP_SECRETS_MODE });
  for (const listener of [...writeListeners]) listener(home);
}

/** Every secret value of a bot, for hiding them in what is shown. */
export function mcpSecretValues(secrets: BotMcpSecrets): readonly string[] {
  return Object.values(secrets).flatMap((row) => Object.values(row));
}
