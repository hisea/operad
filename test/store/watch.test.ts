import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import {
  SCHEMA_VERSION,
  SchemaVersionError,
  openStore,
  type Fact,
  type Store,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

function fireableRepeat(): {
  repeat: (ms: number, callback: () => void) => () => void;
  tick: () => void;
  stopped: () => boolean;
  started: () => number;
} {
  let tick: (() => void) | undefined;
  let isStopped = false;
  let started = 0;
  return {
    repeat: (_ms, callback) => {
      started += 1;
      tick = callback;
      return () => {
        isStopped = true;
      };
    },
    tick: () => {
      if (tick === undefined) throw new Error("the poll did not start");
      tick();
    },
    stopped: () => isStopped,
    started: () => started,
  };
}

function fireableWatch(): {
  watch: (directory: string, onChange: (filename: string | null) => void) => () => void;
  change: () => void;
  stopped: () => boolean;
} {
  let onChange: ((filename: string | null) => void) | undefined;
  let isStopped = false;
  return {
    watch: (_directory, callback) => {
      onChange = callback;
      return () => {
        isStopped = true;
      };
    },
    change: () => {
      if (onChange === undefined) throw new Error("the watch did not start");
      onChange(null);
    },
    stopped: () => isStopped,
  };
}

test("a same-process watch gets new facts, replays after a cursor and filters by object", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    store.append([{ kind: "old", payload: { n: 1 }, cause: "start" }]);

    const live: number[] = [];
    const stopLive = store.watch((fact) => live.push(fact.seq));
    expect(live).toEqual([]);

    const replayed: number[] = [];
    const stopReplayed = store.watch((fact) => replayed.push(fact.seq), { after: 0 });
    expect(replayed).toEqual([1]);

    const filtered: Fact[] = [];
    const stopFiltered = store.watch((fact) => filtered.push(fact), {
      object: { type: "note", id: "a" },
    });

    store.append([
      { kind: "other", payload: {}, cause: 2 },
      { kind: "note.saved", payload: { text: "x" }, cause: 2, object: { type: "note", id: "a" } },
      { kind: "note.saved", payload: { text: "y" }, cause: 2, object: { type: "note", id: "b" } },
    ]);

    expect(live).toEqual([1, 2, 3, 4].slice(1));
    expect(replayed).toEqual([1, 2, 3, 4]);
    expect(filtered.map((fact) => fact.seq)).toEqual([3]);
    expect(filtered[0]?.object).toEqual({ type: "note", id: "a" });

    stopLive();
    stopFiltered();
    stopReplayed();
    store.append([{ kind: "after.stop", payload: {}, cause: 4 }]);
    expect(live).toEqual([2, 3, 4]);
    expect(filtered.map((fact) => fact.seq)).toEqual([3]);
    expect(replayed).toEqual([1, 2, 3, 4]);
  } finally {
    store.close();
  }
});

test("a watch filters replay and new facts by kind", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    store.append([
      { kind: "one", payload: {}, cause: "seed" },
      { kind: "two", payload: {}, cause: "seed" },
    ]);
    const seen: number[] = [];
    const stop = store.watch((fact) => seen.push(fact.seq), { after: 0, kinds: ["two"] });
    expect(seen).toEqual([2]);
    store.append([
      { kind: "one", payload: {}, cause: "seed" },
      { kind: "two", payload: {}, cause: "seed" },
    ]);
    expect(seen).toEqual([2, 4]);
    stop();
  } finally {
    store.close();
  }
});

test("a watch of some objects gets their facts alone, without the data of a stored object when it asks for none", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    const write = (): void => {
      store.put("note", "a", { text: "one" }, "seed");
      store.put("note", "b", { text: "two" }, "seed");
      store.put("book", "a", { text: "three" }, "seed");
      store.put("book", "b", { text: "four" }, "seed");
      store.append([
        { kind: "said", payload: { text: "five" }, cause: "seed", object: { type: "note", id: "a" } },
        { kind: "said", payload: { text: "six" }, cause: "seed" },
      ]);
    };
    write();
    const seen: Fact[] = [];
    const whole: unknown[] = [];
    const objects = [{ type: "note", id: "a" }, { type: "book" }];
    store.watch((fact) => seen.push(fact), { after: 0, objects, objectData: false });
    store.watch((fact) => whole.push(fact.payload), { after: 0, objects });
    const replayed = seen.splice(0);
    expect(replayed.map((fact) => fact.seq)).toEqual([1, 3, 4, 5]);
    expect(replayed.map((fact) => fact.payload)).toEqual([null, null, null, { text: "five" }]);
    expect(whole.splice(0)[0]).toEqual({ data: { text: "one" } });
    // A new fact comes as a replayed one does.
    write();
    expect(seen.map((fact) => fact.seq)).toEqual([7, 9, 10, 11]);
    expect(seen.map((fact) => fact.payload)).toEqual([null, null, null, { text: "five" }]);
    expect(whole[0]).toEqual({ data: { text: "one" } });
  } finally {
    store.close();
  }
});

