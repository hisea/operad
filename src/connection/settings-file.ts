/**
 * The first steps of reading a settings file of the connection: the file, its
 * JSON, and that it is an object with known fields only. Each reader checks its
 * own fields.
 */

import { readFile } from "node:fs/promises";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";

/** The file's object; undefined when there is no file; otherwise why it is refused, to follow the file's name. */
export async function readSettingsObject(path: string, fields: readonly string[]): Promise<Record<string, unknown> | string | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    return isMissingFile(error) ? undefined : `cannot be read: ${messageOf(error)}`;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return `is not valid JSON: ${messageOf(error)}`;
  }
  if (!isRecord(raw)) return "must be a JSON object";
  const unknown = Object.keys(raw).find((key) => !fields.includes(key));
  return unknown === undefined ? raw : `has unknown field "${unknown}"`;
}
