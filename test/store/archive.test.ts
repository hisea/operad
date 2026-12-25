import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FakeAdapter } from "../../src/agents/fake.ts";
import { chatMessages, chatMessagesAt } from "../../src/bots/search/sources.ts";
import { openChats } from "../../src/chats/index.ts";
import { ARCHIVE_AFTER_MS, archiveFacts, SCHEMA_VERSION } from "../../src/store/index.ts";
import { openStore } from "../../src/store/sqlite.ts";
import type { Fact, StoreInternals } from "../../src/store/types.ts";
import { archivedRows, archiveFiles, storeRows } from "../fixtures/archived-rows.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const DAY = 86_400_000;
const START = Date.parse("2026-03-02T08:00:00Z");

async function fixture() {
  const root = await tempRoot();
  const path = join(root, "store.sqlite");
  const folder = join(root, "archive", "store");
  const now = { value: START };
  const store = openStore({ path, clock: () => now.value });
  const archive = () => archiveFacts({ store, folder, now: () => now.value });
  return { root, path, folder, now, store, archive };
}

/** The places of the facts whose content is null. */
const emptied = (path: string): readonly number[] =>
  storeRows(path)
    .filter((row) => row.payload === null)
    .map((row) => row.seq);

describe("archiving what is kept only for looking back", () => {
  test("a replaced content older than three days goes to a file; the newest, the young and every other fact stay", async () => {
    const f = await fixture();
    try {
      f.store.put("note", "a", { n: 1 }, "test"); // 1: replaced and old
      f.store.put("note", "b", { n: 1 }, "test"); // 2: the newest of b
      f.store.put("other", "a", { n: 1 }, "test"); // 3: the newest of another type's a
      f.store.append([{ kind: "chat.message", object: { type: "note", id: "a" }, cause: 1, payload: { text: "said" } }]); // 4
      f.store.put("note", "gone", { n: 1 }, "test"); // 5: removed, but the newest put
      f.store.remove("note", "gone", "test"); // 6
      f.now.value += 1;
      f.store.put("note", "a", { n: 2 }, "test"); // 7: replaced, but not three days old
      f.store.put("note", "a", { n: 3 }, "test"); // 8
      const before = storeRows(f.path);

      f.now.value = START + ARCHIVE_AFTER_MS;
      expect(await f.archive()).toEqual({ facts: 0, files: 0 });
      expect(existsSync(dirname(f.folder))).toBe(false);

      f.now.value = START + ARCHIVE_AFTER_MS + 1;
      expect(await f.archive()).toEqual({ facts: 1, files: 1 });
      expect(emptied(f.path)).toEqual([1]);
      // The whole row, as it was.
      expect(archivedRows(f.folder)).toEqual(before.filter((row) => row.seq === 1));
      expect(storeRows(f.path)).toEqual(before.map((row) => (row.seq === 1 ? { ...row, payload: null } : row)));

      f.now.value += 1;
      expect(await f.archive()).toEqual({ facts: 1, files: 1 });
      expect(emptied(f.path)).toEqual([1, 7]);
      // Nothing is left to do, and nothing is archived twice.
      expect(await f.archive()).toEqual({ facts: 0, files: 0 });
      expect(archivedRows(f.folder).map((row) => row.seq)).toEqual([1, 7]);
    } finally {
      f.store.close();
    }
  });

  test("the files are for the owner alone and sort by the time they were written", async () => {
    const f = await fixture();
    try {
      for (let n = 0; n < 8; n += 1) f.store.put("note", "a", { n }, "test");
      f.now.value = START + 4 * DAY;
      const run = () => archiveFacts({ store: f.store, folder: f.folder, now: () => f.now.value++, batchRows: 3 });
      expect(await run()).toEqual({ facts: 7, files: 3 });
      for (const folder of [f.folder, dirname(f.folder)]) expect(statSync(folder).mode & 0o777).toBe(0o700);
      const files = archiveFiles(f.folder);
      for (const file of files) expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readdirSync(f.folder)).toHaveLength(3);
      expect(archivedRows(f.folder).map((row) => row.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    } finally {
      f.store.close();
    }
  });

  test("a batch holds no more bytes than it may, and the rest follows", async () => {
    const f = await fixture();
    try {
      for (let n = 0; n < 5; n += 1) f.store.put("note", "a", { n, text: "x".repeat(100) }, "test");
      f.now.value = START + 4 * DAY;
      const done = await archiveFacts({ store: f.store, folder: f.folder, now: () => f.now.value, batchBytes: 150 });
      expect(done).toEqual({ facts: 4, files: 2 });
      expect(emptied(f.path)).toEqual([1, 2, 3, 4]);
    } finally {
      f.store.close();
    }
  });

  test("a file that does not read back as written empties nothing", async () => {
    const f = await fixture();
    try {
      f.store.put("note", "a", { n: 1 }, "test");
      f.store.put("note", "a", { n: 2 }, "test");
      f.now.value = START + 4 * DAY;
      const broken = archiveFacts({
        store: f.store,
        folder: f.folder,
        now: () => f.now.value,
        onStep: (step) => {
          if (step === "moved") writeFileSync(archiveFiles(f.folder)[0] ?? "", Bun.zstdCompressSync("something else\n"));
        },
      });
      await expect(broken).rejects.toThrow("does not read back");
      expect(emptied(f.path)).toEqual([]);
      expect(readdirSync(f.folder)).toEqual([]);
    } finally {
      f.store.close();
    }
  });

  test("a fact the caller keeps is neither written nor emptied", async () => {
    const f = await fixture();
    try {
      for (const id of ["a", "a", "b", "b"]) f.store.put("note", id, { id, n: f.store.lastSeq() }, "test");
      f.now.value = START + 4 * DAY;
      await archiveFacts({ store: f.store, folder: f.folder, now: () => f.now.value, keep: (fact) => fact.object.id === "a" });
      expect(emptied(f.path)).toEqual([3]);
      expect(archivedRows(f.folder).map((row) => row.object_id)).toEqual(["b"]);
    } finally {
      f.store.close();
    }
  });

  test("a stored secret mask and a stored path go to the file as the store holds them", async () => {
    const f = await fixture();
    try {
      f.store.put("note", "a", { token: "***", folder: join(f.root, "bots") }, "test");
      f.store.put("note", "a", {}, "test");
      f.now.value = START + 4 * DAY;
      await f.archive();
      const [row] = archivedRows(f.folder);
      expect(row?.payload).toEqual({ data: { token: "***", folder: "$OPERAD_HOME/bots" } });
    } finally {
      f.store.close();
    }
  });
});

// Left to choose, sqlite looks for a later write by the kind: every object's writes after this one, for every row.
test("a later write of the same object is looked up by the object", async () => {
  const path = join(await tempRoot(), "store.sqlite");
  const asked: string[] = [];
  const store = openStore({ path, onQuery: (sql) => asked.push(sql) });
  store.archivable({ after: 0, before: 0, rows: 1, bytes: 1 });
  store.close();
  const sql = asked.find((query) => query.includes("AS later")) ?? "";
  const database = new Database(path);
  const plan = database
    .query<{ readonly detail: string }, [string, number, number]>(`EXPLAIN QUERY PLAN ${sql}`)
    .all("object.put", 0, 1)
    .map((row) => row.detail);
  database.close();
  expect(plan.filter((step) => step.includes("later"))).toEqual([expect.stringContaining("facts_by_object (object_type=? AND object_id=?")]);
});

describe("the readers of facts over emptied rows", () => {
  test("versions go on after a removal, watches replay, and a store of the same version opens again", async () => {
    const f = await fixture();
    try {
      f.store.put("note", "a", { n: 1 }, "test");
      f.store.put("note", "a", { n: 2 }, "test");
      f.store.put("note", "a", { n: 3 }, "test");
      f.now.value = START + 4 * DAY;
      const stamp = f.store.changeStamp("note");
      await f.archive();
      expect(f.store.changeStamp("note")).toBe(stamp);
      // Only the emptying commits without a flush of its own; every other write is flushed as before.
      expect((f.store as unknown as StoreInternals).database.query("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
      expect(f.store.latestSeqs("note", 0)).toEqual(new Map([["a", 3]]));
      expect(f.store.changedIds("note", 0)).toEqual(["a"]);
      expect(f.store.readSync().map((fact) => [fact.seq, fact.payload])).toEqual([
        [1, null],
        [2, null],
        [3, { data: { n: 3 } }],
      ]);

      for (const objectData of [true, false]) {
        const seen: Fact[] = [];
        const stop = f.store.watch((fact) => seen.push(fact), { after: 0, objectData });
        stop();
        expect(seen.map((fact) => [fact.seq, fact.object?.id, fact.cause])).toEqual([
          [1, "a", "test"],
          [2, "a", "test"],
          [3, "a", "test"],
        ]);
      }

      // The count of the object's facts is its version when it is made again.
      f.store.remove("note", "a", "test");
      expect(f.store.put("note", "a", { n: 4 }, "test").version).toBe(4);
      f.store.close();

      // No new schema version: a build from before archiving opens it.
      const database = new Database(f.path, { readonly: true });
      expect(database.query("SELECT version FROM schema_version").get()).toEqual({ version: SCHEMA_VERSION });
      expect(SCHEMA_VERSION).toBe(5);
      database.close();
      const again = openStore({ path: f.path });
      expect(again.get("note", "a")?.data).toEqual({ n: 4 });
      again.close();
    } finally {
      f.store.close();
    }
  });

  test("a chat's history, its search text and a chat opened again are as before", async () => {
    const f = await fixture();
    try {
      let id = 0;
      const open = () =>
        openChats({
          store: f.store,
          adapters: [new FakeAdapter("fake")],
          attachmentsDir: join(f.root, "attachments"),
          clock: () => f.now.value,
          newMessageId: () => `m${(id += 1)}`,
        });
      const chats = open();
      chats.open({ id: "c", agent: "fake", folder: f.root });
      await chats.post("c", { text: "first" });
      chats.setTitle("c", "one");
      await chats.post("c", { text: "second" });
      chats.setTitle("c", "two");
      const at = f.store.lastSeq();
      const shown = await chats.get("c");
      const searched = await chatMessages(f.store, "c");

      f.now.value = START + 4 * DAY;
      expect((await f.archive()).facts).toBeGreaterThan(0);

      expect(await chats.get("c")).toEqual(shown);
      expect(await chatMessages(f.store, "c")).toEqual(searched);
      expect(chatMessagesAt(f.store, "c", at)).toEqual(searched);
      expect((await open().get("c"))?.messages.map((message) => message.text)).toEqual(["first", "second"]);
    } finally {
      f.store.close();
    }
  });
});