test("a long replay is read in pages, and what a listener writes meanwhile comes after it", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const queries: string[] = [];
  const store = openStore({ path, follow: false, onQuery: (sql) => queries.push(sql) });
  try {
    store.append(Array.from({ length: 450 }, (_, n) => ({ kind: "old", payload: { n }, cause: "seed" })));
    queries.length = 0;
    const seen: number[] = [];
    const readsAt: number[] = [];
    store.watch(
      (fact) => {
        seen.push(fact.seq);
        readsAt.push(queries.filter((sql) => sql.includes("LIMIT 200")).length);
        if (fact.seq === 10) store.append([{ kind: "new", payload: {}, cause: "replay" }]);
      },
      { after: 0 },
    );
    expect(seen).toEqual(Array.from({ length: 451 }, (_, n) => n + 1));
    // A page is read only once the one before it was handed on.
    expect([readsAt[0], readsAt[199], readsAt[200], readsAt[400]]).toEqual([1, 1, 2, 3]);
    // Facts of other objects fill no page.
    queries.length = 0;
    store.watch(() => undefined, { after: 0, objects: [{ type: "note" }] });
    expect(queries.filter((sql) => sql.includes("LIMIT 200")).length).toBe(1);
  } finally {
    store.close();
  }
});

test("a watch that begins inside a delivery gets its replay after the listener that began it, in order", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    store.append(Array.from({ length: 250 }, (_, n) => ({ kind: "old", payload: { n }, cause: "seed" })));
    const inner: number[] = [];
    let begun = false;
    let atOnce: number | undefined;
    store.watch(() => {
      if (begun) return;
      begun = true;
      store.append([{ kind: "new", payload: {}, cause: "outer" }]);
      store.watch((fact) => inner.push(fact.seq), { after: 0 });
      atOnce = inner.length;
    });
    store.append([{ kind: "new", payload: {}, cause: "seed" }]);
    expect(atOnce).toBe(0);
    expect(inner).toEqual(Array.from({ length: 252 }, (_, n) => n + 1));
  } finally {
    store.close();
  }
});

test("the latest facts of a type are told by object after a position", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    store.put("note", "a", {}, "seed");
    store.put("note", "b", {}, "seed");
    store.put("book", "a", {}, "seed");
    store.append([{ kind: "said", payload: {}, cause: "seed", object: { type: "note", id: "a" } }]);
    expect([...store.latestSeqs("note", 0)]).toEqual([["a", 4], ["b", 2]]);
    expect([...store.latestSeqs("note", 2)]).toEqual([["a", 4]]);
    expect(store.latestSeqs("note", 4).size).toBe(0);
  } finally {
    store.close();
  }
});

test("a watch learns of another connection's append through the injected poll", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const timer = fireableRepeat();
  const reader = openStore({
    path,
    watch: () => () => undefined,
    repeat: timer.repeat,
  });
  const writer = openStore({ path, follow: false });
  try {
    writer.append([{ kind: "before", payload: {}, cause: "seed" }]);
    const seen: number[] = [];
    const stop = reader.watch((fact) => seen.push(fact.seq));
    expect(timer.started()).toBe(1);

    writer.append([{ kind: "external", payload: { ok: true }, cause: 1 }]);
    expect(seen).toEqual([]);
    timer.tick();
    expect(seen).toEqual([2]);
    timer.tick();
    expect(seen).toEqual([2]);

    stop();
    expect(timer.stopped()).toBe(true);
    writer.append([{ kind: "after-stop", payload: {}, cause: 2 }]);
    timer.tick();
    expect(seen).toEqual([2]);
  } finally {
    reader.close();
    writer.close();
  }
});

