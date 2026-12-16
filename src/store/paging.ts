/** Paging, cursor and `where` rules for object lists. */

import { CursorError, WhereError } from "./errors.ts";
import type { FilterValue, JsonObject, ListOptions } from "./types.ts";

/** The number of objects one page holds when the caller names none. */
export const DEFAULT_PAGE_LIMIT = 100;

/** The largest page any caller may ask for. */
export const MAX_PAGE_LIMIT = 1000;

/** The limit a page uses: 100 by default, no more than 1000. */
export function pageLimit(value: number | undefined, field = "limit"): number {
  if (value === undefined) return DEFAULT_PAGE_LIMIT;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${field}: must be a positive integer`);
  }
  return Math.min(value, MAX_PAGE_LIMIT);
}

/** A stable text form of a JSON value, used to compare filter values. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value).sort();
    const record = value as Record<string, unknown>;
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  if (value === undefined) return "undefined";
  return JSON.stringify(value) ?? "null";
}

/** The fingerprint a list cursor carries, so a filter cannot be swapped. */
export function whereFingerprint(where: Readonly<Record<string, FilterValue>>): string {
  return canonical(where);
}

function isFilterValue(value: unknown): value is FilterValue {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** Refuses a filter whose value is not a JSON scalar. */
export function assertWhere(
  where: Readonly<Record<string, FilterValue>> | undefined,
  label: string,
): void {
  if (where === undefined) return;
  if (typeof where !== "object" || where === null || Array.isArray(where)) {
    throw new WhereError(`${label}: where: must be an object of field: value filters`);
  }
  for (const [field, value] of Object.entries(where)) {
    if (field.length === 0) {
      throw new WhereError(`${label}: where: a field name must not be empty`);
    }
    if (!isFilterValue(value)) {
      throw new WhereError(
        `${label}: where.${field}: must be a string, number, boolean or null`,
      );
    }
  }
}

/** True when every filter field equals the object's field. */
export function matchesWhere(
  data: JsonObject,
  where: Readonly<Record<string, FilterValue>> | undefined,
): boolean {
  if (where === undefined) return true;
  for (const [field, value] of Object.entries(where)) {
    if (canonical(data[field]) !== canonical(value)) return false;
  }
  return true;
}

/** Encodes an opaque cursor that a client only passes back. */
export function encodeCursor(payload: Readonly<Record<string, unknown>>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** Decodes a cursor and names the call when it is not one this store made. */
export function decodeCursor(
  cursor: string,
  label: string,
): Record<string, unknown> {
  let text: string;
  try {
    text = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    throw new CursorError(`${label}: invalid cursor`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new CursorError(`${label}: invalid cursor`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CursorError(`${label}: invalid cursor`);
  }
  return value as Record<string, unknown>;
}

/** The id after which a list page continues; refuses a cursor from another call. */
export function listCursor(
  type: string,
  options: ListOptions,
  fingerprint: string,
): string | undefined {
  if (options.cursor === undefined) return undefined;
  const label = `list "${type}"`;
  const cursor = decodeCursor(options.cursor, label);
  if (cursor.kind !== "list") throw new CursorError(`${label}: invalid cursor`);
  if (cursor.type !== type) {
    throw new CursorError(
      `${label}: the cursor belongs to object type "${String(cursor.type)}"`,
    );
  }
  if (cursor.where !== fingerprint) {
    throw new CursorError(`${label}: the cursor was made for a different filter`);
  }
  if (typeof cursor.after !== "string") throw new CursorError(`${label}: invalid cursor`);
  return cursor.after;
}
