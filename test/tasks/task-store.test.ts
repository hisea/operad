/**
 * How tasks are kept in the store and read back: messages and long texts in
 * rows of their own, written only when new or changed, and one in-memory copy of the tasks
 * that reads the store again only when it changed.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  OBJECT_PUT_FACT,
  OBJECT_REMOVE_FACT,
  TASK_MESSAGE_OBJECT_TYPE,
  TASK_TEXT_OBJECT_TYPE,
  openStore,
  openTasks,
  type Store,
  type Task,
  type Tasks,
} from "../../src/index.ts";
import { TASK_OBJECT_TYPE, readTask, readTasks, saveTask } from "../../src/tasks/persistence.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;

async function setup(onQuery?: (sql: string) => void): Promise<{ store: Store; tasks: Tasks; path: string }> {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path, ...(onQuery === undefined ? {} : { onQuery }) });
  let next = 1;
  const tasks = openTasks({
    store,
    clock: () => 1_000,
    newId: () => `t${next++}`,
    projectSettings: { defaultQueue: "q", queues: { q: { agents: ["fake"], places: 2 } }, checks: [] },
    queuePlaces: { q: 2 },
    agents: { agents: { fake: { wallTimeSecs: 60, stallSecs: 10 } } },
    checks: { run: () => ({ passed: true }) },
    merge: { merge: () => ({ ok: true }) },
  });
  return { store, tasks, path };
}

function open(tasks: Tasks, message = "do the work"): Task {
  return tasks.open({ owner: PROJECT, opener: { type: "chat", id: "c1" }, message, rules: {} });
}

function writesOf(store: Store, type: string, after: number): string[] {
  return store
    .readSync({ after })
    .filter((fact) => fact.object?.type === type)
    .map((fact) => `${fact.kind === OBJECT_REMOVE_FACT ? "-" : "+"}${fact.object?.id ?? ""}`);
}

describe("a task's messages are rows of their own", () => {
  test("a reply writes the task and its new message, not the earlier ones", async () => {
    const { store, tasks } = await setup();
    const task = open(tasks);
    tasks.reply(task.id, "second");
    const seq = store.lastSeq();
    tasks.reply(task.id, "third");
    expect(writesOf(store, TASK_MESSAGE_OBJECT_TYPE, seq)).toEqual([`+${task.id}/00000002`]);
    const taskFacts = store.readSync({ after: seq, object: { type: TASK_OBJECT_TYPE, id: task.id } });
    expect(taskFacts.map((fact) => fact.kind)).toEqual([OBJECT_PUT_FACT]);
    expect(store.get(TASK_OBJECT_TYPE, task.id)?.data).not.toHaveProperty("messages");
    expect(tasks.get(task.id)?.messages.map((message) => message.text)).toEqual(["do the work", "second", "third"]);
    store.close();
  });

  test("a changed message rewrites that row only, and rows past the last message are deleted", async () => {
    const { store, tasks } = await setup();
    const task = open(tasks);
    tasks.reply(task.id, "second");
    tasks.reply(task.id, "third");
    const current = tasks.get(task.id);
    if (current === undefined) throw new Error("no task");
    const seq = store.lastSeq();
    const [first, second] = current.messages;
    if (first === undefined || second === undefined) throw new Error("no messages");
    saveTask(store, { ...current, messages: [first, { ...second, delivered: true }] }, "test:shorter");
    expect(writesOf(store, TASK_MESSAGE_OBJECT_TYPE, seq)).toEqual([`+${task.id}/00000001`, `-${task.id}/00000002`]);
    expect(readTask(store, task.id)?.messages).toEqual([first, { ...second, delivered: true }]);
    store.close();
  });

  test("a task stored again under an id that was removed does not take the old messages", async () => {
    const { store, tasks } = await setup();
    const task = open(tasks);
    tasks.reply(task.id, "second");
    const current = tasks.get(task.id);
    if (current === undefined) throw new Error("no task");
    store.remove(TASK_OBJECT_TYPE, task.id, "test:gone");
    expect(readTask(store, task.id)).toBeUndefined();
    const [first] = current.messages;
    if (first === undefined) throw new Error("no message");
    saveTask(store, { ...current, messages: [first] }, "test:again");
    expect(readTask(store, task.id)?.messages).toEqual([first]);
    store.close();
  });
});

describe("a task's long texts are rows of their own", () => {
  const FINDINGS = [{ severity: "minor", file: "a.ts", line: 1, summary: "s", fix: "f" }] as const;

  function texts(store: Store, after: number): string[] {
    return writesOf(store, TASK_TEXT_OBJECT_TYPE, after);
  }

  test("each is written with the task when it is new or changed, and not when another field changes", async () => {
    const { store, tasks, path } = await setup();
    const opened = tasks.open({ owner: PROJECT, opener: { type: "chat", id: "c1" }, message: "do it, by the brief", openerText: "do it", rules: {} });
    expect(texts(store, 0)).toEqual([`+${opened.id}/openerText`]);
    let seq = store.lastSeq();
    tasks.start(opened.id);
    expect(texts(store, seq)).toEqual([]);
    tasks.finishWork(opened.id, { result: "written" });
    expect(texts(store, seq)).toEqual([`+${opened.id}/result`]);
    const worked = tasks.get(opened.id);
    if (worked === undefined) throw new Error("no task");
    seq = store.lastSeq();
    saveTask(store, { ...worked, findings: FINDINGS }, "test:findings");
    expect(texts(store, seq)).toEqual([`+${opened.id}/findings`]);
    for (const field of ["openerText", "result", "findings"]) {
      expect(store.get(TASK_OBJECT_TYPE, opened.id)?.data).not.toHaveProperty(field);
    }
    const elsewhere = openStore({ path });
    expect(readTask(elsewhere, opened.id)).toEqual({ ...worked, findings: FINDINGS });
    expect(readTask(elsewhere, opened.id)?.openerText).toBe("do it");
    elsewhere.close();
    store.close();
  });

  test("a text the task no longer has is removed, also from what is read again", async () => {
    const { store, tasks, path } = await setup();
    const task = open(tasks);
    saveTask(store, { ...task, result: "first" }, "test");
    const seq = store.lastSeq();
    saveTask(store, task, "test");
    expect(texts(store, seq)).toEqual([`-${task.id}/result`]);
    expect(readTask(store, task.id)).toEqual(task);
    const elsewhere = openStore({ path });
    expect(readTask(elsewhere, task.id)).toEqual(task);
    elsewhere.close();
    store.close();
  });

  test("a task and its texts are stored in one write: a refused one stores neither", async () => {
    const { store, tasks } = await setup();
    const task = open(tasks);
    const seq = store.lastSeq();
    // The task's own row, the last of the write, is refused: its time is no JSON number.
    expect(() => saveTask(store, { ...task, result: "new", createdAt: Number.NaN }, "test")).toThrow();
    expect(store.lastSeq()).toBe(seq);
    const puts: string[][] = [];
    const putMany = store.putMany.bind(store);
    store.putMany = (writes, cause) => {
      puts.push(writes.map((write) => write.type));
      return putMany(writes, cause);
    };
    saveTask(store, { ...task, result: "new" }, "test");
    expect(puts).toEqual([[TASK_TEXT_OBJECT_TYPE, TASK_OBJECT_TYPE]]);
    store.close();
  });
});

describe("one in-memory copy of the tasks", () => {
  test("reading again with nothing changed reads no rows", async () => {
    const queries: string[] = [];
    const { store, tasks } = await setup((sql) => queries.push(sql));
    const task = open(tasks);
    open(tasks, "another");
    tasks.reply(task.id, "second");
    tasks.list();
    queries.length = 0;
    for (let round = 0; round < 5; round += 1) {
      expect(tasks.list()).toHaveLength(2);
      expect(tasks.get(task.id)?.messages).toHaveLength(2);
      expect(readTasks(store, { state: "queued" })).toHaveLength(2);
    }
    expect(queries).toEqual([]);
    store.close();
  });

  test("the first read of a store reads its rows at once, with no look at their versions before", async () => {
    const { store, tasks, path } = await setup();
    open(tasks);
    open(tasks, "another");
    store.close();
    const queries: string[] = [];
    const again = openStore({ path, onQuery: (sql) => queries.push(sql) });
    expect(readTasks(again)).toHaveLength(2);
    // The task rows, their messages and their long texts.
    expect(queries).toHaveLength(3);
    again.close();
  });

  test("after a write only the changed task is read again", async () => {
    const queries: string[] = [];
    const { store, tasks } = await setup((sql) => queries.push(sql));
    const task = open(tasks);
    const other = open(tasks, "another");
    tasks.list();
    store.put(TASK_OBJECT_TYPE, other.id, { ...store.get(TASK_OBJECT_TYPE, other.id)?.data, title: "renamed" }, "test");
    queries.length = 0;
    expect(tasks.get(other.id)?.title).toBe("renamed");
    expect(tasks.get(task.id)?.title).toBeUndefined();
    const rowReads = queries.filter((sql) => sql.startsWith("SELECT type, id, data"));
    // The one changed task row, then its message rows and its long texts.
    expect(rowReads).toHaveLength(3);
    store.close();
  });

  test("a write by another connection is seen at the next read", async () => {
    const { store, tasks, path } = await setup();
    const task = open(tasks);
    expect(tasks.list().map((found) => found.id)).toEqual([task.id]);
    const elsewhere = openStore({ path });
    const stored = readTask(elsewhere, task.id);
    if (stored === undefined) throw new Error("no task");
    saveTask(elsewhere, { ...stored, title: "from elsewhere", result: "theirs", messages: [...stored.messages, { text: "more", time: 2 }] }, "test");
    saveTask(elsewhere, { ...stored, id: "t-elsewhere" }, "test");
    elsewhere.close();
    expect(tasks.get(task.id)?.title).toBe("from elsewhere");
    expect(tasks.get(task.id)?.result).toBe("theirs");
    expect(tasks.get(task.id)?.messages.map((message) => message.text)).toEqual(["do the work", "more"]);
    expect(tasks.list().map((found) => found.id)).toEqual(["t-elsewhere", task.id]);
    store.remove(TASK_OBJECT_TYPE, "t-elsewhere", "test");
    expect(tasks.list().map((found) => found.id)).toEqual([task.id]);
    store.close();
  });

  test("a reason stored in its old words is read in today's", async () => {
    const { store, tasks } = await setup();
    const task = open(tasks);
    saveTask(store, { ...task, reason: "review gave no findings" }, "test:old-reason");
    expect(tasks.get(task.id)?.reason).toBe("the review's answer could not be read");
    store.close();
  });

  test("tasks are listed in id order and filtered by their stored fields", async () => {
    const { store, tasks } = await setup();
    const ids = ["b", "a", "c"].map((id) =>
      tasks.open({ id, owner: PROJECT, opener: { type: "chat", id: id === "c" ? "c2" : "c1" }, message: id, rules: {} }).id,
    );
    expect(ids).toEqual(["b", "a", "c"]);
    expect(tasks.list().map((task) => task.id)).toEqual(["a", "b", "c"]);
    expect(tasks.list({ opener: { type: "chat", id: "c1" } }).map((task) => task.id)).toEqual(["a", "b"]);
    store.close();
  });
});
