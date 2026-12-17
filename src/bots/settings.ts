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

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function textList(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const found: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) return undefined;
    found.push(item);
  }
  return found;
}

/** Reads and validates the file; a missing file is no bots, a broken one is reported. */
export async function readHomeBots(home: string): Promise<HomeBotsRead> {
  const path = botsSettingsPath(home);
  const fail = (message: string): HomeBotsRead => ({
    ok: false,
    bots: [],
    message: `${path} ${message}`,
  });
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, bots: [] };
    return fail(`cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return fail(`is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) return fail("must be a JSON object");
  for (const key of Object.keys(raw)) {
    if (key !== "bots" && key !== "$schema") return fail(`has unknown field "${key}"`);
  }
  const entries = raw["bots"];
  if (entries === undefined) return { ok: true, bots: [] };
  if (!isRecord(entries)) return fail("bots must be an object");
  const bots: HomeBot[] = [];
  for (const [name, entry] of Object.entries(entries)) {
    if (!BOT_NAME_PATTERN.test(name)) {
      return fail(`has a bot name "${name}" that is not lowercase letters, digits, _ or -`);
    }
    if (!isRecord(entry)) return fail(`bot ${name} must be an object`);
    for (const key of Object.keys(entry)) {
      if (
        key !== "folder" &&
        key !== "path" &&
        key !== "cwd" &&
        key !== "agent" &&
        key !== "harness" &&
        key !== "model" &&
        key !== "effort" &&
        key !== "skillPaths" &&
        key !== "skills"
      ) {
        return fail(`bot ${name} has unknown field "${key}"`);
      }
    }
    const writtenFolder = nonEmpty(entry["folder"] ?? entry["path"] ?? entry["cwd"]);
    const agent = nonEmpty(entry["agent"] ?? entry["harness"]);
    if (agent === undefined) return fail(`bot ${name} needs an agent`);
    const model = nonEmpty(entry["model"]);
    if (entry["model"] !== undefined && model === undefined) {
      return fail(`bot ${name} model must be a non-empty string`);
    }
    const effort = nonEmpty(entry["effort"]);
    if (entry["effort"] !== undefined && effort === undefined) {
      return fail(`bot ${name} effort must be a non-empty string`);
    }
    const skillPaths = textList(entry["skillPaths"] ?? entry["skills"]);
    if (skillPaths === undefined) {
      return fail(`bot ${name} skillPaths must be a list of non-empty strings`);
    }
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
  return { ok: true, bots };
}
