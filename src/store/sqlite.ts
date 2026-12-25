/**
 * The sqlite store: one file holding the append-only fact log and object rows.
 *
 * Every append, put and remove is one `BEGIN IMMEDIATE` transaction, so a
 * process killed mid-write leaves either the whole batch or none of it. WAL
 * lets a reader keep a consistent snapshot while another process appends.
 * Writes go through the platform's `writeImmediate`, so two writers wait for
 * each other instead of failing at the busy timeout.
 */

import { Database } from "bun:sqlite";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { homePaths, isPathField, type HomePaths } from "../platform/home-paths.ts";
import {
  enableWal,
  isBusy,
  resolveSubscriptionWatch,
  setBusyTimeout,
  setPageCache,
  writeImmediate,
  type SubscriptionWatch,
} from "../platform/index.ts";
import { messageOf } from "../platform/support.ts";
import { SchemaVersionGuard } from "../platform/sqlite-schema.ts";
import {
  AlreadyExistsError,
  InvalidPayloadError,
  SchemaVersionError,
  SeqConflictError,
  StoreClosedError,
  StoreError,
} from "./errors.ts";
import {
  assertCause,
  assertJsonObject,
  assertName,
  assertObjectRef,
  assertPosition,
  validateNewFact,
} from "./facts.ts";
import {
  assertWhere,
  canonical,
  encodeCursor,
  listCursor,
  matchesWhere,
  pageLimit,
  whereFingerprint,
} from "./paging.ts";
import { ensureSchema, SCHEMA_VERSION } from "./schema.ts";
import type {
  AppendOptions,
  AppendResult,
  ArchivableBatch,
  ArchivableFact,
  ArchivableOptions,
  Fact,
  FactCause,
  JsonObject,
  JsonValue,
  ListOptions,
  ListPage,
  NewFact,
  ObjectRef,
  ObjectWrite,
  ReadOptions,
  Store,
  StoreOptions,
  StoredObject,
  WatchOptions,
} from "./types.ts";
import type { FilterValue } from "./types.ts";

/** The fact kind a `put` writes with the object row. */
export const OBJECT_PUT_FACT = "object.put";

/** How many facts a watch reads at once for its replay, so a long one is never held whole. */
const REPLAY_PAGE = 200;

/** The fact kind a `remove` writes when it deletes the object row. */
export const OBJECT_REMOVE_FACT = "object.remove";

interface FactRow {
  readonly seq: number;
  readonly kind: string;
  readonly object_type: string | null;
  readonly object_id: string | null;
  readonly payload: string;
  readonly cause: string;
  readonly time: number;
}

interface ObjectRow {
  readonly type: string;
  readonly id: string;
  readonly data: string;
  readonly version: number;
  readonly cause: string;
  readonly time: number;
}

interface AppendRow {
  readonly first_seq: number;
  readonly last_seq: number;
}

interface WatchEntry {
  readonly listener: (fact: Fact) => void;
  readonly onError: ((error: unknown) => void) | undefined;
  readonly object: ObjectRef | undefined;
  readonly kinds: ReadonlySet<string> | undefined;
  readonly objects: WatchOptions["objects"];
  readonly objectData: boolean;
  cursor: number;
}

interface QueueItem {
  readonly fact: Fact;
  readonly target: WatchEntry | undefined;
}

function factOfRow(row: FactRow, paths: HomePaths): Fact {
  const base = {
    seq: row.seq,
    kind: row.kind,
    payload: paths.parse(row.payload) as JsonValue,
    cause: JSON.parse(row.cause) as FactCause,
    time: row.time,
  };
  if (row.object_type === null || row.object_id === null) return base;
  return { ...base, object: { type: row.object_type, id: row.object_id } };
}

function parseObjectData(text: string, paths: HomePaths): JsonObject {
  const value = paths.parse(text) as JsonValue;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value;
  return {};
}

function objectOfRow(row: ObjectRow, paths: HomePaths): StoredObject {
  return {
    type: row.type,
    id: row.id,
    data: parseObjectData(row.data, paths),
    version: row.version,
    cause: JSON.parse(row.cause) as FactCause,
    time: row.time,
  };
}

/** The first id after every id that starts with `prefix`, in sqlite's byte order. */
export function prefixEnd(prefix: string): string {
  const last = prefix.charCodeAt(prefix.length - 1);
  if (prefix.length === 0 || Number.isNaN(last) || last >= 0xd800) {
    throw new InvalidPayloadError("a list prefix must end in a character below U+D800");
  }
  // U+D800 to U+DFFF are halves of a pair, not characters of their own: after U+D7FF comes U+E000.
  return prefix.slice(0, -1) + String.fromCharCode(last === 0xd7ff ? 0xe000 : last + 1);
}

/** A field name sqlite's JSON path can quote as it is. */
const PLAIN_FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The SQL test of one `where` filter, the same as `matchesWhere`: a field of
 * the same JSON type and value; a missing field matches no filter, not even null.
 */
function whereClause(field: string, value: FilterValue): { sql: string; params: (string | number)[] } {
  const path = `$.${field}`;
  if (value === null) return { sql: `json_type(data, '${path}') = 'null'`, params: [] };
  if (value === true) return { sql: `json_type(data, '${path}') = 'true'`, params: [] };
  if (value === false) return { sql: `json_type(data, '${path}') = 'false'`, params: [] };
  if (typeof value === "number") {
    return {
      sql: `json_type(data, '${path}') IN ('integer', 'real') AND json_extract(data, '${path}') = ?`,
      params: [value],
    };
  }
  return { sql: `json_type(data, '${path}') = 'text' AND json_extract(data, '${path}') = ?`, params: [value] };
}

