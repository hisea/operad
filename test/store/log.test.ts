import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  BUSY_TIMEOUT_MS,
  PAGE_CACHE_KIB,
  InvalidPayloadError,
  OBJECT_PUT_FACT,
  OBJECT_REMOVE_FACT,
  SCHEMA_VERSION,
  SchemaVersionError,
  SecretSerializationError,
  SeqConflictError,
  StoreClosedError,
  openStore,
  Secret,
  type Fact,
  type JsonValue,
  type Store,
  type StoreInternals,
  type StoreOptions,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function open(options: StoreOptions): Promise<Store> {
  return openStore(options);
}

async function collect(facts: AsyncIterable<Fact>): Promise<Fact[]> {
  const result: Fact[] = [];
  for await (const fact of facts) result.push(fact);
  return result;
}

async function captureError(action: () => unknown): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error("expected the action to fail");
}

function fixedClock(value: number): () => number {
  return () => value;
}

describe("the append-only fact log", () => {
  test("appends facts with cause and injected time, and reads them in order", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    let now = 1_700_000_000_000;
    const store = openStore({ path, clock: () => now });
    try {
      const first = store.append([
        { kind: "chat.opened", payload: { title: "one" }, cause: "input:1" },
        { kind: "chat.message", payload: { text: "hi" }, cause: 1 },
      ]);
      expect(first.duplicate).toBe(false);
      expect(first.lastSeq).toBe(2);
      expect(first.facts.map((fact) => fact.seq)).toEqual([1, 2]);
      expect(first.facts.map((fact) => fact.time)).toEqual([now, now]);
      expect(first.facts[0]?.cause).toBe("input:1");
      expect(first.facts[1]?.cause).toBe(1);

      now += 50;
      const second = store.append([
        {
          kind: "chat.message",
          payload: { text: "there" },
          cause: 2,
          object: { type: "chat", id: "c1" },
        },
      ]);
      expect(second.lastSeq).toBe(3);
      expect(second.facts[0]?.time).toBe(now);
      expect(store.lastSeq()).toBe(3);

      const all = await collect(store.read());
      expect(all.map((fact) => fact.kind)).toEqual([
        "chat.opened",
        "chat.message",
        "chat.message",
      ]);
      expect(all.map((fact) => fact.seq)).toEqual([1, 2, 3]);
      expect(all[2]?.object).toEqual({ type: "chat", id: "c1" });
      expect(all[2]?.payload).toEqual({ text: "there" });

      const after = await collect(store.read({ after: 1 }));
      expect(after.map((fact) => fact.seq)).toEqual([2, 3]);
      expect(await collect(store.read({ after: 3 }))).toEqual([]);

      const byObject = await collect(store.read({ object: { type: "chat", id: "c1" } }));
      expect(byObject.map((fact) => fact.seq)).toEqual([3]);
      expect(
        await collect(store.read({ object: { type: "chat", id: "other" }, after: 0 })),
      ).toEqual([]);

      const messages = await collect(store.read({ kinds: ["chat.message"] }));
      expect(messages.map((fact) => fact.seq)).toEqual([2, 3]);
      expect(messages.every((fact) => fact.kind === "chat.message")).toBe(true);
      expect(
        (await collect(store.read({ kinds: ["chat.opened", "missing"] }))).map(
          (fact) => fact.seq,
        ),
      ).toEqual([1]);
      expect(
        await collect(store.read({ object: { type: "chat", id: "c1" }, kinds: ["chat.opened"] })),
      ).toEqual([]);
      expect(await collect(store.read({ kinds: [] }))).toEqual([]);
      expect(store.readSync({ kinds: ["chat.message"] }).map((fact) => fact.seq)).toEqual([2, 3]);
      expect(store.readSync({ after: 1 }).map((fact) => fact.seq)).toEqual([2, 3]);
      expect(store.readSync({ kinds: [] })).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("rejects invalid facts, secrets and holes before writing any of the batch", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    try {
      expect(() => store.append([])).toThrow(InvalidPayloadError);
      expect(() =>
        store.append([{ kind: "", payload: {}, cause: "one" }]),
      ).toThrow(InvalidPayloadError);
      expect(() =>
        store.append([{ kind: "x", payload: {}, cause: 0 }]),
      ).toThrow(InvalidPayloadError);
      expect(() =>
        store.append([
          { kind: "valid", payload: { ok: true }, cause: "one" },
          { kind: "leak", payload: { password: new Secret("hunter2") as unknown as JsonValue }, cause: 1 },
        ]),
      ).toThrow(SecretSerializationError);

      const sneaky: Record<string, JsonValue> = { looks: "plain" };
      Object.defineProperty(sneaky, "toJSON", {
        value: () => undefined,
        enumerable: false,
      });
      expect(() =>
        store.append([
          { kind: "valid", payload: { ok: true }, cause: "one" },
          { kind: "sneaky", payload: sneaky, cause: 1 },
        ]),
      ).toThrow(InvalidPayloadError);
      expect(await collect(store.read())).toEqual([]);
      expect(store.lastSeq()).toBe(0);

      expect(() => store.read({ kinds: [""] })).toThrow(InvalidPayloadError);
      expect(() => store.readSync({ kinds: [""] })).toThrow(InvalidPayloadError);
      expect(() =>
        store.read({ kinds: "chat.message" as unknown as readonly string[] }),
      ).toThrow(InvalidPayloadError);
      expect(() => store.watch(() => undefined, { kinds: [""] })).toThrow(InvalidPayloadError);
      expect(() =>
        store.append([{ kind: "unicode", payload: { emoji: "🧪", nested: [1, true, null] }, cause: "a" }]),
      ).not.toThrow();
      const stored = await collect(store.read());
      expect(stored[0]?.payload).toEqual({ emoji: "🧪", nested: [1, true, null] });
    } finally {
      store.close();
    }
  });

  test("append refuses the reserved object fact kinds", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path, follow: false });
    try {
      expect(() =>
        store.append([{ kind: OBJECT_PUT_FACT, payload: {}, cause: "seed" }]),
      ).toThrow(/object\.put.*reserved.*put\(\)/);
      expect(() =>
        store.append([{ kind: OBJECT_REMOVE_FACT, payload: {}, cause: "seed" }]),
      ).toThrow(/object\.remove.*reserved.*remove\(\)/);
      expect(() =>
        store.append([
          { kind: "valid", payload: {}, cause: "seed" },
          { kind: OBJECT_PUT_FACT, payload: {}, cause: "seed" },
        ]),
      ).toThrow(InvalidPayloadError);
      expect(await collect(store.read())).toEqual([]);
      expect(store.lastSeq()).toBe(0);
    } finally {
      store.close();
    }
  });

  test("an idempotency key counts a repeated append once, across reopen", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    let store = openStore({ path, clock: fixedClock(100) });
    try {
      const first = store.append(
        [
          { kind: "input.received", payload: { n: 1 }, cause: "source" },
          { kind: "input.handled", payload: { n: 1 }, cause: 1 },
        ],
        { idempotencyKey: "input-1" },
      );
      expect(first.duplicate).toBe(false);
      expect(first.facts.map((fact) => fact.seq)).toEqual([1, 2]);
      expect(first.lastSeq).toBe(2);

      const repeat = store.append(
        [{ kind: "input.received", payload: { n: 2 }, cause: "source" }],
        { idempotencyKey: "input-1", expectedSeq: 0 },
      );
      expect(repeat.duplicate).toBe(true);
      expect(repeat.facts).toEqual(first.facts);
      expect(repeat.lastSeq).toBe(2);
      expect(store.lastSeq()).toBe(2);

      store.close();
      store = openStore({ path, clock: fixedClock(200) });
      const afterReopen = store.append(
        [{ kind: "input.received", payload: { n: 3 }, cause: "source" }],
        { idempotencyKey: "input-1" },
      );
      expect(afterReopen.duplicate).toBe(true);
      expect(afterReopen.facts).toEqual(first.facts);
      expect(store.lastSeq()).toBe(2);

      const next = store.append(
        [{ kind: "input.received", payload: { n: 4 }, cause: "source" }],
        { idempotencyKey: "input-2", expectedSeq: 2 },
      );
      expect(next.duplicate).toBe(false);
      expect(next.facts[0]?.seq).toBe(3);
      expect(store.lastSeq()).toBe(3);
    } finally {
      store.close();
    }
  });

  test("two open connections count one idempotency key once", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const first = openStore({ path });
    const second = openStore({ path });
    try {
      const stored = first.append([{ kind: "tick", payload: { at: 1 }, cause: "cron" }], {
        idempotencyKey: "tick:1",
      });
      const duplicate = second.append([{ kind: "tick", payload: { at: 2 }, cause: "cron" }], {
        idempotencyKey: "tick:1",
      });
      expect(duplicate.duplicate).toBe(true);
      expect(duplicate.facts).toEqual(stored.facts);
      expect(await collect(second.read())).toHaveLength(1);
    } finally {
      first.close();
      second.close();
    }
  });

  test("a stale expectedSeq is refused and writes nothing", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    try {
      store.append([{ kind: "seed", payload: {}, cause: 1 }]);
      const error = await captureError(() =>
        store.append([{ kind: "race", payload: {}, cause: 1 }], { expectedSeq: 0 }),
      );
      expect(error).toBeInstanceOf(SeqConflictError);
      expect((error as SeqConflictError).actualSeq).toBe(1);
      expect((error as SeqConflictError).expectedSeq).toBe(0);
      expect(store.lastSeq()).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a closed store refuses reads and writes", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    store.close();
    store.close();
    expect(() => store.append([{ kind: "x", payload: {}, cause: 1 }])).toThrow(StoreClosedError);
    expect(() => store.lastSeq()).toThrow(StoreClosedError);
    expect(() => store.get("note", "a")).toThrow(StoreClosedError);
    expect(() =>
      store.list("note"),
    ).toThrow(StoreClosedError);
    expect(await captureError(() => collect(store.read()))).toBeInstanceOf(StoreClosedError);
    expect(() => store.readSync()).toThrow(StoreClosedError);
  });
});

