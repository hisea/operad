/**
 * The Telegram connection's home settings: `$OPERAD_HOME/telegram.json` holds
 * the allowed chat ids and the default bot, and `$OPERAD_HOME/secrets/telegram.json`
 * holds the bot token (0600 in a 0700 directory), read the way the old package
 * read it and never put in a settings file, a log line or an error.
 */

import { chmod, mkdir, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { writeJsonAtomic } from "../../platform/atomic-write.ts";
import { isMissingFile, isRecord, messageOf } from "../../platform/support.ts";
import { Secret } from "../../store/index.ts";

/** The file name of the Telegram settings under the operad home. */
export const TELEGRAM_SETTINGS_FILE = "telegram.json";

/** The name of the secret that holds the Bot API token. */
export const TOKEN_SECRET = "token";

/** The bot a chat is bound to when the settings name none. */
export const DEFAULT_BOT = "default";

/** The directory that holds every plugin's secret file. */
export function secretsDirectory(home: string): string {
  return join(home, "secrets");
}

/** The file the Telegram token lives in. */
export function telegramSecretPath(home: string): string {
  return join(secretsDirectory(home), "telegram.json");
}

/** The JSON Schema of the Telegram settings (also shipped as `telegram.schema.json`). */
export const TELEGRAM_SETTINGS = {
  type: "object",
  properties: {
    users: {
      type: "array",
      title: "Allowed Telegram chats",
      items: { type: "integer", minimum: 1 },
      default: [],
      description:
        "The Telegram chat ids whose private messages become messages to one of the home's bots.",
    },
    bot: {
      type: "string",
      title: "Default bot",
      minLength: 1,
      default: DEFAULT_BOT,
      description: "The bot a Telegram chat is bound to when the chat writes first.",
    },
  },
  additionalProperties: false,
};

/** The file of the Telegram settings in an operad home. */
export function telegramSettingsPath(home: string): string {
  return join(home, TELEGRAM_SETTINGS_FILE);
}

/** The settings as the connection reads them, with every default filled. */
export interface TelegramSettings {
  readonly users: readonly number[];
  readonly bot: string;
}

/** What reading the home's Telegram settings returned. */
export type TelegramSettingsRead =
  | { readonly ok: true; readonly settings: TelegramSettings }
  | { readonly ok: false; readonly settings: TelegramSettings; readonly message: string };

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Reads a validated settings object; an empty setting takes its default. */
export function telegramSettings(settings: Readonly<Record<string, unknown>>): TelegramSettings {
  const users = Array.isArray(settings.users)
    ? settings.users.filter(
        (value): value is number =>
          typeof value === "number" && Number.isInteger(value) && value >= 1,
      )
    : [];
  return {
    users: [...new Set(users)],
    bot: text(settings.bot) ?? DEFAULT_BOT,
  };
}

function invalid(path: string, detail: string): TelegramSettingsRead {
  return {
    ok: false,
    settings: telegramSettings({}),
    message: `the Telegram settings file "${path}" ${detail}`,
  };
}

/**
 * Reads and validates `$OPERAD_HOME/telegram.json`. A missing file is the
 * default (off unless a token is set); an unreadable or invalid file is reported.
 */
export async function readTelegramSettings(home: string): Promise<TelegramSettingsRead> {
  const path = telegramSettingsPath(home);
  let rawText: string;
  try {
    rawText = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, settings: telegramSettings({}) };
    return invalid(path, `cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (error) {
    return invalid(path, `is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) return invalid(path, "must be a JSON object");
  for (const key of Object.keys(raw)) {
    if (key !== "$schema" && key !== "users" && key !== "bot") {
      return invalid(path, `has unknown field "${key}"`);
    }
  }
  if (raw["$schema"] !== undefined && typeof raw["$schema"] !== "string") {
    return invalid(path, "$schema must be a string");
  }
  if (raw["users"] !== undefined) {
    if (!Array.isArray(raw["users"])) return invalid(path, "users must be a list");
    for (const [index, value] of raw["users"].entries()) {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
        return invalid(path, `users[${index}] must be a positive whole number`);
      }
    }
  }
  if (raw["bot"] !== undefined) {
    if (typeof raw["bot"] !== "string" || raw["bot"].trim().length === 0) {
      return invalid(path, "bot must be a non-empty string");
    }
  }
  return {
    ok: true,
    settings: telegramSettings(raw as Readonly<Record<string, unknown>>),
  };
}

function secretError(detail: string): Error {
  return new Error(`secrets for plugin "telegram": ${detail}`);
}

function modeText(mode: number): string {
  return mode.toString(8).padStart(4, "0");
}

async function checkSecretPermissions(home: string, path: string): Promise<void> {
  const file = await stat(path);
  const fileMode = file.mode & 0o777;
  if ((fileMode & ~0o600) !== 0) {
    throw secretError(
      `the secret file is open to others (mode ${modeText(fileMode)}); it must be 0600`,
    );
  }
  const folder = await stat(secretsDirectory(home));
  const folderMode = folder.mode & 0o777;
  if ((folderMode & ~0o700) !== 0) {
    throw secretError(
      `the secrets folder is open to others (mode ${modeText(folderMode)}); it must be 0700`,
    );
  }
}

async function readSecretFile(home: string): Promise<Record<string, string>> {
  const path = telegramSecretPath(home);
  let rawText: string;
  try {
    await checkSecretPermissions(home, path);
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw error instanceof Error && error.message.startsWith("secrets for plugin") ? error : secretError(`cannot read: ${messageOf(error)}`);
  }
  try {
    rawText = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return {};
    throw secretError(`cannot read: ${messageOf(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw secretError("the file is not valid JSON");
  }
  if (!isRecord(parsed)) throw secretError("the file must hold an object");
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value === "string") values[name] = value;
  }
  return values;
}

async function writeSecretFile(home: string, values: Record<string, string>): Promise<void> {
  const directory = secretsDirectory(home);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  if (Object.keys(values).length === 0) {
    try {
      await unlink(telegramSecretPath(home));
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
    return;
  }
  await writeJsonAtomic(telegramSecretPath(home), values, { space: 2, mode: 0o600 });
}

/** The bot token, or undefined when the home has none or it is empty. */
export async function readTelegramToken(home: string): Promise<Secret<string> | undefined> {
  const values = await readSecretFile(home);
  const value = values[TOKEN_SECRET];
  return typeof value === "string" && value.trim().length > 0 ? new Secret(value) : undefined;
}

/** Stores the bot token in the home's secret file, never in `telegram.json`. */
export async function writeTelegramToken(home: string, token: string | Secret<string>): Promise<void> {
  const value = token instanceof Secret ? token.reveal() : token;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error("a Telegram token must be a non-empty string");
  }
  const values = await readSecretFile(home);
  values[TOKEN_SECRET] = value;
  await writeSecretFile(home, values);
}

/** Removes the bot token; the connection is off afterwards. */
export async function removeTelegramToken(home: string): Promise<void> {
  const values = await readSecretFile(home);
  delete values[TOKEN_SECRET];
  await writeSecretFile(home, values);
}