/** Checks one range of a field and returns it. */
function checkedRange(
  field: string,
  range: { readonly from?: number | undefined; readonly to?: number | undefined },
  label: string,
): { readonly from?: number | undefined; readonly to?: number | undefined } {
  if (!PLAIN_FIELD.test(field)) throw new InvalidPayloadError(`${label}: range.${field}: a field name is letters, digits and _`);
  if (typeof range !== "object" || range === null || Array.isArray(range)) {
    throw new InvalidPayloadError(`${label}: range.${field}: must be an object with from or to`);
  }
  for (const [key, value] of Object.entries(range)) {
    if (key !== "from" && key !== "to") throw new InvalidPayloadError(`${label}: range.${field}.${key}: is not from or to`);
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
      throw new InvalidPayloadError(`${label}: range.${field}.${key}: must be a number`);
    }
  }
  return range;
}

function sameObject(fact: Fact, object: ObjectRef | undefined): boolean {
  if (object === undefined) return true;
  return fact.object !== undefined && fact.object.type === object.type && fact.object.id === object.id;
}

function openFailure(path: string, error: unknown): StoreError {
  return new StoreError(`cannot open the store at ${path}: ${messageOf(error)}`);
}

function ensureDirectory(path: string): void {
  const directory = dirname(path);
  try {
    mkdirSync(directory, { recursive: true });
    accessSync(directory, constants.W_OK);
    if (existsSync(path)) accessSync(path, constants.W_OK);
  } catch (error) {
    throw openFailure(path, error);
  }
}

function configure(database: Database): void {
  setBusyTimeout(database);
  setPageCache(database);
  database.run("PRAGMA synchronous = FULL");
  database.run("PRAGMA foreign_keys = ON");
  enableWal(database);
}

/** The facts written along with an object are checked like an append's. */
function assertAlsoFacts(facts: readonly NewFact[]): void {
  for (const fact of facts) {
    validateNewFact(fact);
    if (fact.kind === OBJECT_PUT_FACT || fact.kind === OBJECT_REMOVE_FACT) {
      throw new InvalidPayloadError(`fact kind "${fact.kind}" is reserved; use put() or remove() to write it`);
    }
  }
}

class SqliteStore implements Store {
  private readonly database: Database;
  private readonly path: string;
  /** The store's folder is the home: what lies under it is stored relative to it. */
  private readonly paths: HomePaths;
  private readonly clock: () => number;
  private readonly subscriptionWatch: SubscriptionWatch;
  private readonly schema: SchemaVersionGuard;
  private readonly onQuery: ((sql: string) => void) | undefined;
  private readonly listeners = new Set<WatchEntry>();
  /** Writes through this store by object type, for `changeStamp`. */
  private readonly writes = new Map<string, number>();
  private pending: QueueItem[] = [];
  private draining = false;
  private stopWatch: (() => void) | undefined;
  private stopPoll: (() => void) | undefined;
  private dataVersion: number | undefined;
  private polledSeq: number | undefined;
  private closed = false;

  constructor(database: Database, path: string, options: StoreOptions) {
    this.database = database;
    this.path = path;
    this.paths = homePaths(dirname(path));
    this.clock = options.clock ?? Date.now;
    this.onQuery = options.onQuery;
    this.subscriptionWatch = resolveSubscriptionWatch(options);
    this.schema = new SchemaVersionGuard(
      database,
      SCHEMA_VERSION,
      (version) =>
        new SchemaVersionError(
          `store ${path} uses schema_version ${version}, but this build supports ` +
            `${SCHEMA_VERSION}; upgrade operad to open it`,
        ),
    );
  }

  append(facts: readonly NewFact[], options: AppendOptions = {}): AppendResult {
    if (!Array.isArray(facts) || facts.length === 0) {
      throw new InvalidPayloadError("an append needs at least one fact");
    }
    for (const fact of facts) {
      validateNewFact(fact);
      if (fact.kind === OBJECT_PUT_FACT) {
        throw new InvalidPayloadError(
          `fact kind "${OBJECT_PUT_FACT}" is reserved; use put() to write it`,
        );
      }
      if (fact.kind === OBJECT_REMOVE_FACT) {
        throw new InvalidPayloadError(
          `fact kind "${OBJECT_REMOVE_FACT}" is reserved; use remove() to write it`,
        );
      }
    }
    if (options.expectedSeq !== undefined) assertPosition(options.expectedSeq, "expectedSeq");
    if (options.idempotencyKey !== undefined) {
      assertName(options.idempotencyKey, "idempotencyKey");
    }
    this.assertOpen();

    const result = this.write(() => {
      if (options.idempotencyKey !== undefined) {
        const existing = this.database
          .query<AppendRow, [string]>(
            "SELECT first_seq, last_seq FROM appends WHERE idempotency_key = ?",
          )
          .get(options.idempotencyKey);
        if (existing !== null) {
          const rows = this.database
            .query<FactRow, [number, number]>(
              "SELECT seq, kind, object_type, object_id, payload, cause, time FROM facts " +
                "WHERE seq >= ? AND seq <= ? ORDER BY seq",
            )
            .all(existing.first_seq, existing.last_seq);
          return {
            facts: rows.map((row) => factOfRow(row, this.paths)),
            lastSeq: existing.last_seq,
            duplicate: true,
          };
        }
      }

      const actual = this.maxSeq();
      if (options.expectedSeq !== undefined && options.expectedSeq !== actual) {
        throw new SeqConflictError(options.expectedSeq, actual);
      }

      const stored = this.insertFactsLocked(facts, this.clock());
      const last = stored[stored.length - 1];
      if (options.idempotencyKey !== undefined && stored[0] !== undefined && last !== undefined) {
        this.database.run(
          "INSERT INTO appends (idempotency_key, first_seq, last_seq) VALUES (?, ?, ?)",
          [options.idempotencyKey, stored[0].seq, last.seq],
        );
      }
      return { facts: stored, lastSeq: last?.seq ?? actual, duplicate: false };
    });
    this.notify(result.duplicate ? [] : result.facts);
    return result;
  }

