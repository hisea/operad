/**
 * Schema 5 gives a task's long texts, and what a session was told of each
 * task, rows of their own. `test/fixtures/store/v4-tasks.sql` was dumped from
 * a store the schema 4 code wrote: a task in every state and step, each with
 * no text, with one of the three and with all, and records of the first
 * builds that lack fields. `v4-tasks.json` is what that code read from it.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { TASK_TEXT_FIELDS, TASK_TEXT_OBJECT_TYPE, TOLD_OBJECT_TYPE, openStore } from "../../src/index.ts";
import { readTask, readTasks, saveTask } from "../../src/tasks/persistence.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

const FIXTURES = join(import.meta.dir, "../fixtures/store");
const EXPECTED: unknown = JSON.parse(readFileSync(join(FIXTURES, "v4-tasks.json"), "utf8"));

interface Row {
  readonly type: string;
  readonly id: string;
  readonly data: string;
  readonly version: number;
  readonly cause: string;
  readonly time: number;
}

async function oldStore(): Promise<{ readonly root: string; readonly path: string }> {
  const root = await tempRoot();
  const path = join(root, "store.sqlite");
  const database = new Database(path, { create: true });
  database.run("PRAGMA journal_mode = WAL");
  database.exec(readFileSync(join(FIXTURES, "v4-tasks.sql"), "utf8"));
  database.close();
  return { root, path };
}

function dump(path: string): { readonly version: number; readonly objects: readonly Row[]; readonly facts: readonly unknown[]; readonly sound: unknown } {
  const database = new Database(path);
  try {
    return {
      version: database.query<{ version: number }, []>("SELECT version FROM schema_version").get()?.version ?? 0,
      objects: database.query<Row, []>("SELECT type, id, data, version, cause, time FROM objects ORDER BY type, id").all(),
      facts: database.query("SELECT * FROM facts ORDER BY seq").all(),
      sound: database.query("PRAGMA integrity_check").get(),
    };
  } finally {
    database.close();
  }
}

function fields(row: Row | undefined): Record<string, unknown> {
  const value: unknown = JSON.parse(row?.data ?? "null");
  if (typeof value !== "object" || value === null) throw new Error(`no data in ${row?.id ?? "a missing row"}`);
  return { ...value };
}

describe("schema 5 moves a task's long texts and what sessions were told", () => {
  test("every task of an old store reads the same, its texts are apart, and no fact changed", async () => {
    const { path } = await oldStore();
    const before = dump(path);
    expect(before.version).toBe(4);
    const store = openStore({ path });
    const tasks = readTasks(store);
    expect(JSON.parse(JSON.stringify(tasks))).toEqual(EXPECTED);
    expect(new Set(tasks.map((task) => `${task.state} ${task.step ?? ""}`)).size).toBe(8);

    const after = dump(path);
    expect(after.version).toBe(5);
    expect(after.facts).toEqual(before.facts);
    const expected = before.objects
      .filter((row) => row.type === "task")
      .flatMap((row) => {
        const held = fields(row);
        return TASK_TEXT_FIELDS.filter((field) => field in held).map((field) => ({
          type: TASK_TEXT_OBJECT_TYPE,
          id: `${row.id}/${field}`,
          data: JSON.stringify({ value: held[field] }),
          version: 1,
          cause: row.cause,
          time: row.time,
        }));
      })
      .sort((left, right) => (left.id < right.id ? -1 : 1));
    expect(expected.length).toBeGreaterThan(40);
    expect(after.objects.filter((row) => row.type === TASK_TEXT_OBJECT_TYPE)).toEqual(expected);
    // The task rows keep the rest and their version, and other rows are untouched.
    for (const row of before.objects.filter(({ type }) => type !== TOLD_OBJECT_TYPE)) {
      const now = after.objects.find(({ type, id }) => type === row.type && id === row.id);
      const { openerText: _asked, result: _result, findings: _findings, ...rest } = fields(row);
      expect({ ...now, data: fields(now) }).toEqual({ ...row, data: rest });
    }
    store.close();
  });

  test("what each session was told is one row a task, and a session told of nothing has none", async () => {
    const { path } = await oldStore();
    openStore({ path }).close();
    const told = dump(path).objects.filter((row) => row.type === TOLD_OBJECT_TYPE);
    expect(told.map((row) => [row.id, fields(row)])).toEqual([
      ["bot:ada.telegram-5/done", { key: "done||1|1", reports: 0 }],
      ["lead/closed", { key: "closed||0|1", reports: 0, questions: [] }],
      ["lead/done", { key: "done||1|1", reports: 2, questions: [4, 9] }],
      ["lead/queued", { key: "", reports: 0, questions: [] }],
    ]);
  });

  test("a value that is not what its field holds stays in the row, and reads as before", async () => {
    const { path } = await oldStore();
    const database = new Database(path);
    database.run("UPDATE objects SET data = json_set(data, '$.findings', 'none', '$.result', 'kept') WHERE id = 'done'");
    database.run("UPDATE objects SET data = json_set(data, '$.result', 5) WHERE id = 'closed'");
    database.close();
    const store = openStore({ path });
    expect(store.get("task", "done")?.data["findings"]).toBe("none");
    expect(() => readTask(store, "done")).toThrow("findings in the stored task are not an array");
    expect(readTask(store, "closed")).toBeDefined();
    expect(readTask(store, "closed")?.result).toBeUndefined();
    store.close();
  });

  test("a moved task that changes writes none of its texts again", async () => {
    const { path } = await oldStore();
    const store = openStore({ path });
    const task = readTask(store, "pending-all");
    if (task === undefined) throw new Error("no task");
    const seq = store.lastSeq();
    saveTask(store, { ...task, title: "another" }, "test");
    expect(store.readSync({ after: seq }).map((fact) => fact.object?.type)).toEqual(["task"]);
    expect(readTask(store, "pending-all")).toEqual({ ...task, title: "another", stepAt: task.updatedAt });
    store.close();
  });

  for (const stage of ["rows", "version"]) {
    test(`a process killed in the move leaves the old store as it was, and the next one moves it: ${stage}`, async () => {
      const { root, path } = await oldStore();
      // Enough long texts that a part of the move is written out before it ends.
      const more = new Database(path);
      more.run(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) INSERT INTO objects " +
          "SELECT type, 'z' || i, json_set(data, '$.openerText', printf('%.4000c', 'x')), version, cause, time FROM objects, n WHERE type = 'task' AND id = 'old'",
      );
      more.close();
      const before = dump(path);
      const child = Bun.spawn({
        cmd: [process.execPath, join(import.meta.dir, "../fixtures/store-move-child.ts"), root, stage],
        stdout: "ignore",
        stderr: "inherit",
      });
      try {
        await waitForFile(join(root, "reached"));
      } finally {
        child.kill("SIGKILL");
        await child.exited;
      }
      expect(statSync(`${path}-wal`).size).toBeGreaterThan(500_000);
      expect(dump(path)).toEqual(before);
      const store = openStore({ path });
      const tasks = readTasks(store);
      expect(JSON.parse(JSON.stringify(tasks.filter((task) => !task.id.startsWith("z"))))).toEqual(EXPECTED);
      expect(tasks.filter((task) => task.openerText?.length === 4000)).toHaveLength(200);
      store.close();
      expect(dump(path).version).toBe(5);
    });
  }
});
