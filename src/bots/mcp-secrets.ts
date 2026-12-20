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

function readAll(home: string): Record<string, BotMcpSecrets> {
  let text: string;
  try {
    text = readFileSync(mcpSecretsPath(home), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw new McpSecretsError("the file of secrets cannot be read");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new McpSecretsError("the file of secrets is not valid JSON, so nothing in it is used");
  }
  if (!isRecord(raw)) throw new McpSecretsError("the file of secrets is not an object, so nothing in it is used");
  const found: Record<string, BotMcpSecrets> = {};
  for (const [bot, servers] of Object.entries(raw)) {
    if (!isRecord(servers)) continue;
    const kept: Record<string, Record<string, string>> = {};
    for (const [server, values] of Object.entries(servers)) {
      if (!isRecord(values)) continue;
      const row: Record<string, string> = {};
      for (const [name, value] of Object.entries(values)) if (typeof value === "string") row[name] = value;
      kept[server] = row;
    }
    found[bot] = kept;
  }
  return found;
}

/** The secrets of one bot's servers; none when it has none. Throws `McpSecretsError` when the file cannot be read. */
export function readMcpSecrets(home: string, bot: string): BotMcpSecrets {
  return readAll(home)[bot] ?? {};
}

/** Replaces the secrets of one bot, the others kept; an empty set removes its entry. */
export async function writeMcpSecrets(home: string, bot: string, secrets: BotMcpSecrets): Promise<void> {
  const all = readAll(home);
  const empty = Object.values(secrets).every((row) => Object.keys(row).length === 0);
  if (empty && all[bot] === undefined) return;
  if (empty) delete all[bot];
  else all[bot] = secrets;
  await writeJsonAtomic(mcpSecretsPath(home), all, { space: 2, mode: MCP_SECRETS_MODE });
}

/** Every secret value of a bot, for hiding them in what is shown. */
export function mcpSecretValues(secrets: BotMcpSecrets): readonly string[] {
  return Object.values(secrets).flatMap((row) => Object.values(row));
}