  read(options: ReadOptions = {}): AsyncIterable<Fact> {
    this.assertReadOptions(options);
    return this.readRows(options);
  }

  readSync(options: ReadOptions = {}): readonly Fact[] {
    this.assertReadOptions(options);
    this.assertOpen();
    return this.selectFacts(options).map((row) => factOfRow(row, this.paths));
  }

  watch(listener: (fact: Fact) => void, options: WatchOptions = {}): () => void {
    if (typeof listener !== "function") {
      throw new InvalidPayloadError("watch listener must be a function");
    }
    this.assertReadOptions(options);
    if (options.onError !== undefined && typeof options.onError !== "function") {
      throw new InvalidPayloadError("watch error callback must be a function");
    }
    for (const object of options.objects ?? []) {
      assertName(object.type, "watched object type");
      if (object.id !== undefined) assertName(object.id, "watched object id");
    }
    this.assertOpen();
    this.ensureFollow();
    const latest = this.maxSeq();
    const start = options.after ?? latest;
    const entry: WatchEntry = {
      listener,
      onError: options.onError,
      object: options.object,
      kinds: options.kinds === undefined ? undefined : new Set(options.kinds),
      objects: options.objects,
      objectData: options.objectData !== false,
      cursor: start,
    };
    // Register before replaying, so a fact appended from inside the replay is
    // queued behind the replayed facts instead of being missed.
    this.listeners.add(entry);
    if (start < latest) this.replay(entry, start, latest, options);
    return () => {
      this.listeners.delete(entry);
      if (this.listeners.size === 0) this.stopNotifications();
    };
  }

  lastSeq(): number {
    this.assertOpen();
    return this.maxSeq();
  }

  put(type: string, id: string, data: JsonObject, cause: FactCause): StoredObject {
    assertName(type, "object type");
    assertName(id, "object id");
    assertCause(cause);
    assertJsonObject(data, "object data");
    this.assertOpen();

    const result = this.write(() => {
      const previous = this.objectRow(type, id);
      const time = this.clock();
      const version = (previous?.version ?? this.objectPutCount(type, id)) + 1;
      const object: StoredObject = {
        type,
        id,
        data,
        version,
        cause,
        time,
      };
      this.database.run(
        "INSERT INTO objects (type, id, data, version, cause, time) VALUES (?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT (type, id) DO UPDATE SET " +
          "data = excluded.data, version = excluded.version, cause = excluded.cause, time = excluded.time",
        [type, id, this.text(data), version, JSON.stringify(cause), time],
      );
      const stored = this.insertFactsLocked(
        [
          {
            kind: OBJECT_PUT_FACT,
            payload: { data },
            cause,
            object: { type, id },
          },
        ],
        time,
      );
      return { object, facts: stored };
    });
    this.wrote(type);
    this.notify(result.facts);
    return result.object;
  }

  insert(
    type: string,
    id: string,
    data: JsonObject,
    cause: FactCause,
    also: readonly NewFact[] = [],
  ): StoredObject {
    assertName(type, "object type");
    assertName(id, "object id");
    assertCause(cause);
    assertJsonObject(data, "object data");
    assertAlsoFacts(also);
    this.assertOpen();

    const result = this.write(() => {
      const previous = this.objectRow(type, id);
      if (previous !== null) throw new AlreadyExistsError(type, id);
      const time = this.clock();
      const version = this.objectPutCount(type, id) + 1;
      const object: StoredObject = {
        type,
        id,
        data,
        version,
        cause,
        time,
      };
      this.database.run(
        "INSERT INTO objects (type, id, data, version, cause, time) VALUES (?, ?, ?, ?, ?, ?)",
        [type, id, this.text(data), version, JSON.stringify(cause), time],
      );
      const stored = this.insertFactsLocked(
        [
          {
            kind: OBJECT_PUT_FACT,
            payload: { data },
            cause,
            object: { type, id },
          },
          ...also,
        ],
        time,
      );
      return { object, facts: stored };
    });
    this.wrote(type);
    this.notify(result.facts);
    return result.object;
  }

