/** The store schema, its version and its migrations. */

import type { Database } from "bun:sqlite";
import { writeImmediate } from "../platform/index.ts";
import { hasIndex, hasTable, readSchemaVersion } from "../platform/sqlite-schema.ts";
import { SchemaVersionError } from "./errors.ts";

/**
 * The store schema version. Version 1 held facts and objects; version 2 adds
 * idempotent appends and the by-object fact index; version 3 adds the by-kind
 * fact index; version 4 keeps a task's messages as objects of their own, not
 * inside the task; version 5 does the same with a task's long texts, and with
 * what a session was told of each task. A newer store is refused rather than
 * guessed at.
 */
export const SCHEMA_VERSION = 5;

/** The object type of one message of a task (schema version 4). */
export const TASK_MESSAGE_OBJECT_TYPE = "task-message";

/** The id of a task's message: the task's id, "/", and its place from 0 in eight digits. */
export function taskMessageId(task: string, index: number): string {
  return `${task}/${String(index).padStart(8, "0")}`;
}

/** The object type of one long text of a task, `{ value }` (schema version 5). */
export const TASK_TEXT_OBJECT_TYPE = "task-text";

/** The task fields with rows of their own: the ones that are long and seldom change. */
export const TASK_TEXT_FIELDS = ["openerText", "result", "findings"] as const;

/** The id of one long text of a task: the task's id, "/", and the field. */
export function taskTextId(task: string, field: (typeof TASK_TEXT_FIELDS)[number]): string {
  return `${task}/${field}`;
}

/** The object type of what a session was told of one task (schema version 5). */
export const TOLD_OBJECT_TYPE = "mcp-told";

/** The object type of one automatic return of a task to work. */
export const TASK_RETURN_OBJECT_TYPE = "task-return";

/** The id of a task's return to work at its place from 0. */
export function taskReturnId(task: string, index: number): string {
  return `${task}/${String(index).padStart(8, "0")}`;
}

/** The id of what a session was told of a task: the session, "/", and the task's id. */
export function toldId(session: string, task: string): string {
  return `${session}/${task}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsedObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Version 4: every task row's `messages` become one object each, with the
 * task row's cause and time, and the task row keeps the rest of its data and
 * its version. A row whose messages are not a list of objects is left as it
 * is; the task reader still reads messages held inside a task.
 */
function moveTaskMessages(database: Database): void {
  const rows = database
    .query<{ readonly id: string; readonly data: string; readonly cause: string; readonly time: number }, []>(
      "SELECT id, data, cause, time FROM objects WHERE type = 'task'",
    )
    .all();
  const insert = database.prepare(
    "INSERT OR REPLACE INTO objects (type, id, data, version, cause, time) VALUES (?, ?, ?, 1, ?, ?)",
  );
  const update = database.prepare("UPDATE objects SET data = ? WHERE type = 'task' AND id = ?");
  try {
    for (const row of rows) {
      const data = parsedObject(row.data);
      if (data === undefined) continue;
      const { messages, ...rest } = data;
      if (!Array.isArray(messages) || !messages.every(isObject)) continue;
      messages.forEach((message, index) => {
        insert.run(TASK_MESSAGE_OBJECT_TYPE, taskMessageId(row.id, index), JSON.stringify(message), row.cause, row.time);
      });
      update.run(JSON.stringify(rest), row.id);
    }
  } finally {
    insert.finalize();
    update.finalize();
  }
}

/**
 * Version 5: every task row's long texts, and every task a session was told
 * of, become one object each, with the cause and time of the row they were in.
 * The task row keeps its version; the session's one row goes. A value that is
 * not what its field holds stays where it is, for the reader. One row is in
 * memory at a time, and the fact log is not touched.
 */
function moveTextsAndTold(database: Database): void {
  const ids = (type: string): readonly string[] =>
    database.query<{ readonly id: string }, [string]>("SELECT id FROM objects WHERE type = ?").all(type).map((row) => row.id);
  const read = database.prepare<{ readonly data: string; readonly cause: string; readonly time: number }, [string, string]>(
    "SELECT data, cause, time FROM objects WHERE type = ? AND id = ?",
  );
  const insert = database.prepare(
    "INSERT OR REPLACE INTO objects (type, id, data, version, cause, time) VALUES (?, ?, ?, 1, ?, ?)",
  );
  const update = database.prepare("UPDATE objects SET data = ? WHERE type = 'task' AND id = ?");
  const remove = database.prepare("DELETE FROM objects WHERE type = ? AND id = ?");
  try {
    for (const id of ids("task")) {
      const row = read.get("task", id);
      const data = row === null ? undefined : parsedObject(row.data);
      if (row === null || data === undefined) continue;
      let moved = false;
      for (const field of TASK_TEXT_FIELDS) {
        const value = data[field];
        if (field === "findings" ? !Array.isArray(value) : typeof value !== "string") continue;
        insert.run(TASK_TEXT_OBJECT_TYPE, taskTextId(id, field), JSON.stringify({ value }), row.cause, row.time);
        delete data[field];
        moved = true;
      }
      if (moved) update.run(JSON.stringify(data), id);
    }
    for (const session of ids(TOLD_OBJECT_TYPE)) {
      const row = read.get(TOLD_OBJECT_TYPE, session);
      const tasks = row === null ? undefined : parsedObject(row.data)?.["tasks"];
      if (row === null || !isObject(tasks)) continue;
      remove.run(TOLD_OBJECT_TYPE, session);
      for (const [task, told] of Object.entries(tasks)) {
        if (isObject(told)) insert.run(TOLD_OBJECT_TYPE, toldId(session, task), JSON.stringify(told), row.cause, row.time);
      }
    }
  } finally {
    for (const statement of [read, insert, update, remove]) statement.finalize();
  }
}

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
  CREATE INDEX IF NOT EXISTS facts_by_time
    ON facts (object_type, time, seq);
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
  CREATE INDEX IF NOT EXISTS objects_task_state_id
    ON objects (type, json_extract(data, '$.state'), id);
  CREATE INDEX IF NOT EXISTS objects_task_created
    ON objects (type, json_extract(data, '$.createdAt'));
  CREATE INDEX IF NOT EXISTS objects_task_updated
    ON objects (type, json_extract(data, '$.updatedAt'));
  CREATE INDEX IF NOT EXISTS objects_return_at
    ON objects (type, json_extract(data, '$.at'));
`;

/** True when an open would have to change a current store's schema. */
export function schemaNeedsWork(database: Database): boolean {
  return (
    !hasTable(database, "facts") ||
    !hasTable(database, "objects") ||
    !hasTable(database, "appends") ||
    !hasIndex(database, "facts_by_object") ||
    !hasIndex(database, "facts_by_kind") ||
    !hasIndex(database, "facts_by_time") ||
    !hasIndex(database, "objects_task_state_id") ||
    !hasIndex(database, "objects_task_created") ||
    !hasIndex(database, "objects_task_updated") ||
    !hasIndex(database, "objects_return_at")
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
    if (version === 3) {
      writeImmediate(database, () => {
        moveTaskMessages(database);
        database.run("UPDATE schema_version SET version = ? WHERE id = 1", [4]);
      });
      version = 4;
      continue;
    }
    if (version === 4) {
      writeImmediate(database, () => {
        moveTextsAndTold(database);
        database.run("UPDATE schema_version SET version = ? WHERE id = 1", [5]);
      });
      version = 5;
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
