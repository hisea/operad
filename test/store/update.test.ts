import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { AlreadyExistsError, OBJECT_PUT_FACT, openStore, type Fact } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function collect(facts: AsyncIterable<Fact>): Promise<Fact[]> {
  const result: Fact[] = [];
  for await (const fact of facts) result.push(fact);
  return result;
}

describe("Store.update", () => {
  test("a change writes one fact and one version", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    let now = 1_000;
    const store = openStore({ path, clock: () => now });
    try {
      store.put("note", "a", { title: "One" }, "seed");
      now = 2_000;
      const changed = store.update(
        "note",
        "a",
        (data) => ({ ...data, title: "Two" }),
        "edit",
      );
      expect(changed).toBe(true);
      expect(store.get("note", "a")).toEqual({
        type: "note",
        id: "a",
        data: { title: "Two" },
        version: 2,
        cause: "edit",
        time: 2_000,
      });
      const facts = await collect(store.read({ object: { type: "note", id: "a" } }));
      expect(facts).toHaveLength(2);
      expect(facts[1]).toMatchObject({
        kind: OBJECT_PUT_FACT,
        cause: "edit",
        time: 2_000,
        object: { type: "note", id: "a" },
        payload: { data: { title: "Two" } },
      });
    } finally {
      store.close();
    }
  });

  test("an unchanged result writes nothing", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    let now = 1_000;
    const store = openStore({ path, clock: () => now });
    try {
      const before = store.put("note", "a", { title: "One" }, "seed");
      now = 2_000;
      const changed = store.update("note", "a", (data) => ({ ...data }), "edit");
      expect(changed).toBe(false);
      expect(store.get("note", "a")).toEqual(before);
      expect(await collect(store.read({ object: { type: "note", id: "a" } }))).toHaveLength(1);
      expect(store.lastSeq()).toBe(1);
    } finally {
      store.close();
    }
  });

  test("an undefined change writes nothing", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    let now = 1_000;
    const store = openStore({ path, clock: () => now });
    try {
      const before = store.put("note", "a", { title: "One" }, "seed");
      now = 2_000;
      const seen: unknown[] = [];
      const changed = store.update(
        "note",
        "a",
        (data) => {
          seen.push(data);
          return undefined;
        },
        "edit",
      );
      expect(seen).toEqual([{ title: "One" }]);
      expect(changed).toBe(false);
      expect(store.get("note", "a")).toEqual(before);
      expect(await collect(store.read({ object: { type: "note", id: "a" } }))).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("a missing object returns false without calling change", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    try {
      let calls = 0;
      const changed = store.update(
        "note",
        "missing",
        () => {
          calls += 1;
          return { title: "Two" };
        },
        "edit",
      );
      expect(changed).toBe(false);
      expect(calls).toBe(0);
      expect(store.lastSeq()).toBe(0);
    } finally {
      store.close();
    }
  });
});

describe("Store.insert", () => {
  test("insert refuses an existing object and keeps its row and facts", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path, clock: () => 1_000 });
    try {
      const first = store.insert("note", "a", { title: "One" }, "seed");
      expect(first).toMatchObject({ id: "a", data: { title: "One" }, version: 1 });
      expect(() => store.insert("note", "a", { title: "Two" }, "again")).toThrow(AlreadyExistsError);
      expect(store.get("note", "a")?.data).toEqual({ title: "One" });
      expect(await collect(store.read({ object: { type: "note", id: "a" } }))).toHaveLength(1);
      expect(store.lastSeq()).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe("facts written along with an object", () => {
  const extra = { kind: "note.index", payload: { n: 1 }, cause: "edit", object: { type: "note", id: "a" } };

  test("insert and update store them in the same write, and only when the object changed", async () => {
    const store = openStore({ path: join(await tempRoot(), "store.sqlite") });
    try {
      store.insert("note", "a", { title: "One" }, "seed", [extra]);
      expect(store.readSync({ kinds: ["note.index"] })).toHaveLength(1);
      expect(store.update("note", "a", (data) => ({ ...data, title: "Two" }), "edit", [extra])).toBe(true);
      expect(store.readSync({ kinds: ["note.index"] })).toHaveLength(2);
      expect(store.update("note", "a", () => undefined, "edit", [extra])).toBe(false);
      expect(store.readSync({ kinds: ["note.index"] })).toHaveLength(2);
      expect(() => store.insert("note", "a", { title: "Again" }, "seed", [extra])).toThrow(AlreadyExistsError);
      expect(store.readSync({ kinds: ["note.index"] })).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  test("a reserved kind among them is refused and nothing is written", async () => {
    const store = openStore({ path: join(await tempRoot(), "store.sqlite") });
    try {
      const reserved = { ...extra, kind: OBJECT_PUT_FACT };
      expect(() => store.insert("note", "a", { title: "One" }, "seed", [reserved])).toThrow();
      expect(store.get("note", "a")).toBeUndefined();
    } finally {
      store.close();
    }
  });
});
