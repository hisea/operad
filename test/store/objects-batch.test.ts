/** Object pages read in SQL, ids by prefix, batch writes, versions and the change stamp. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  InvalidPayloadError,
  OBJECT_PUT_FACT,
  OBJECT_REMOVE_FACT,
  openStore,
  prefixEnd,
  type Store,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function opened(queries?: string[]): Promise<{ store: Store; path: string }> {
  const path = join(await tempRoot(), "store.sqlite");
  return {
    path,
    store: openStore({ path, ...(queries === undefined ? {} : { onQuery: (sql) => queries.push(sql) }) }),
  };
}

function ids(store: Store, type: string, options: Parameters<Store["list"]>[1] = {}): string[] {
  const found: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(type, { ...options, ...(cursor === undefined ? {} : { cursor }) });
    found.push(...page.objects.map((object) => object.id));
    if (page.next === undefined) return found;
    cursor = page.next;
  }
}

describe("a page of objects is cut in SQL", () => {
  test("the query asks for one row past the limit, with the filter in it", async () => {
    const queries: string[] = [];
    const { store } = await opened(queries);
    for (let index = 0; index < 5; index += 1) {
      store.put("note", `n${index}`, { tag: index % 2 === 0 ? "even" : "odd" }, "seed");
    }
    queries.length = 0;
    const page = store.list("note", { where: { tag: "even" }, limit: 2 });
    expect(page.objects.map((object) => object.id)).toEqual(["n0", "n2"]);
    const listed = queries.filter((sql) => sql.includes("FROM objects"));
    expect(listed).toHaveLength(1);
    expect(listed[0]).toContain("LIMIT ?");
    expect(listed[0]).toContain("json_extract");
    expect(ids(store, "note", { where: { tag: "even" }, limit: 2 })).toEqual(["n0", "n2", "n4"]);
    store.close();
  });

  test("a filter matches the same JSON type and value, and a missing field matches nothing", async () => {
    const { store } = await opened();
    store.put("thing", "a", { value: 1 }, "seed");
    store.put("thing", "b", { value: "1" }, "seed");
    store.put("thing", "c", { value: null }, "seed");
    store.put("thing", "d", {}, "seed");
    store.put("thing", "e", { value: true }, "seed");
    store.put("thing", "f", { value: 1.5 }, "seed");
    store.put("thing", "g", { value: { nested: 1 } }, "seed");
    expect(ids(store, "thing", { where: { value: 1 } })).toEqual(["a"]);
    expect(ids(store, "thing", { where: { value: "1" } })).toEqual(["b"]);
    expect(ids(store, "thing", { where: { value: null } })).toEqual(["c"]);
    expect(ids(store, "thing", { where: { value: true } })).toEqual(["e"]);
    expect(ids(store, "thing", { where: { value: false } })).toEqual([]);
    expect(ids(store, "thing", { where: { value: 1.5 } })).toEqual(["f"]);
    store.close();
  });

  test("a field name the SQL path cannot quote is still filtered, page by page", async () => {
    const { store } = await opened();
    for (let index = 0; index < 6; index += 1) {
      store.put("odd", `o${index}`, { 'a "b"': index < 3 ? "x" : "y" }, "seed");
    }
    expect(ids(store, "odd", { where: { 'a "b"': "y" }, limit: 2 })).toEqual(["o3", "o4", "o5"]);
    store.close();
  });
});

describe("a number range", () => {
  test("matches only numbers inside it, not a text, a true value or a missing field", async () => {
    const { store } = await opened();
    store.put("row", "a-int", { n: 5 }, "seed");
    store.put("row", "b-real", { n: 2.5 }, "seed");
    store.put("row", "c-text", { n: "5" }, "seed");
    store.put("row", "d-true", { n: true }, "seed");
    store.put("row", "e-missing", {}, "seed");
    store.put("row", "f-low", { n: 0 }, "seed");
    store.put("row", "g-high", { n: 11 }, "seed");
    store.put("row", "h-null", { n: null }, "seed");
    expect(ids(store, "row", { range: { n: { from: 1, to: 10 } } })).toEqual(["a-int", "b-real"]);
    expect(ids(store, "row", { range: { n: { from: 1 } } })).toEqual(["a-int", "b-real", "g-high"]);
    store.close();
  });
});

describe("objects by id prefix", () => {
  test("only ids that start with the prefix are listed", async () => {
    const { store } = await opened();
    for (const id of ["a", "a/1", "a/2", "a0", "ab/1", "a/", "b/1"]) store.put("row", id, {}, "seed");
    expect(ids(store, "row", { prefix: "a/" })).toEqual(["a/", "a/1", "a/2"]);
    expect(ids(store, "row", { prefix: "a/", limit: 1 })).toEqual(["a/", "a/1", "a/2"]);
    expect(() => store.list("row", { prefix: "" })).toThrow(InvalidPayloadError);
    store.close();
  });

  test("a cursor belongs to its prefix: with another one, or none, it is refused", async () => {
    const { store } = await opened();
    for (const id of ["a/1", "a/2", "b/1"]) store.put("row", id, {}, "seed");
    const first = store.list("row", { prefix: "a/", limit: 1 });
    const cursor = first.next ?? "";
    expect(store.list("row", { prefix: "a/", limit: 1, cursor }).objects.map((object) => object.id)).toEqual(["a/2"]);
    expect(() => store.list("row", { prefix: "b/", cursor })).toThrow();
    expect(() => store.list("row", { cursor })).toThrow();
    store.close();
  });

  test("a prefix that ends in U+D7FF lists its ids and not those from U+E000 on", async () => {
    const { store } = await opened();
    const prefix = "a\u{d7ff}";
    for (const id of [prefix, `${prefix}z`, "a\u{e000}", "a\u{fffd}"]) store.put("row", id, {}, "seed");
    expect(ids(store, "row", { prefix })).toEqual([prefix, `${prefix}z`]);
    // No valid id lies between a lone surrogate and U+E000, so the listing alone cannot tell them apart.
    expect(prefixEnd(prefix)).toBe("a\u{e000}");
    store.close();
  });
});

describe("a snapshot", () => {
  test("reads inside it see one state while another connection writes; a read after it sees the new one", async () => {
    const { store, path } = await opened();
    const other = openStore({ path });
    store.put("row", "one", { n: 1 }, "seed");
    const seen = store.snapshot(() => {
      const before = store.get("row", "one")?.data;
      other.put("row", "one", { n: 2 }, "test");
      other.put("row", "two", { n: 2 }, "test");
      return { before, after: store.get("row", "one")?.data, listed: ids(store, "row") };
    });
    expect(seen).toEqual({ before: { n: 1 }, after: { n: 1 }, listed: ["one"] });
    expect(store.get("row", "one")?.data).toEqual({ n: 2 });
    expect(ids(store, "row")).toEqual(["one", "two"]);
    other.close();
    store.close();
  });
});

describe("several objects in one write", () => {
  test("puts and removals land together, each with its fact in order", async () => {
    const { store } = await opened();
    store.put("row", "gone", { a: 1 }, "seed");
    const after = store.lastSeq();
    const written = store.putMany(
      [
        { type: "row", id: "one", data: { n: 1 } },
        { type: "row", id: "gone", remove: true },
        { type: "row", id: "never", remove: true },
        { type: "other", id: "two", data: { n: 2 } },
      ],
      "batch",
    );
    expect(written.map((object) => object?.id)).toEqual(["one", undefined, undefined, "two"]);
    expect(store.get("row", "gone")).toBeUndefined();
    expect(store.get("other", "two")?.data).toEqual({ n: 2 });
    const facts = store.readSync({ after });
    expect(facts.map((fact) => [fact.kind, fact.object?.id, fact.cause])).toEqual([
      [OBJECT_PUT_FACT, "one", "batch"],
      [OBJECT_REMOVE_FACT, "gone", "batch"],
      [OBJECT_PUT_FACT, "two", "batch"],
    ]);
    store.close();
  });

  test("an invalid write refuses the whole batch", async () => {
    const { store } = await opened();
    const before = store.lastSeq();
    expect(() =>
      store.putMany(
        [
          { type: "row", id: "one", data: { n: 1 } },
          { type: "row", id: "", data: { n: 2 } },
        ],
        "batch",
      ),
    ).toThrow(InvalidPayloadError);
    expect(store.get("row", "one")).toBeUndefined();
    expect(store.lastSeq()).toBe(before);
    store.close();
  });

  test("versions name each object's version without its data", async () => {
    const { store } = await opened();
    store.put("row", "a", { n: 1 }, "seed");
    store.put("row", "a", { n: 2 }, "seed");
    store.put("row", "b", { n: 1 }, "seed");
    store.put("other", "c", { n: 1 }, "seed");
    expect([...store.versions("row")].sort()).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
    store.close();
  });
});

describe("the change stamp", () => {
  test("moves on a write of its type here and on any write by another connection", async () => {
    const { store, path } = await opened();
    const first = store.changeStamp("row");
    expect(store.changeStamp("row")).toBe(first);
    store.put("other", "x", {}, "seed");
    expect(store.changeStamp("row")).toBe(first);
    store.put("row", "a", {}, "seed");
    const second = store.changeStamp("row");
    expect(second).not.toBe(first);
    store.putMany([{ type: "row", id: "b", data: {} }], "seed");
    const third = store.changeStamp("row");
    expect(third).not.toBe(second);
    const elsewhere = openStore({ path });
    elsewhere.put("other", "y", {}, "elsewhere");
    elsewhere.close();
    expect(store.changeStamp("row")).not.toBe(third);
    store.close();
  });
});