test("a non-busy poll error ends the watch and reports it without escaping the timer", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const timer = fireableRepeat();
  let failFactRead = false;
  const reader = openStore({
    path,
    watch: () => () => undefined,
    repeat: timer.repeat,
    onQuery: (sql) => {
      if (failFactRead && sql.includes("FROM facts WHERE seq > ? ORDER BY seq")) {
        throw Object.assign(new Error("disk I/O error"), { code: "SQLITE_ERROR" });
      }
    },
  });
  const writer = openStore({ path, follow: false });
  try {
    const errors: unknown[] = [];
    const seen: number[] = [];
    const stopNoHandler = reader.watch((fact) => seen.push(fact.seq));
    const stopWithHandler = reader.watch(() => undefined, {
      onError: (error) => errors.push(error),
    });
    const stopThrowingHandler = reader.watch(() => undefined, {
      onError: () => {
        throw new Error("error callback failed");
      },
    });

    writer.append([{ kind: "external", payload: {}, cause: "seed" }]);
    failFactRead = true;
    expect(() => timer.tick()).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
    expect((errors[0] as Error).message).toBe("disk I/O error");
    expect(seen).toEqual([]);
    expect(timer.stopped()).toBe(true);

    timer.tick();
    expect(errors).toHaveLength(1);
    stopNoHandler();
    stopWithHandler();
    stopThrowingHandler();
  } finally {
    reader.close();
    writer.close();
  }
});

test("a schema error in the watch callback reports to watchers and ends the watch", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const timer = fireableRepeat();
  const directoryWatch = fireableWatch();
  const reader = openStore({
    path,
    watch: directoryWatch.watch,
    repeat: timer.repeat,
  });
  try {
    const errors: unknown[] = [];
    const stop = reader.watch(() => undefined, {
      onError: (error) => errors.push(error),
    });
    const upgrade = new Database(path);
    try {
      upgrade.run("UPDATE schema_version SET version = ? WHERE id = 1", [SCHEMA_VERSION + 1]);
    } finally {
      upgrade.close();
    }

    expect(() => directoryWatch.change()).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(SchemaVersionError);
    expect(timer.stopped()).toBe(true);
    expect(directoryWatch.stopped()).toBe(true);

    directoryWatch.change();
    expect(errors).toHaveLength(1);
    stop();
  } finally {
    reader.close();
  }
});

test("a busy poll keeps the data version so the next tick retries the read", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const timer = fireableRepeat();
  let failNextFactRead = false;
  const reader = openStore({
    path,
    watch: () => () => undefined,
    repeat: timer.repeat,
    onQuery: (sql) => {
      if (failNextFactRead && sql.includes("FROM facts WHERE seq > ? ORDER BY seq")) {
        failNextFactRead = false;
        throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
      }
    },
  });
  const writer = openStore({ path, follow: false });
  try {
    const seen: number[] = [];
    const stop = reader.watch((fact) => seen.push(fact.seq));
    writer.append([{ kind: "external", payload: {}, cause: "seed" }]);

    failNextFactRead = true;
    expect(() => timer.tick()).not.toThrow();
    expect(seen).toEqual([]);

    timer.tick();
    expect(seen).toEqual([1]);
    stop();
  } finally {
    reader.close();
    writer.close();
  }
});

test("a local append does not hide an earlier fact from another connection", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const timer = fireableRepeat();
  const reader = openStore({
    path,
    watch: () => () => undefined,
    repeat: timer.repeat,
  });
  const writer = openStore({ path, follow: false });
  try {
    const seen: number[] = [];
    const stop = reader.watch((fact) => seen.push(fact.seq));
    writer.append([{ kind: "external", payload: {}, cause: "b" }]);
    reader.append([{ kind: "local", payload: {}, cause: "a" }]);
    expect(seen).toEqual([1, 2]);
    timer.tick();
    expect(seen).toEqual([1, 2]);
    stop();
  } finally {
    reader.close();
    writer.close();
  }
});

