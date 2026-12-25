/** The public shapes of the store: an append-only fact log and object rows. */

import type { Database } from "bun:sqlite";
import type { SubscriptionWatchOptions } from "../platform/index.ts";

/** A value that JSON can represent without losing anything. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** A JSON object, the data of an object row. */
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/** The scalar values an object list filter may compare. */
export type FilterValue = string | number | boolean | null;

/**
 * What caused a fact: the sequence number of an earlier fact, or an input id.
 */
export type FactCause = number | string;

/** Names an object without carrying its state. */
export interface ObjectRef {
  readonly type: string;
  readonly id: string;
}

/** A fact before the store gives it a sequence number and a time. */
export interface NewFact {
  readonly kind: string;
  readonly payload: JsonValue;
  readonly cause: FactCause;
  readonly object?: ObjectRef | undefined;
}

/** A fact as it is stored and read. */
export interface Fact extends NewFact {
  readonly seq: number;
  readonly time: number;
}

/** An object row with the version that wrote it. */
export interface StoredObject extends ObjectRef {
  readonly data: JsonObject;
  readonly version: number;
  readonly cause: FactCause;
  readonly time: number;
}

/** Options for appending one batch of facts. */
export interface AppendOptions {
  /** The last sequence the caller saw; a different current sequence is refused. */
  readonly expectedSeq?: number | undefined;
  /**
   * Counts this append once. A later append with the same key writes nothing
   * and returns the facts stored the first time.
   */
  readonly idempotencyKey?: string | undefined;
}

/** The facts an append stored, or the facts a repeated key already stored. */
export interface AppendResult {
  readonly facts: readonly Fact[];
  readonly lastSeq: number;
  readonly duplicate: boolean;
}

/** Which facts to read: all, some kinds, those of one object, and those after a position. */
export interface ReadOptions {
  /** The last sequence already seen; only facts with a greater sequence are read. */
  readonly after?: number | undefined;
  /** Only facts belonging to this object. */
  readonly object?: ObjectRef | undefined;
  /** Only facts of these kinds. */
  readonly kinds?: readonly string[] | undefined;
  /** Only the last this many of them, given newest first, so the end of a long history is read without the rest. */
  readonly newest?: number | undefined;
  /** Only facts with a sequence below this one: the page before the one `newest` gave. */
  readonly before?: number | undefined;
}

/** Options for watching new facts for a live stream. */
export interface WatchOptions extends ReadOptions {
  /** Only facts of these objects; one without an id stands for every object of its type. */
  readonly objects?: readonly { readonly type: string; readonly id?: string | undefined }[] | undefined;
  /**
   * False when the listener reads no stored object from its fact: the payload
   * of each `object.put` is then null, and is not read from the log. An object
   * is stored whole with every change, so these payloads are most of the log.
   */
  readonly objectData?: boolean | undefined;
  /**
   * Called once when a poll meets an error that is not a busy retry, after
   * which the watch ends. Without it the watch ends silently.
   */
  readonly onError?: ((error: unknown) => void) | undefined;
}

/** A range of numbers for one field of an object list. */
export interface NumberRange {
  readonly from?: number | undefined;
  readonly to?: number | undefined;
}

/** Options for listing objects of one type with equality filters and number ranges on top-level fields. */
export interface ListOptions {
  readonly where?: Readonly<Record<string, FilterValue>> | undefined;
  /** Only objects whose field is a number from `from` to `to`, both included. */
  readonly range?: Readonly<Record<string, NumberRange>> | undefined;
  /** Only objects whose id starts with this text; its last character is below U+D800. */
  readonly prefix?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

/** One page of objects, ordered by id, and where to continue. */
export interface ListPage {
  readonly objects: readonly StoredObject[];
  readonly next?: string | undefined;
}

/** One write of a batch: store an object's new data, or delete the object. */
export type ObjectWrite =
  | { readonly type: string; readonly id: string; readonly data: JsonObject }
  | { readonly type: string; readonly id: string; readonly remove: true };

/** Options for opening the store. */
export interface StoreOptions extends SubscriptionWatchOptions {
  /** The sqlite database file itself. */
  readonly path: string;
  /** The clock every stored time comes from. Defaults to `Date.now`. */
  readonly clock?: (() => number) | undefined;
  /** Internal, for tests only: gets the SQL reads run, so a test can count them. */
  readonly onQuery?: ((sql: string) => void) | undefined;
}

/** An `object.put` fact whose content may be archived, with its columns as they are stored. */
export interface ArchivableFact {
  readonly seq: number;
  readonly kind: string;
  readonly object: ObjectRef;
  /** The stored JSON text. */
  readonly payload: string;
  /** The stored JSON text. */
  readonly cause: string;
  readonly time: number;
}

/** Which part of the log to look at for contents to archive. */
export interface ArchivableOptions {
  /** Only facts with a greater sequence. */
  readonly after: number;
  /** Only facts stored before this time. */
  readonly before: number;
  /** How many `object.put` rows are looked at, at most. */
  readonly rows: number;
  /** The content bytes after which no further fact is taken. */
  readonly bytes: number;
  /** True for a fact whose content stays. */
  readonly keep?: ((fact: ArchivableFact) => boolean) | undefined;
}

export interface ArchivableBatch {
  readonly facts: readonly ArchivableFact[];
  /** The sequence to go on after; undefined at the end of the log. */
  readonly next?: number | undefined;
}

/** The store: the append-only fact log and object rows on one sqlite file. */
export interface Store {
  /** Append one batch of facts atomically, with an optional idempotency key. */
  append(facts: readonly NewFact[], options?: AppendOptions): AppendResult;
  /** Read facts in sequence order, optionally of some kinds, one object or after a position. */
  read(options?: ReadOptions): AsyncIterable<Fact>;
  /** Read matching facts now, synchronously. */
  readSync(options?: ReadOptions): readonly Fact[];
  /** Watch facts appended after a position (or after now), optionally of some kinds or one object. */
  watch(listener: (fact: Fact) => void, options?: WatchOptions): () => void;
  /** The latest sequence number in the log, or 0 when it is empty. */
  lastSeq(): number;

