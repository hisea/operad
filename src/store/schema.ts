/** The store schema, its version and its migrations. */

import type { Database } from "bun:sqlite";
import { writeImmediate } from "../platform/index.ts";
import { hasIndex, hasTable, readSchemaVersion } from "../platform/sqlite-schema.ts";
import { SchemaVersionError } from "./errors.ts";

/**
 * The store schema version. Version 1 held facts and objects; version 2 adds
 * idempotent appends and the by-object fact index; version 3 adds the by-kind
 * fact index. A newer store is refused rather than guessed at.
 */
export const SCHEMA_VERSION = 3;

/** The current base schema; every statement is `IF NOT EXISTS`. */
export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS schema_version (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS facts (
    seq         INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL,
    object_type TEXT,
    object_id   TEXT,
    payload     TEXT NOT NULL,
    cause       TEXT NOT NULL,
    time        INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS facts_by_object
    ON facts (object_type, object_id, seq);
  CREATE INDEX IF NOT EXISTS facts_by_kind
    ON facts (kind, seq);
  CREATE TABLE IF NOT EXISTS appends (
    idempotency_key TEXT PRIMARY KEY,
    first_seq       INTEGER NOT NULL,
    last_seq        INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS objects (
    type    TEXT NOT NULL,
    id      TEXT NOT NULL,
    data    TEXT NOT NULL,
    version INTEGER NOT NULL,
    cause   TEXT NOT NULL,
    time    INTEGER NOT NULL,
    PRIMARY KEY (type, id)
  );
`;

/** True when an open would have to change a current store's schema. */
export function schemaNeedsWork(database: Database): boolean {
  return (
    !hasTable(database, "facts") ||
    !hasTable(database, "objects") ||
    !hasTable(database, "appends") ||
    !hasIndex(database, "facts_by_object") ||
    !hasIndex(database, "facts_by_kind")
  );
}

/**
 * Upgrade an older store one version at a time, in place. Each step is one
 * immediate transaction, so two processes opening the same old file cannot
 * both apply it, and existing facts and objects stay as they are.
 */
export function migrateSchema(
  database: Database,
  path: string,
  from: number,
): number {
  let version = from;
  while (version < SCHEMA_VERSION) {
    if (version === 1) {
      writeImmediate(database, () => {
        database.exec(`
          CREATE INDEX IF NOT EXISTS facts_by_object
            ON facts (object_type, object_id, seq);
          CREATE TABLE IF NOT EXISTS appends (
            idempotency_key TEXT PRIMARY KEY,
            first_seq       INTEGER NOT NULL,
            last_seq        INTEGER NOT NULL
          );
        `);
        database.run("UPDATE schema_version SET version = ? WHERE id = 1", [2]);
      });
      version = 2;
      continue;
    }
    if (version === 2) {
      writeImmediate(database, () => {
        database.exec(`
          CREATE INDEX IF NOT EXISTS facts_by_kind
            ON facts (kind, seq);
        `);
        database.run("UPDATE schema_version SET version = ? WHERE id = 1", [3]);
      });
      version = 3;
      continue;
    }
    throw new SchemaVersionError(
      `store ${path} uses schema_version ${version}, but this build requires ${SCHEMA_VERSION}`,
    );
  }
  return version;
}

/** Creates a fresh schema, migrates an old one, and repairs lost base tables. */
export function ensureSchema(database: Database, path: string): void {
  let version = readSchemaVersion(database);
  if (version === undefined) {
    // One immediate transaction for the whole schema: a second process opening
    // the file at the same time waits in the busy handler, then finds it done.
    writeImmediate(database, () => {
      database.exec(SCHEMA);
      database.run("INSERT OR IGNORE INTO schema_version (id, version) VALUES (1, ?)", [
        SCHEMA_VERSION,
      ]);
    });
    version = readSchemaVersion(database);
  }

  if (version === undefined) {
    throw new SchemaVersionError(`store ${path} has no valid schema_version`);
  }
  if (version > SCHEMA_VERSION) {
    throw new SchemaVersionError(
      `store ${path} uses schema_version ${version}, but this build supports ${SCHEMA_VERSION}; ` +
        "upgrade operad to open it",
    );
  }
  if (version < SCHEMA_VERSION) {
    version = migrateSchema(database, path, version);
  }
  if (version !== SCHEMA_VERSION) {
    throw new SchemaVersionError(
      `store ${path} uses schema_version ${version}, but this build requires ${SCHEMA_VERSION}`,
    );
  }

  if (!schemaNeedsWork(database)) return;
  writeImmediate(database, () => {
    database.exec(SCHEMA);
  });
}
