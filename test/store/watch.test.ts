import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore, type Fact, type Store } from "../../src/index.ts";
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
