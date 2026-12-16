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
