/**
 * Giving the disk back what a store no longer uses. Archived contents leave
 * free pages, which sqlite uses again; the file itself only gets smaller with a
 * `VACUUM`. That rewrites the whole store and holds the thread, so it runs only
 * at a start of the server, before it serves, and only when it is worth it.
 */

import { Database } from "bun:sqlite";
import { existsSync, statfsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { setBusyTimeout } from "../platform/sqlite-open.ts";
import { readSchemaVersion } from "../platform/sqlite-schema.ts";
import { messageOf } from "../platform/support.ts";
import { SCHEMA_VERSION } from "./schema.ts";

/** The share of the file and the bytes that must be free before it is rewritten. */
export const RECLAIM_FREE_SHARE = 0.3;
export const RECLAIM_FREE_BYTES = 100 * 1024 * 1024;

export interface FileUse {
  readonly fileBytes: number;
  readonly freeBytes: number;
  /** What is free on the disk the store is on. */
  readonly diskFreeBytes: number;
}

/** Whether the file is worth rewriting and the disk has room for it: about twice what remains. */
export function worthReclaiming(use: FileUse, minimum = RECLAIM_FREE_BYTES): boolean {
  if (use.freeBytes < minimum || use.freeBytes < use.fileBytes * RECLAIM_FREE_SHARE) return false;
  return use.diskFreeBytes >= 2 * (use.fileBytes - use.freeBytes);
}

export interface ReclaimOptions {
  /** The database file. */
  readonly path: string;
  readonly log: (message: string) => void;
  /** The fewest free bytes; for a test. */
  readonly minimumBytes?: number | undefined;
  /** What is free on the disk; for a test. */
  readonly diskFreeBytes?: (() => number) | undefined;
}

const megabytes = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))} MB`;

function diskFree(path: string): number {
  const info = statfsSync(dirname(path));
  return info.bavail * info.bsize;
}

function pragma(database: Database, name: string): number {
  return database.query<Record<string, number>, []>(`PRAGMA ${name}`).get()?.[name] ?? 0;
}

/** Rewrites the store when that is worth it. A failure is told and changes nothing. */
export function reclaimStoreSpace({ path, log, minimumBytes, diskFreeBytes }: ReclaimOptions): void {
  if (!existsSync(path)) return;
  let database: Database | undefined;
  try {
    database = new Database(path, { readwrite: true });
    setBusyTimeout(database);
    // A store of another version is the open's to refuse or move.
    if (readSchemaVersion(database) !== SCHEMA_VERSION) return;
    const pageSize = pragma(database, "page_size");
    const use: FileUse = {
      fileBytes: pragma(database, "page_count") * pageSize,
      freeBytes: pragma(database, "freelist_count") * pageSize,
      diskFreeBytes: diskFreeBytes?.() ?? diskFree(path),
    };
    if (!worthReclaiming(use, minimumBytes)) return;
    const before = statSync(path).size;
    database.run("VACUUM");
    // The rewritten store is in the write-ahead log until this.
    database.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
    log(`store.sqlite was ${megabytes(before)} and is ${megabytes(statSync(path).size)} after giving back its free space`);
  } catch (error) {
    log(`store.sqlite could not give back its free space: ${messageOf(error)}`);
  } finally {
    database?.close();
  }
}