describe("objects on the same sqlite file", () => {
  test("put and get keep version, cause, injected time and an object fact", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    let now = 1_000;
    const store = openStore({ path, clock: () => now });
    try {
      const first = store.put("note", "a", { title: "One", tag: "work" }, "seed");
      expect(first).toEqual({
        type: "note",
        id: "a",
        data: { title: "One", tag: "work" },
        version: 1,
        cause: "seed",
        time: 1_000,
      });
      expect(store.get("note", "a")).toEqual(first);
      expect(store.get("note", "missing")).toBeUndefined();

      const facts = await collect(
        store.read({ object: { type: "note", id: "a" } }),
      );
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({
        kind: OBJECT_PUT_FACT,
        cause: "seed",
        time: 1_000,
        object: { type: "note", id: "a" },
        payload: { data: { title: "One", tag: "work" } },
      });

      now = 2_000;
      const second = store.put("note", "a", { title: "Two", tag: "home" }, 1);
      expect(second.version).toBe(2);
      expect(second.cause).toBe(1);
      expect(second.time).toBe(2_000);
      expect(store.get("note", "a")?.data).toEqual({ title: "Two", tag: "home" });
      expect(await collect(store.read({ object: { type: "note", id: "a" } }))).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  test("list filters by top-level fields, orders by id and pages with cursors", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    try {
      store.put("note", "c", { tag: "work", plan: "P2", count: 2 }, "seed");
      store.put("note", "a", { tag: "work", plan: "P1", count: 1 }, "seed");
      store.put("note", "b", { tag: "home", plan: "P1", count: 1 }, "seed");
      store.put("task", "t1", { tag: "work" }, "seed");

      const work = store.list("note", { where: { tag: "work" } });
      expect(work.objects.map((object) => object.id)).toEqual(["a", "c"]);
      expect(work.next).toBeUndefined();

      const combined = store.list("note", { where: { tag: "work", plan: "P1" } });
      expect(combined.objects.map((object) => object.id)).toEqual(["a"]);
      expect(store.list("note", { where: { tag: "absent" } }).objects).toEqual([]);
      expect(store.list("note", { where: { count: 1 } }).objects.map((object) => object.id)).toEqual([
        "a",
        "b",
      ]);

      const pageOne = store.list("note", { limit: 2 });
      expect(pageOne.objects.map((object) => object.id)).toEqual(["a", "b"]);
      expect(pageOne.next).toBeDefined();
      const pageTwo = store.list("note", { limit: 2, cursor: pageOne.next });
      expect(pageTwo.objects.map((object) => object.id)).toEqual(["c"]);
      expect(pageTwo.next).toBeUndefined();

      expect(() => store.list("note", { cursor: pageOne.next, where: { tag: "work" } })).toThrow(
        /different filter/,
      );
      expect(() => store.list("task", { cursor: pageOne.next })).toThrow(/object type "note"/);
      expect(() =>
        store.list("note", { where: { tag: { nested: true } as unknown as string } }),
      ).toThrow(/must be a string, number, boolean or null/);
    } finally {
      store.close();
    }
  });

  test("remove deletes the row and keeps the facts; removing a missing object is a no-op", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    try {
      store.put("note", "a", { kind: "x" }, "seed");
      store.put("note", "b", { kind: "x" }, "seed");
      expect(store.list("note", { where: { kind: "x" } }).objects.map((object) => object.id)).toEqual([
        "a",
        "b",
      ]);
      const before = await collect(store.read({ object: { type: "note", id: "a" } }));
      const watched: Fact[] = [];
      const stop = store.watch((fact) => watched.push(fact), {
        object: { type: "note", id: "a" },
      });

      store.remove("note", "a", "cleanup");
      expect(store.get("note", "a")).toBeUndefined();
      expect(store.list("note", { where: { kind: "x" } }).objects.map((object) => object.id)).toEqual([
        "b",
      ]);
      const afterRemove = await collect(store.read({ object: { type: "note", id: "a" } }));
      expect(afterRemove).toHaveLength(before.length + 1);
      expect(afterRemove.slice(0, before.length)).toEqual(before);
      expect(afterRemove[before.length]).toMatchObject({
        kind: OBJECT_REMOVE_FACT,
        cause: "cleanup",
        object: { type: "note", id: "a" },
        payload: {},
      });
      expect(watched).toEqual(afterRemove.slice(before.length));

      store.remove("note", "a", "again");
      store.remove("note", "never", "missing");
      expect(store.get("note", "b")).toBeDefined();
      expect(await collect(store.read({ object: { type: "note", id: "a" } }))).toHaveLength(
        before.length + 1,
      );
      stop();
    } finally {
      store.close();
    }
  });

  test("a put after remove continues the object's version and the log keeps the removal", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    try {
      const first = store.put("note", "a", { text: "one" }, "create");
      expect(first.version).toBe(1);
      store.remove("note", "a", "delete");
      const second = store.put("note", "a", { text: "two" }, "recreate");
      expect(second.version).toBe(2);
      const facts = await collect(store.read({ object: { type: "note", id: "a" } }));
      expect(facts.map((fact) => fact.kind)).toEqual([
        OBJECT_PUT_FACT,
        OBJECT_REMOVE_FACT,
        OBJECT_PUT_FACT,
      ]);
      expect(facts.map((fact) => fact.cause)).toEqual(["create", "delete", "recreate"]);
    } finally {
      store.close();
    }
  });

  test("a put with invalid data writes neither the object nor its fact", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    try {
      const before = store.put("note", "a", { title: "One" }, "seed");
      expect(() =>
        store.put(
          "note",
          "a",
          { title: "Two", token: new Secret("hunter2") as unknown as JsonValue },
          "edit",
        ),
      ).toThrow(SecretSerializationError);
      expect(store.get("note", "a")).toEqual(before);
      expect(await collect(store.read({ object: { type: "note", id: "a" } }))).toHaveLength(1);

      expect(() =>
        store.put("note", "b", "not an object" as unknown as Record<string, JsonValue>, "seed"),
      ).toThrow(InvalidPayloadError);
      expect(store.get("note", "b")).toBeUndefined();
      expect(store.lastSeq()).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe("the sqlite file, schema and migration", () => {
  test("opens one file with the platform sqlite settings", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    try {
      expect(existsSync(path)).toBe(true);
      const database = (store as unknown as StoreInternals).database;
      expect(
        database.query<{ timeout: number }, []>("PRAGMA busy_timeout").get()?.timeout,
      ).toBe(BUSY_TIMEOUT_MS);
      expect(
        database.query<{ cache_size: number }, []>("PRAGMA cache_size").get()?.cache_size,
      ).toBe(-PAGE_CACHE_KIB);
      expect(
        database.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode,
      ).toBe("wal");
      expect(
        database.query<{ version: number }, []>("SELECT version FROM schema_version WHERE id = 1").get()?.version,
      ).toBe(SCHEMA_VERSION);
    } finally {
      store.close();
    }
  });

  test("migrates a version 1 store to the current schema and keeps its data", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const legacy = new Database(path);
    try {
      legacy.exec(`
        CREATE TABLE schema_version (
          id      INTEGER PRIMARY KEY CHECK (id = 1),
          version INTEGER NOT NULL
        );
        INSERT INTO schema_version (id, version) VALUES (1, 1);
        CREATE TABLE facts (
          seq         INTEGER PRIMARY KEY,
          kind        TEXT NOT NULL,
          object_type TEXT,
          object_id   TEXT,
          payload     TEXT NOT NULL,
          cause       TEXT NOT NULL,
          time        INTEGER NOT NULL
        );
        CREATE TABLE objects (
          type    TEXT NOT NULL,
          id      TEXT NOT NULL,
          data    TEXT NOT NULL,
          version INTEGER NOT NULL,
          cause   TEXT NOT NULL,
          time    INTEGER NOT NULL,
          PRIMARY KEY (type, id)
        );
        INSERT INTO facts (seq, kind, object_type, object_id, payload, cause, time)
          VALUES (1, 'seed', 'note', 'a', '{"text":"one"}', '"start"', 10);
        INSERT INTO objects (type, id, data, version, cause, time)
          VALUES ('note', 'a', '{"text":"one"}', 1, '"start"', 10);
      `);
    } finally {
      legacy.close();
    }

    const store = openStore({ path });
    try {
      expect(store.get("note", "a")?.data).toEqual({ text: "one" });
      expect((await collect(store.read())).map((fact) => fact.kind)).toEqual(["seed"]);
      const appended = store.append([{ kind: "after", payload: {}, cause: 1 }], {
        idempotencyKey: "migrated",
      });
      expect(appended.facts[0]?.seq).toBe(2);
      expect(store.append([{ kind: "again", payload: {}, cause: 1 }], { idempotencyKey: "migrated" }).duplicate).toBe(
        true,
      );
    } finally {
      store.close();
    }

    const check = new Database(path);
    try {
      expect(
        check.query<{ version: number }, []>("SELECT version FROM schema_version WHERE id = 1").get()?.version,
      ).toBe(SCHEMA_VERSION);
      expect(
        check.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'facts_by_object'").get(),
      ).not.toBeNull();
      expect(
        check.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'facts_by_kind'").get(),
      ).not.toBeNull();
    } finally {
      check.close();
    }
  });

  test("refuses a newer schema at open and on a long-lived connection", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    store.append([{ kind: "seed", payload: {}, cause: 1 }]);
    const upgrade = new Database(path);
    try {
      upgrade.run("UPDATE schema_version SET version = ? WHERE id = 1", [SCHEMA_VERSION + 1]);
    } finally {
      upgrade.close();
    }
    const message = `store ${path} uses schema_version ${SCHEMA_VERSION + 1}, but this build supports ${SCHEMA_VERSION}`;
    expect(() => store.append([{ kind: "new", payload: {}, cause: 1 }])).toThrow(message);
    expect(() => store.lastSeq()).toThrow(SchemaVersionError);
    expect(() => store.list("note")).toThrow(SchemaVersionError);
    expect(await captureError(() => collect(store.read()))).toBeInstanceOf(SchemaVersionError);
    store.close();
    expect(() => openStore({ path })).toThrow(SchemaVersionError);
    expect(() => openStore({ path })).toThrow(message);
  });
});