  /** Store a new version of an object and append its fact in one transaction. */
  put(type: string, id: string, data: JsonObject, cause: FactCause): StoredObject;
  /**
   * Insert a new object; fails when an object with this type and id exists.
   * `also` facts are stored in the same transaction, after the object's own.
   */
  insert(type: string, id: string, data: JsonObject, cause: FactCause, also?: readonly NewFact[]): StoredObject;
  /**
   * Change one object's data in one immediate transaction. `change` gets the
   * current data and returns the new data, or undefined to leave it unchanged.
   * Returns true when the object existed and was changed. `also` facts are
   * stored in the same transaction, and only when the object was changed.
   */
  update(
    type: string,
    id: string,
    change: (data: JsonObject) => JsonObject | undefined,
    cause: FactCause,
    also?: readonly NewFact[],
  ): boolean;
  /** One object by type and id, or undefined when it is missing. */
  get(type: string, id: string): StoredObject | undefined;
  /** One page of objects of a type, ordered by id and filtered by `where`. */
  list(type: string, options?: ListOptions): ListPage;
  /** Delete the object row, record its removal fact with a cause, and keep earlier facts. */
  remove(type: string, id: string, cause: FactCause): void;
  /**
   * Delete objects with every fact about them, leaving one removal fact each,
   * in one transaction. Only for what has expired (ADR 0002 D7). An object
   * there is nothing of is passed over.
   */
  purge(objects: readonly ObjectRef[], cause: FactCause): void;
  /**
   * A part of the `object.put` facts that have a content, are older than
   * `before` and have a later `object.put` of the same object.
   */
  archivable(options: ArchivableOptions): ArchivableBatch;
  /**
   * Makes the payload of these `object.put` facts null in one transaction; the
   * rows stay. Only for contents that are archived. `beforeCommit` is for a
   * test that stops the process inside the transaction.
   */
  emptyFacts(seqs: readonly number[], beforeCommit?: () => void): void;
  /**
   * Store and delete several objects in one transaction, each with its own
   * fact, in the order given. Returns each stored object, or undefined for a
   * removal (also of an object that was not there, which writes nothing).
   */
  putMany(writes: readonly ObjectWrite[], cause: FactCause): readonly (StoredObject | undefined)[];
  /**
   * The latest sequence number after `after` of each object of a type that has
   * a fact there, by id, without reading the facts themselves.
   */
  latestSeqs(type: string, after: number): ReadonlyMap<string, number>;
  /**
   * The ids of the objects of a type that have a fact after `after`, also removed ones.
   * It reads the facts after that place only, so it is cheap for one that is near the end.
   */
  changedIds(type: string, after: number): readonly string[];
  /** The version of every object of a type, by id, without reading their data. */
  versions(type: string): ReadonlyMap<string, number>;
  /**
   * A text that changes whenever objects of this type may have changed: a write
   * of that type through this store, or any write by another connection.
   */
  changeStamp(type: string): string;
  /** Run reads that all see one state of the store. */
  snapshot<T>(work: () => T): T;

  /** Close the database and stop any watches. */
  close(): void;
}

/** The database connection is exposed for a test that checks its PRAGMAs. */
export interface StoreInternals {
  readonly database: Database;
}