  update(
    type: string,
    id: string,
    change: (data: JsonObject) => JsonObject | undefined,
    cause: FactCause,
    also: readonly NewFact[] = [],
  ): boolean {
    assertName(type, "object type");
    assertName(id, "object id");
    assertCause(cause);
    assertAlsoFacts(also);
    this.assertOpen();

    const result = this.write(() => {
      const previous = this.objectRow(type, id);
      if (previous === null) return { changed: false, facts: [] as Fact[] };
      const current = parseObjectData(previous.data, this.paths);
      const next = change(current);
      if (next === undefined) return { changed: false, facts: [] as Fact[] };
      assertJsonObject(next, "object data");
      const serialized = JSON.stringify(next);
      if (serialized === JSON.stringify(current)) {
        return { changed: false, facts: [] as Fact[] };
      }
      const time = this.clock();
      const version = previous.version + 1;
      this.database.run(
        "UPDATE objects SET data = ?, version = ?, cause = ?, time = ? WHERE type = ? AND id = ?",
        [this.text(next), version, JSON.stringify(cause), time, type, id],
      );
      const stored = this.insertFactsLocked(
        [
          {
            kind: OBJECT_PUT_FACT,
            payload: { data: next },
            cause,
            object: { type, id },
          },
          ...also,
        ],
        time,
      );
      return { changed: true, facts: stored };
    });
    if (result.changed) this.wrote(type);
    this.notify(result.facts);
    return result.changed;
  }

  get(type: string, id: string): StoredObject | undefined {
    assertName(type, "object type");
    assertName(id, "object id");
    this.assertOpen();
    const row = this.objectRow(type, id);
    return row === null ? undefined : objectOfRow(row, this.paths);
  }

  remove(type: string, id: string, cause: FactCause): void {
    assertName(type, "object type");
    assertName(id, "object id");
    assertCause(cause);
    this.assertOpen();
    const result = this.write(() => {
      const previous = this.objectRow(type, id);
      if (previous === null) return { facts: [] as Fact[] };
      const time = this.clock();
      this.database.run("DELETE FROM objects WHERE type = ? AND id = ?", [type, id]);
      const stored = this.insertFactsLocked(
        [
          {
            kind: OBJECT_REMOVE_FACT,
            payload: {},
            cause,
            object: { type, id },
          },
        ],
        time,
      );
      return { facts: stored };
    });
    this.wrote(type);
    this.notify(result.facts);
  }

  purge(objects: readonly ObjectRef[], cause: FactCause): void {
    for (const object of objects) assertObjectRef(object);
    assertCause(cause);
    this.assertOpen();
    const result = this.write(() => {
      const facts: Fact[] = [];
      const time = this.clock();
      for (const { type, id } of objects) {
        const known = this.database
          .query("SELECT 1 FROM facts WHERE object_type = ? AND object_id = ? LIMIT 1")
          .get(type, id);
        if (known === null && this.objectRow(type, id) === null) continue;
        this.database.run("DELETE FROM objects WHERE type = ? AND id = ?", [type, id]);
        // The removal fact goes in first, so the highest sequence number is never used twice.
        const stored = this.insertFactsLocked([{ kind: OBJECT_REMOVE_FACT, payload: {}, cause, object: { type, id } }], time);
        this.database.run("DELETE FROM facts WHERE object_type = ? AND object_id = ? AND seq < ?", [
          type,
          id,
          stored[0]?.seq ?? 0,
        ]);
        facts.push(...stored);
      }
      return { facts };
    });
    for (const { type } of objects) this.wrote(type);
    this.notify(result.facts);
  }

  putMany(writes: readonly ObjectWrite[], cause: FactCause): readonly (StoredObject | undefined)[] {
    if (!Array.isArray(writes)) throw new InvalidPayloadError("putMany needs a list of writes");
    for (const write of writes) {
      assertName(write.type, "object type");
      assertName(write.id, "object id");
      if ("data" in write) assertJsonObject(write.data, "object data");
      else if (write.remove !== true) throw new InvalidPayloadError("a write has data or removes");
    }
    assertCause(cause);
    this.assertOpen();
    if (writes.length === 0) return [];

    const result = this.write(() => {
      const time = this.clock();
      const objects: (StoredObject | undefined)[] = [];
      const facts: Fact[] = [];
      for (const write of writes) {
        const { type, id } = write;
        const previous = this.objectRow(type, id);
        if (!("data" in write)) {
          objects.push(undefined);
          if (previous === null) continue;
          this.database.run("DELETE FROM objects WHERE type = ? AND id = ?", [type, id]);
          facts.push(
            ...this.insertFactsLocked([{ kind: OBJECT_REMOVE_FACT, payload: {}, cause, object: { type, id } }], time),
          );
          continue;
        }
        const version = (previous?.version ?? this.objectPutCount(type, id)) + 1;
        this.database.run(
          "INSERT INTO objects (type, id, data, version, cause, time) VALUES (?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT (type, id) DO UPDATE SET " +
            "data = excluded.data, version = excluded.version, cause = excluded.cause, time = excluded.time",
          [type, id, this.text(write.data), version, JSON.stringify(cause), time],
        );
        objects.push({ type, id, data: write.data, version, cause, time });
        facts.push(
          ...this.insertFactsLocked(
            [{ kind: OBJECT_PUT_FACT, payload: { data: write.data }, cause, object: { type, id } }],
            time,
          ),
        );
      }
      return { objects, facts };
    });
    for (const write of writes) this.wrote(write.type);
    this.notify(result.facts);
    return result.objects;
  }

  versions(type: string): ReadonlyMap<string, number> {
    assertName(type, "object type");
    this.assertOpen();
    const sql = "SELECT id, version FROM objects WHERE type = ?";
    this.onQuery?.(sql);
    const rows = this.database.query<{ readonly id: string; readonly version: number }, [string]>(sql).all(type);
    return new Map(rows.map((row) => [row.id, row.version]));
  }

