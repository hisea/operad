/**
 * Schema 4 moves a task's messages out of the task: a store the previous
 * build wrote (`test/fixtures/store/v3-tasks.sql`, dumped from a store made
 * by the schema 3 code, with `v3-tasks.json` the tasks that code listed) keeps
 * every task and message, and doctor stays ok before and after.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runDoctor } from "../../src/cli/doctor.ts";
import {
  OBJECT_PUT_FACT,
  SCHEMA_VERSION,
  TASK_MESSAGE_OBJECT_TYPE,
  openStore,
  openTasks,
  type Store,
  type Tasks,
} from "../../src/index.ts";
import { readTask } from "../../src/tasks/persistence.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const FIXTURES = join(import.meta.dir, "../fixtures/store");

function oldStore(path: string): void {
  const database = new Database(path, { create: true });
  database.exec(readFileSync(join(FIXTURES, "v3-tasks.sql"), "utf8"));
  database.close();
}

function tasksOf(store: Store): Tasks {
  return openTasks({
    store,
    clock: () => 10_000,
    newId: () => "t-new",
    projectSettings: { defaultQueue: "q", queues: { q: { agents: ["fake"], places: 2 } }, checks: [] },
    queuePlaces: { q: 2 },
    agents: { agents: { fake: { wallTimeSecs: 60, stallSecs: 10 } } },
    checks: { run: () => ({ passed: true }) },
    merge: { merge: () => ({ ok: true }) },
  });
}

async function doctorLines(home: string): Promise<Map<string, { ok: boolean; detail: string }>> {
  const found = await runDoctor({
    home,
    port: 8766,
    service: { platform: "linux", label: "l", program: ["bun", "x"], home, port: 8766, path: "" },
    host: {
      platform: "linux",
      uid: 1,
      userHome: "/nowhere",
      run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
      write: () => undefined,
      remove: () => undefined, read: () => undefined, list: () => [],
      exists: () => false,
    },
    path: "",
    portFree: () => Promise.resolve(true),
  });
  return new Map(found.map((line) => [line.check, line]));
}

describe("schema 4 moves a task's messages out of the task", () => {
  test("a store the previous build wrote keeps every task and message", async () => {
    const home = await tempRoot();
    const path = join(home, "store.sqlite");
    oldStore(path);
    const expected: unknown = JSON.parse(readFileSync(join(FIXTURES, "v3-tasks.json"), "utf8"));

    const before = await doctorLines(home);
    expect(before.get("store")).toMatchObject({ ok: true, detail: `schema 3, the next serve moves it to ${SCHEMA_VERSION}` });
    expect(before.get("tasks")?.ok).toBe(true);

    const store = openStore({ path });
    const tasks = tasksOf(store);
    expect(JSON.parse(JSON.stringify(tasks.list()))).toEqual(expected);

    const raw = new Database(path, { readonly: true });
    expect(raw.query<{ version: number }, []>("SELECT version FROM schema_version").get()?.version).toBe(SCHEMA_VERSION);
    const taskRows = raw.query<{ id: string; data: string; version: number }, []>(
      "SELECT id, data, version FROM objects WHERE type = 'task' ORDER BY id",
    ).all();
    expect(taskRows.map((row) => [row.id, row.version])).toEqual([
      ["t1", 3],
      ["t2", 1],
      ["t3", 2],
    ]);
    for (const row of taskRows) expect(JSON.parse(row.data)).not.toHaveProperty("messages");
    const messageRows = raw
      .query<{ id: string; data: string }, [string]>("SELECT id, data FROM objects WHERE type = ? ORDER BY id")
      .all(TASK_MESSAGE_OBJECT_TYPE);
    expect(messageRows.map((row) => row.id)).toEqual([
      "t1/00000000",
      "t1/00000001",
      "t1/00000002",
      "t2/00000000",
      "t3/00000000",
    ]);
    expect(JSON.parse(messageRows[1]?.data ?? "null")).toEqual({
      text: 'a reply with ünïcödé and "quotes"',
      time: 2000,
      sender: { type: "person" },
    });
    // The fact log is history and stays as the previous build wrote it.
    expect(raw.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM facts").get()?.count).toBe(6);
    raw.close();

    const after = await doctorLines(home);
    expect(after.get("store")).toMatchObject({ ok: true, detail: `schema ${SCHEMA_VERSION}` });
    expect(after.get("tasks")).toMatchObject({ ok: true, detail: "2 open task(s) consistent" });

    const seq = store.lastSeq();
    tasks.reply("t1", "a fourth message");
    const written = store.readSync({ after: seq, kinds: [OBJECT_PUT_FACT] });
    expect(written.filter((fact) => fact.object?.type === TASK_MESSAGE_OBJECT_TYPE).map((fact) => fact.object?.id)).toEqual([
      "t1/00000003",
    ]);
    store.close();

    const reopened = openStore({ path });
    const again = tasksOf(reopened).get("t1");
    expect(again?.messages.map((message) => message.text)).toEqual([
      "first task: do the work",
      'a reply with ünïcödé and "quotes"',
      "a third message",
      "a fourth message",
    ]);
    reopened.close();
  });

  test("a task row whose messages are not a list is left for the reader, which refuses it as before", async () => {
    const home = await tempRoot();
    const path = join(home, "store.sqlite");
    oldStore(path);
    const database = new Database(path);
    database.run("UPDATE objects SET data = json_set(data, '$.messages', 'not a list') WHERE id = 't2'");
    database.close();
    const store = openStore({ path });
    const raw = new Database(path, { readonly: true });
    const data = raw.query<{ data: string }, []>("SELECT data FROM objects WHERE type = 'task' AND id = 't2'").get();
    raw.close();
    expect(JSON.parse(data?.data ?? "{}").messages).toBe("not a list");
    expect(readTask(store, "t1")?.messages).toHaveLength(3);
    expect(() => readTask(store, "t2")).toThrow("messages in the stored task are not an array");
    store.close();
  });
});
