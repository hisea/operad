/**
 * The bots of a home, in `$OPERAD_HOME/bots.json`: each bot's folder, agent,
 * model, effort and skill paths. The file's shape and bounds are in
 * `bots.schema.json` beside this module.
 */

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";
import { BOT_NAME_PATTERN, botFolder } from "./bots.ts";
import { expandMemoryPath } from "./memory.ts";

/** The file name of the bots settings under the operad home. */
export const BOTS_SETTINGS_FILE = "bots.json";

/** The `$id` of the shipped schema. */
export const BOTS_SETTINGS_SCHEMA = "https://operad.io/schemas/bots.schema.json";

/** The schema file name beside the module. */
export const BOTS_SCHEMA_FILE = "bots.schema.json";

/** One bot as the home's settings name it. */
export interface HomeBot {
  readonly id: string;
  readonly name: string;
  readonly folder: string;
  readonly agent: string;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly skillPaths: readonly string[];
}

export type HomeBotsRead =
  | { readonly ok: true; readonly bots: readonly HomeBot[] }
  | { readonly ok: false; readonly bots: readonly HomeBot[]; readonly message: string };

export const botsSettingsPath = (home: string): string => join(home, BOTS_SETTINGS_FILE);

/** A bots settings value that breaks the schema. */
export class BotSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BotSettingsError";
  }
}

function fail(field: string, detail: string): never {
  throw new BotSettingsError(detail === "" ? field : `${field}: ${detail}`);
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(field, "must be a non-empty string");
  }
  return value;
}

function optionalString(
  entry: Record<string, unknown>,
  key: string,
  field: string,
): string | undefined {
  if (!Object.hasOwn(entry, key)) return undefined;
  return nonEmpty(entry[key], field);
}

function stringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) fail(field, "must be a list of non-empty strings");
  return value.map((item, index) => nonEmpty(item, `${field}[${index}]`));
}

export const BOT_FIELDS: ReadonlySet<string> = new Set([
  "folder",
  "path",
  "cwd",
  "agent",
  "harness",
  "model",
  "effort",
  "skillPaths",
  "skills",
]);

/** Validates a bots settings value against the shipped schema, resolving folders. */
export function validateBotsSettings(home: string, value: unknown): readonly HomeBot[] {
  if (!isRecord(value)) fail("settings", "must be a JSON object");
  for (const key of Object.keys(value)) {
    if (key !== "$schema" && key !== "bots") {
      fail(key, "is not a bot setting");
    }
  }
  if (Object.hasOwn(value, "$schema") && typeof value["$schema"] !== "string") {
    fail("$schema", "must be a string");
  }
  const entries = value["bots"];
  if (entries === undefined) return [];
  if (!isRecord(entries)) fail("bots", "must be an object");
  const bots: HomeBot[] = [];
  for (const [name, entry] of Object.entries(entries)) {
    if (!BOT_NAME_PATTERN.test(name)) {
      fail(
        `bots.${name}`,
        'a name is lowercase letters, digits, "_", "-" and starts with a letter or digit',
      );
    }
    if (!isRecord(entry)) fail(`bots.${name}`, "must be an object");
    for (const key of Object.keys(entry)) {
      if (!BOT_FIELDS.has(key)) fail(`bots.${name}.${key}`, "is not a bot setting");
    }
    const writtenFolder = [
      optionalString(entry, "folder", `bots.${name}.folder`),
      optionalString(entry, "path", `bots.${name}.path`),
      optionalString(entry, "cwd", `bots.${name}.cwd`),
    ].find((item) => item !== undefined);
    const agent =
      optionalString(entry, "agent", `bots.${name}.agent`) ??
      optionalString(entry, "harness", `bots.${name}.harness`);
    if (agent === undefined) fail(`bots.${name}.agent`, "must be a non-empty string");
    const model = optionalString(entry, "model", `bots.${name}.model`);
    const effort = optionalString(entry, "effort", `bots.${name}.effort`);
    const listedSkills = entry["skillPaths"] ?? entry["skills"];
    const skillPaths =
      listedSkills === undefined
        ? []
        : stringList(listedSkills, `bots.${name}.skillPaths`);
    const folder =
      writtenFolder === undefined
        ? resolve(botFolder(home, name))
        : resolve(expandMemoryPath(writtenFolder, home));
    bots.push({
      id: name,
      name,
      folder,
      agent,
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      skillPaths,
    });
  }
  return bots;
}

/** Reads and validates the file; a missing file is no bots, a broken one is reported. */
export async function readHomeBots(home: string): Promise<HomeBotsRead> {
  const path = botsSettingsPath(home);
  const failRead = (detail: string): HomeBotsRead => ({
    ok: false,
    bots: [],
    message: `${path} ${detail}`,
  });
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, bots: [] };
    return failRead(`cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return failRead(`is not valid JSON: ${messageOf(error)}`);
  }
  try {
    return { ok: true, bots: validateBotsSettings(home, raw) };
  } catch (error) {
    return failRead(messageOf(error));
  }
}
