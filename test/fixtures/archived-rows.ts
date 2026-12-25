/** Reading a store's raw rows and its archive files, for the tests of archiving. */

import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface RawRow {
  readonly seq: number;
  readonly kind: string;
  readonly object_type: string | null;
  readonly object_id: string | null;
  readonly payload: unknown;
  readonly cause: unknown;
  readonly time: number;
}

interface StoredRow {
  readonly seq: number;
  readonly kind: string;
  readonly object_type: string | null;
  readonly object_id: string | null;
  readonly payload: string;
  readonly cause: string;
  readonly time: number;
}

/** Every fact of the store at `path`, with its payload and cause read as JSON. */
export function storeRows(path: string): readonly RawRow[] {
  const database = new Database(path);
  try {
    return database
      .query<StoredRow, []>("SELECT seq, kind, object_type, object_id, payload, cause, time FROM facts ORDER BY seq")
      .all()
      .map((row) => ({ ...row, payload: JSON.parse(row.payload) as unknown, cause: JSON.parse(row.cause) as unknown }));
  } finally {
    database.close();
  }
}

/** The finished files of an archive folder, in name order. */
export function archiveFiles(folder: string): readonly string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => !name.startsWith("."))
    .sort()
    .map((name) => join(folder, name));
}

/** Every row of every archive file, as `zstd -d` shows them. */
export function archivedRows(folder: string): readonly RawRow[] {
  return archiveFiles(folder).flatMap((file) =>
    Bun.zstdDecompressSync(readFileSync(file))
      .toString("utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as RawRow),
  );
}