  latestSeqs(type: string, after: number): ReadonlyMap<string, number> {
    assertName(type, "object type");
    assertPosition(after, "after");
    this.assertOpen();
    // Answered from the index on type, id and sequence alone.
    const sql =
      "SELECT object_id AS id, MAX(seq) AS seq FROM facts INDEXED BY facts_by_object " +
      "WHERE object_type = ? AND seq > ? GROUP BY object_id";
    this.onQuery?.(sql);
    const rows = this.database
      .query<{ readonly id: string; readonly seq: number }, [string, number]>(sql)
      .all(type, after);
    return new Map(rows.map((row) => [row.id, row.seq]));
  }

  changedIds(type: string, after: number): readonly string[] {
    assertName(type, "object type");
    assertPosition(after, "after");
    this.assertOpen();
    // Read by sequence: the index by object would be read for every fact of the type there ever was.
    const sql = "SELECT DISTINCT object_id AS id FROM facts NOT INDEXED WHERE seq > ? AND object_type = ?";
    this.onQuery?.(sql);
    return this.database
      .query<{ readonly id: string }, [number, string]>(sql)
      .all(after, type)
      .map((row) => row.id);
  }

  changeStamp(type: string): string {
    assertName(type, "object type");
    this.assertOpen();
    return `${this.readDataVersion()}:${this.writes.get(type) ?? 0}`;
  }

  snapshot<T>(work: () => T): T {
    this.assertOpen();
    if (this.database.inTransaction) return work();
    return this.database.transaction(work).deferred();
  }