test("a fact appended inside a listener arrives after the rest of its batch, for every watcher", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    const first: number[] = [];
    const second: number[] = [];
    let replied = false;
    const stopFirst = store.watch((fact) => {
      first.push(fact.seq);
      if (fact.seq === 1 && !replied) {
        replied = true;
        store.append([{ kind: "reply", payload: {}, cause: fact.seq }]);
      }
    });
    const stopSecond = store.watch((fact) => second.push(fact.seq));

    store.append([
      { kind: "one", payload: {}, cause: "seed" },
      { kind: "two", payload: {}, cause: "seed" },
    ]);
    expect(first).toEqual([1, 2, 3]);
    expect(second).toEqual([1, 2, 3]);

    stopFirst();
    stopSecond();
  } finally {
    store.close();
  }
});

test("a fact appended during watch replay is delivered after the replayed facts", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    store.append([{ kind: "first", payload: {}, cause: "seed" }]);
    const seen: number[] = [];
    let replied = false;
    const stop = store.watch(
      (fact) => {
        seen.push(fact.seq);
        if (fact.seq === 1 && !replied) {
          replied = true;
          store.append([{ kind: "during-replay", payload: {}, cause: fact.seq }]);
        }
      },
      { after: 0 },
    );
    expect(store.lastSeq()).toBe(2);
    expect(seen).toEqual([1, 2]);
    stop();
  } finally {
    store.close();
  }
});

test("a throwing listener does not fail a write or skip other listeners and facts", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    const good: number[] = [];
    const stopBad = store.watch(() => {
      throw new Error("listener failed");
    });
    const stopGood = store.watch((fact) => good.push(fact.seq));

    const result = store.append([
      { kind: "one", payload: {}, cause: "seed" },
      { kind: "two", payload: {}, cause: "seed" },
    ]);
    expect(result.lastSeq).toBe(2);
    expect(store.lastSeq()).toBe(2);
    expect(good).toEqual([1, 2]);

    stopBad();
    stopGood();
  } finally {
    store.close();
  }
});

test("a throwing listener does not escape the poll timer or skip other watchers", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const timer = fireableRepeat();
  const reader = openStore({
    path,
    watch: () => () => undefined,
    repeat: timer.repeat,
  });
  const writer = openStore({ path, follow: false });
  try {
    const good: number[] = [];
    const stopBad = reader.watch(() => {
      throw new Error("listener failed");
    });
    const stopGood = reader.watch((fact) => good.push(fact.seq));

    writer.append([{ kind: "external", payload: {}, cause: "seed" }]);
    expect(() => timer.tick()).not.toThrow();
    expect(good).toEqual([1]);

    stopBad();
    stopGood();
  } finally {
    reader.close();
    writer.close();
  }
});

test("a watcher stopped by an earlier listener during a delivery gets no more of it", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    const first: number[] = [];
    const second: number[] = [];
    let stopSecond: () => void = () => undefined;
    const stopFirst = store.watch((fact) => {
      first.push(fact.seq);
      if (fact.seq === 2) stopSecond();
    });
    stopSecond = store.watch((fact) => second.push(fact.seq));

    store.append([
      { kind: "one", payload: {}, cause: "seed" },
      { kind: "two", payload: {}, cause: "seed" },
      { kind: "three", payload: {}, cause: "seed" },
    ]);
    expect(first).toEqual([1, 2, 3]);
    expect(second).toEqual([1]);

    stopFirst();
    stopSecond();
  } finally {
    store.close();
  }
});

test("a store closed by an earlier listener gives another watcher no more of the delivery", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, follow: false });
  try {
    const first: number[] = [];
    const second: number[] = [];
    const stopFirst = store.watch((fact) => {
      first.push(fact.seq);
      store.close();
    });
    const stopSecond = store.watch((fact) => second.push(fact.seq));

    const result = store.append([
      { kind: "one", payload: {}, cause: "seed" },
      { kind: "two", payload: {}, cause: "seed" },
    ]);
    expect(result.lastSeq).toBe(2);
    expect(first).toEqual([1]);
    expect(second).toEqual([]);
    stopFirst();
    stopSecond();
  } finally {
    store.close();
  }
});

test("follow: false starts no watch or fallback timer", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  let watches = 0;
  let repeats = 0;
  const store: Store = openStore({
    path,
    follow: false,
    watch: () => {
      watches += 1;
      return () => undefined;
    },
    repeat: () => {
      repeats += 1;
      return () => undefined;
    },
  });
  try {
    const stop = store.watch(() => undefined);
    stop();
  } finally {
    store.close();
  }
  expect(watches).toBe(0);
  expect(repeats).toBe(0);
});
