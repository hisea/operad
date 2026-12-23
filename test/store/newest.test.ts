/** The end of one object's facts is read from that object's own, not from every object's facts of the kind. */

import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

test.each([{ kinds: ["one.kind"] }, { kinds: ["one.kind", "another.kind"] }])("facts of $kinds of one object are found through the object", async ({ kinds }) => {
  const path = join(await tempRoot(), "store.sqlite");
  const queries: string[] = [];
  const store = openStore({ path, onQuery: (sql) => queries.push(sql) });
  store.readSync({ object: { type: "chat", id: "a" }, kinds, newest: 8 });
  const database = new Database(path, { readonly: true });
  const asked = queries.at(-1) ?? "";
  const plan = database
    .query<{ readonly detail: string }, string[]>(`EXPLAIN QUERY PLAN ${asked}`)
    .all(...Array.from({ length: asked.split("?").length - 1 }, () => "1"));
  expect(plan.map((step) => step.detail).join("; ")).toContain("USING INDEX facts_by_object");
  database.close();
  store.close();
});