  list(type: string, options: ListOptions = {}): ListPage {
    assertName(type, "object type");
    this.assertOpen();
    const label = `list "${type}"`;
    assertWhere(options.where, label);
    const where = options.where ?? {};
    const ranges = Object.fromEntries(
      Object.entries(options.range ?? {}).map(([field, range]) => [field, checkedRange(field, range, label)]),
    );
    // A cursor belongs to its `where`, `range` and `prefix`; another of any reads another range.
    const filter = Object.keys(ranges).length === 0 ? whereFingerprint(where) : canonical({ where, range: ranges });
    const fingerprint = options.prefix === undefined ? filter : JSON.stringify([filter, options.prefix]);
    const after = listCursor(type, options, fingerprint);
    const limit = pageLimit(options.limit);

    const clauses = ["type = ?"];
    const params: (string | number)[] = [type];
    if (after !== undefined) {
      clauses.push("id > ?");
      params.push(after);
    }
    const prefix = options.prefix;
    if (prefix !== undefined) {
      if (typeof prefix !== "string") throw new InvalidPayloadError(`${label}: prefix must be a string`);
      clauses.push("id >= ?", "id < ?");
      params.push(prefix, prefixEnd(prefix));
    }
    // Every filter on a plain field name is tested in SQL, so the page stops at
    // its limit there; a field name sqlite's path cannot quote is tested below,
    // and so is a path field, whose row holds it in its stored form.
    let allInSql = true;
    for (const [field, value] of Object.entries(where)) {
      if (!PLAIN_FIELD.test(field) || isPathField(field)) {
        allInSql = false;
        continue;
      }
      const clause = whereClause(field, value);
      clauses.push(clause.sql);
      params.push(...clause.params);
    }
    for (const [field, range] of Object.entries(ranges)) {
      const path = `$.${field}`;
      clauses.push(`json_type(data, '${path}') IN ('integer', 'real')`);
      if (range.from !== undefined) {
        clauses.push(`json_extract(data, '${path}') >= ?`);
        params.push(range.from);
      }
      if (range.to !== undefined) {
        clauses.push(`json_extract(data, '${path}') <= ?`);
        params.push(range.to);
      }
    }
    let sql = `SELECT type, id, data, version, cause, time FROM objects WHERE ${clauses.join(" AND ")} ORDER BY id`;
    if (allInSql) {
      sql += " LIMIT ?";
      params.push(limit + 1);
    }
    this.onQuery?.(sql);
    // A page cut by LIMIT is read whole; otherwise its own statement steps
    // only as far as the page needs and is finalized after.
    const statement = allInSql
      ? this.database.query<ObjectRow, (string | number)[]>(sql)
      : this.database.prepare<ObjectRow, (string | number)[]>(sql);
    const objects: StoredObject[] = [];
    let more = false;
    try {
      for (const row of allInSql ? statement.all(...params) : statement.iterate(...params)) {
        const object = objectOfRow(row, this.paths);
        if (!matchesWhere(object.data, where)) continue;
        if (objects.length === limit) {
          more = true;
          break;
        }
        objects.push(object);
      }
    } finally {
      if (!allInSql) statement.finalize();
    }
    const last = objects[objects.length - 1];
    return {
      objects,
      ...(more && last !== undefined
        ? {
            next: encodeCursor({
              kind: "list",
              type,
              after: last.id,
              where: fingerprint,
            }),
          }
        : {}),
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopNotifications();
    this.listeners.clear();
    this.pending = [];
    this.database.close();
  }

  archivable({ after, before, rows, bytes, keep }: ArchivableOptions): ArchivableBatch {
    assertPosition(after, "after");
    this.assertOpen();
    const sql =
      "SELECT seq, time, payload <> 'null' AS held, EXISTS (SELECT 1 FROM facts AS later INDEXED BY facts_by_object WHERE " +
      "later.object_type = facts.object_type AND later.object_id = facts.object_id AND later.seq > facts.seq " +
      "AND later.kind = facts.kind) AS replaced FROM facts INDEXED BY facts_by_kind " +
      "WHERE kind = ? AND seq > ? ORDER BY seq LIMIT ?";
    this.onQuery?.(sql);
    const looked = this.database
      .query<{ readonly seq: number; readonly time: number; readonly held: number; readonly replaced: number }, [string, number, number]>(sql)
      .all(OBJECT_PUT_FACT, after, rows);
    const read = this.database.query<FactRow, [number]>(
      "SELECT seq, kind, object_type, object_id, payload, cause, time FROM facts WHERE seq = ?",
    );
    const facts: ArchivableFact[] = [];
    let taken = 0;
    for (const { seq, time, held, replaced } of looked) {
      if (time >= before || held === 0 || replaced === 0) continue;
      const row = read.get(seq);
      if (row === null || row.object_type === null || row.object_id === null) continue;
      const fact: ArchivableFact = {
        seq,
        kind: row.kind,
        object: { type: row.object_type, id: row.object_id },
        payload: row.payload,
        cause: row.cause,
        time,
      };
      if (keep?.(fact) === true) continue;
      facts.push(fact);
      taken += Buffer.byteLength(row.payload, "utf8");
      if (taken >= bytes) return { facts, next: seq };
    }
    const last = looked[looked.length - 1];
    return { facts, ...(looked.length < rows || last === undefined ? {} : { next: last.seq }) };
  }

  emptyFacts(seqs: readonly number[], beforeCommit?: () => void): void {
    this.assertOpen();
    // No object changes and no fact is added, so no watch and no change stamp hears of it.
    // The commit is not flushed by itself: the contents are safe in their file, and a
    // power cut that loses it leaves them in both. A flush would hold the event loop.
    this.database.run("PRAGMA synchronous = NORMAL");
    try {
      this.write(() => {
        const empty = this.database.prepare("UPDATE facts SET payload = 'null' WHERE seq = ? AND kind = ?");
        try {
          for (const seq of seqs) empty.run(seq, OBJECT_PUT_FACT);
        } finally {
          empty.finalize();
        }
        beforeCommit?.();
      });
    } finally {
      this.database.run("PRAGMA synchronous = FULL");
    }
  }

  private async *readRows(options: ReadOptions): AsyncGenerator<Fact> {
    this.assertOpen();
    const rows = this.selectFacts(options);
    for (const row of rows) yield factOfRow(row, this.paths);
  }

  /** Hands a new watch the facts after `start` up to `latest`, a page at a time. */
  private replay(entry: WatchEntry, start: number, latest: number, options: WatchOptions): void {
    // A watch that begins inside a delivery gets its replay in order with what waits there.
    const nested = this.draining;
    this.draining = true;
    try {
      for (let after = start; !this.closed && this.listeners.has(entry); ) {
        const rows = this.selectReplay(after, latest, options);
        const last = rows[rows.length - 1];
        if (last === undefined) break;
        after = last.seq;
        const facts = rows.map((row) => factOfRow(row, this.paths));
        if (nested) this.enqueue(facts.map((fact) => ({ fact, target: entry })));
        else for (const fact of facts) this.deliver({ fact, target: entry });
        if (rows.length < REPLAY_PAGE) break;
      }
    } finally {
      this.draining = nested;
    }
    // What was written during the replay waited for its end.
    if (!nested) this.drain();
  }

  private selectReplay(after: number, latest: number, options: WatchOptions): FactRow[] {
    const { object, objects, kinds } = options;
    const where = ["seq > ?", "seq <= ?"];
    const params: (string | number)[] = [after, latest];
    if (object !== undefined) {
      where.push("object_type = ?", "object_id = ?");
      params.push(object.type, object.id);
    }
    if (objects !== undefined) {
      if (objects.length === 0) return [];
      // The plus keeps sqlite on the log's own order: one walk over the gap for all pages together.
      const clauses = objects.map(({ type, id }) => {
        params.push(type, ...(id === undefined ? [] : [id]));
        return id === undefined ? "+object_type = ?" : "(+object_type = ? AND +object_id = ?)";
      });
      where.push(`(${clauses.join(" OR ")})`);
    }
    if (kinds !== undefined) {
      if (kinds.length === 0) return [];
      where.push(`kind IN (${kinds.map(() => "?").join(", ")})`);
      params.push(...kinds);
    }
    const payload =
      options.objectData === false
        ? `CASE WHEN kind = '${OBJECT_PUT_FACT}' THEN 'null' ELSE payload END AS payload`
        : "payload";
    const sql =
      `SELECT seq, kind, object_type, object_id, ${payload}, cause, time FROM facts ` +
      `WHERE ${where.join(" AND ")} ORDER BY seq LIMIT ${REPLAY_PAGE}`;
    this.onQuery?.(sql);
    return this.database.query<FactRow, (string | number)[]>(sql).all(...params);
  }

  private assertReadOptions(options: ReadOptions): void {
    if (!options || typeof options !== "object") {
      throw new InvalidPayloadError("read options must be an object");
    }
    if (options.after !== undefined) assertPosition(options.after, "after");
    if (options.object !== undefined) assertObjectRef(options.object, "read object");
    if (options.kinds !== undefined) {
      if (!Array.isArray(options.kinds)) {
        throw new InvalidPayloadError("read kinds must be an array of fact kinds");
      }
      for (const kind of options.kinds) assertName(kind, "read kind");
    }
    if (options.newest !== undefined) assertPosition(options.newest, "newest");
    if (options.before !== undefined) assertPosition(options.before, "before");
  }

  private selectFacts({ after = 0, object, kinds, newest, before }: ReadOptions): FactRow[] {
    const where = ["seq > ?"];
    const params: (string | number)[] = [after];
    if (object !== undefined) {
      where.push("object_type = ?", "object_id = ?");
      params.push(object.type, object.id);
    }
    if (kinds !== undefined) {
      if (kinds.length === 0) return [];
      where.push(`kind IN (${kinds.map(() => "?").join(", ")})`);
      params.push(...kinds);
    }
    if (before !== undefined) {
      where.push("seq < ?");
      params.push(before);
    }
    if (newest !== undefined) params.push(newest);
    // Left to choose, SQLite reads one kind of one object by the kind: every object's facts of that kind, up to this one's.
    const table = object === undefined ? "facts" : "facts INDEXED BY facts_by_object";
    const sql =
      `SELECT seq, kind, object_type, object_id, payload, cause, time FROM ${table} WHERE ` +
      where.join(" AND ") +
      (newest === undefined ? " ORDER BY seq" : " ORDER BY seq DESC LIMIT ?");
    this.onQuery?.(sql);
    return this.database.query<FactRow, (string | number)[]>(sql).all(...params);
  }

  private selectFactsBetween(after: number, maxSeq: number): FactRow[] {
    const sql =
      "SELECT seq, kind, object_type, object_id, payload, cause, time FROM facts " +
      "WHERE seq > ? AND seq <= ? ORDER BY seq";
    this.onQuery?.(sql);
    return this.database
      .query<FactRow, [number, number]>(sql)
      .all(after, maxSeq);
  }

  private objectPutCount(type: string, id: string): number {
    const row = this.database
      .query<{ readonly count: number }, [string, string, string]>(
        "SELECT COUNT(*) AS count FROM facts " +
          "WHERE kind = ? AND object_type = ? AND object_id = ?",
      )
      .get(OBJECT_PUT_FACT, type, id);
    return row?.count ?? 0;
  }

  private text(value: JsonValue): string {
    return JSON.stringify(this.paths.storedFields(value));
  }

  private insertFactsLocked(facts: readonly NewFact[], time: number): Fact[] {
    let seq = this.maxSeq();
    const stored: Fact[] = [];
    const insert = this.database.prepare(
      "INSERT INTO facts (seq, kind, object_type, object_id, payload, cause, time) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    try {
      for (const fact of facts) {
        seq += 1;
        const object = fact.object;
        insert.run(
          seq,
          fact.kind,
          object?.type ?? null,
          object?.id ?? null,
          this.text(fact.payload),
          JSON.stringify(fact.cause),
          time,
        );
        const base = {
          seq,
          kind: fact.kind,
          payload: fact.payload,
          cause: fact.cause,
          time,
        };
        stored.push(object === undefined ? base : { ...base, object });
      }
    } finally {
      insert.finalize();
    }
    return stored;
  }

  private maxSeq(): number {
    const row = this.database
      .query<{ readonly seq: number }, []>("SELECT COALESCE(MAX(seq), 0) AS seq FROM facts")
      .get();
    return row?.seq ?? 0;
  }

  private objectRow(type: string, id: string): ObjectRow | null {
    const sql = "SELECT type, id, data, version, cause, time FROM objects WHERE type = ? AND id = ?";
    this.onQuery?.(sql);
    return this.database.query<ObjectRow, [string, string]>(sql).get(type, id);
  }

  private wrote(type: string): void {
    this.writes.set(type, (this.writes.get(type) ?? 0) + 1);
  }

  private assertOpen(): void {
    if (this.closed) throw new StoreClosedError();
    this.schema.check();
  }

  private write<T>(work: () => T): T {
    return writeImmediate(this.database, () => {
      this.schema.reload();
      return work();
    });
  }

  private ensureFollow(): void {
    if (this.stopWatch !== undefined || this.closed) return;
    this.dataVersion = this.readDataVersion();
    this.polledSeq = this.maxSeq();
    this.stopWatch = this.subscriptionWatch.watch(dirname(this.path), () => {
      this.poll();
    });
    this.stopPoll = this.subscriptionWatch.repeat(this.subscriptionWatch.pollMs, () => {
      this.poll();
    });
  }

  private stopNotifications(): void {
    this.stopWatch?.();
    this.stopWatch = undefined;
    this.stopPoll?.();
    this.stopPoll = undefined;
    this.dataVersion = undefined;
    this.polledSeq = undefined;
    this.pending = [];
  }

  private readDataVersion(): number {
    const row = this.database
      .query<{ readonly data_version: number }, []>("PRAGMA data_version")
      .get();
    return row?.data_version ?? 0;
  }

  private poll(): void {
    if (this.closed || this.listeners.size === 0) return;
    try {
      const version = this.readDataVersion();
      if (version === this.dataVersion) return;
      const after = this.polledSeq ?? 0;
      this.schema.check();
      const sql =
        "SELECT seq, kind, object_type, object_id, payload, cause, time FROM facts " +
        "WHERE seq > ? ORDER BY seq";
      this.onQuery?.(sql);
      const rows = this.database.query<FactRow, [number]>(sql).all(after);
      const facts = rows.map((row) => factOfRow(row, this.paths));
      this.dataVersion = version;
      if (facts.length === 0) return;
      const last = facts[facts.length - 1];
      if (last !== undefined) this.polledSeq = Math.max(after, last.seq);
      this.enqueue(facts.map((fact) => ({ fact, target: undefined })));
    } catch (error) {
      if (isBusy(error)) return;
      this.failWatch(error);
    }
  }

  private failWatch(error: unknown): void {
    const entries = [...this.listeners];
    this.stopNotifications();
    this.listeners.clear();
    for (const entry of entries) {
      if (entry.onError === undefined) continue;
      try {
        entry.onError(error);
      } catch {
        // An error callback must not throw out of a timer or watch callback.
      }
    }
  }

  /**
   * Queue the facts a local write committed, including any earlier facts
   * another connection committed before the poll noticed them. Reading the
   * range makes the local write and the external write arrive in order and
   * keeps polledSeq from moving past an undelivered fact.
   */
  private notify(facts: readonly Fact[]): void {
    if (facts.length === 0 || this.polledSeq === undefined) return;
    const last = facts[facts.length - 1];
    if (last === undefined) return;
    const after = this.polledSeq;
    if (last.seq <= after) return;
    const rows = this.selectFactsBetween(after, last.seq);
    const live = rows.map((row) => factOfRow(row, this.paths));
    this.polledSeq = Math.max(after, last.seq);
    this.enqueue(live.map((fact) => ({ fact, target: undefined })));
  }

  private enqueue(items: readonly QueueItem[]): void {
    if (items.length === 0 || this.closed) return;
    const lastPending = this.pending[this.pending.length - 1];
    const firstItem = items[0];
    if (
      lastPending === undefined ||
      firstItem === undefined ||
      firstItem.fact.seq > lastPending.fact.seq
    ) {
      this.pending.push(...items);
    } else {
      this.pending.push(...items);
      this.pending.sort((left, right) => left.fact.seq - right.fact.seq);
    }
    this.drain();
  }

  private drain(): void {
    if (this.draining || this.closed) return;
    this.draining = true;
    try {
      while (!this.closed) {
        const item = this.pending.shift();
        if (item === undefined) break;
        this.deliver(item);
      }
    } finally {
      this.draining = false;
    }
  }

  private deliver(item: QueueItem): void {
    const { fact, target } = item;
    if (this.closed) return;
    if (target !== undefined) {
      if (this.listeners.has(target)) this.deliverTo(target, fact);
      return;
    }
    for (const entry of [...this.listeners]) {
      if (this.closed) return;
      if (!this.listeners.has(entry)) continue;
      this.deliverTo(entry, fact);
    }
  }

  private deliverTo(entry: WatchEntry, fact: Fact): void {
    if (fact.seq <= entry.cursor) return;
    if (entry.kinds !== undefined && !entry.kinds.has(fact.kind)) return;
    entry.cursor = Math.max(entry.cursor, fact.seq);
    if (!sameObject(fact, entry.object)) return;
    if (
      entry.objects !== undefined &&
      !entry.objects.some(({ type, id }) => fact.object?.type === type && (id === undefined || fact.object.id === id))
    ) {
      return;
    }
    const bare = !entry.objectData && fact.kind === OBJECT_PUT_FACT;
    try {
      entry.listener(bare ? { ...fact, payload: null } : fact);
    } catch {
      // A listener failure must not fail the committed write, skip other
      // listeners or escape a timer or filesystem callback.
    }
  }
}

/**
 * Open the store at `options.path`, which is the database file itself. Parent
 * directories are created. A directory the process cannot write is reported at
 * open with the path in the message.
 */
export function openStore(options: StoreOptions): Store {
  if (typeof options !== "object" || options === null) {
    throw new InvalidPayloadError("openStore needs an options object");
  }
  const path = options.path;
  if (typeof path !== "string" || path.length === 0) {
    throw new InvalidPayloadError("the store path must be a non-empty string");
  }
  ensureDirectory(path);

  let database: Database;
  try {
    database = new Database(path, { create: true, readwrite: true });
  } catch (error) {
    throw openFailure(path, error);
  }

  try {
    configure(database);
    ensureSchema(database, path);
  } catch (error) {
    database.close();
    if (error instanceof StoreError) throw error;
    throw openFailure(path, error);
  }

  return new SqliteStore(database, path, options);
}

// Opens an existing store for reading only: it creates nothing, does not turn
// on WAL and does not migrate. A store of any schema other than this build's
// is refused with a SchemaVersionError, so a reader never decodes what it was
// not built for. Writing through the returned store fails.
export function openStoreReadOnly(options: StoreOptions): Store {
  const path = options.path;
  if (typeof path !== "string" || path.length === 0) {
    throw new InvalidPayloadError("the store path must be a non-empty string");
  }
  let database: Database;
  try {
    database = new Database(path, { readonly: true });
  } catch (error) {
    throw openFailure(path, error);
  }
  try {
    // No busy timeout: a locked store is reported at once, not waited for.
    // Read here, not through readSchemaVersion, which hides a busy error.
    const row = database
      .query<{ readonly version: number }, []>("SELECT version FROM schema_version WHERE id = 1")
      .get();
    if (row?.version !== SCHEMA_VERSION) {
      throw new SchemaVersionError(
        `store ${path} uses schema_version ${row?.version ?? "none"}, but this build reads ${SCHEMA_VERSION}`,
      );
    }
  } catch (error) {
    database.close();
    throw error;
  }
  return new SqliteStore(database, path, options);
}

