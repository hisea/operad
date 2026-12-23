/**
 * The one index of the tasks: it says what a scan of all tasks says, a round and
 * the reads around it look at no more tasks as ended ones pile up, and it is
 * never ahead of or behind the store.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { HANDLERS, type HandlerInput, type ResourcesOptions } from "../../src/connection/resources.ts";
import { openStore, openTasks, type Store, type Task, type Tasks } from "../../src/index.ts";
import { compareOpened } from "../../src/tasks/links.ts";
import { TASK_OBJECT_TYPE, readTask, saveTask, saveTasks, taskMap } from "../../src/tasks/persistence.ts";
import { isScheduled } from "../../src/tasks/scheduled.ts";
import { TaskIndex } from "../../src/tasks/task-index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { taskRecord } from "./task-record-fixture.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;
const HOUR = 3_600_000;

function setup(store: Store): Tasks {
  let next = 1;
  return openTasks({
    store,
    clock: () => 1_000,
    newId: () => `t${next++}`,
    projectSettings: { defaultQueue: "q", queues: { q: { agents: ["fake"], places: 2 } }, checks: [] },
    queuePlaces: { q: 2 },
    agents: { agents: { fake: { wallTimeSecs: 60, stallSecs: 10 } } },
    checks: { run: () => ({ passed: true }) },
    merge: { merge: () => ({ ok: true }) },
  });
}

async function storeAt(): Promise<{ store: Store; path: string }> {
  const path = join(await tempRoot(), "store.sqlite");
  return { store: openStore({ path }), path };
}

const open = (tasks: Tasks, rules: Parameters<Tasks["open"]>[0]["rules"] = {}): Task =>
  tasks.open({ owner: PROJECT, opener: OPENER, message: "do the work", rules }, { confirmed: true });

const ids = (tasks: Iterable<Task>): string[] => [...tasks].map((task) => task.id);

function seeded(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

function madeUp(random: (below: number) => number, id: string): Task {
  const other = (): string => `t${random(30)}`;
  const states = ["queued", "working", "pending", "done", "closed"] as const;
  const task = taskRecord({ id, state: states[random(states.length)] ?? "done" });
  return {
    ...task,
    createdAt: random(5),
    createdOrder: random(3) === 0 ? undefined : random(40),
    owner: random(2) === 0 ? PROJECT : { type: "bot", id: "b" },
    opener: random(3) === 0 ? { type: "session", id: other() } : task.opener,
    rules: {
      ...task.rules,
      after: random(4) === 0 ? [other(), other()] : [],
      ...(random(5) === 0 ? { start: { kind: "repeat" as const, everyMs: HOUR } } : {}),
    },
    ...(random(2) === 0 ? { seriesId: `s${random(3)}` } : {}),
    ...(random(6) === 0 ? { lastRunId: other() } : {}),
    ...(random(6) === 0 ? { treeOf: other() } : {}),
    ...(random(6) === 0 ? { review: { of: other(), commit: "c" } } : {}),
  };
}

describe("the index against a scan of all tasks", () => {
  test("after each of many changes it says what a scan says", () => {
    const random = seeded(7);
    for (let round = 0; round < 40; round += 1) {
      const index = new TaskIndex();
      const all = new Map<string, Task>();
      for (let change = 0; change < 120; change += 1) {
        const id = `t${random(25)}`;
        if (random(4) === 0) {
          all.delete(id);
          index.set(id, undefined);
        } else {
          const task = madeUp(random, id);
          all.set(id, task);
          index.set(id, task);
        }
        const sorted = [...all.values()].sort((left, right) => (left.id < right.id ? -1 : 1));
        const name = `t${random(25)}`;
        const series = `s${random(3)}`;
        const runs = sorted.filter((task) => task.seriesId === series);
        expect(ids(index.values())).toEqual(ids(sorted));
        expect(ids(index.inState("working"))).toEqual(ids(sorted.filter((task) => task.state === "working")));
        expect(ids(index.ofOwner(PROJECT))).toEqual(ids(sorted.filter((task) => task.owner.type === "project")));
        for (const state of ["queued", "working", "done", "closed"] as const) {
          expect(ids(index.among(state, PROJECT))).toEqual(
            ids(sorted.filter((task) => task.state === state && task.owner.type === "project")),
          );
        }
        expect(ids(index.runsOf(series))).toEqual(ids(runs));
        expect(index.hasWorkingRun(series)).toBe(runs.some((task) => task.state !== "done" && task.state !== "closed"));
        const newest = [...runs].sort(compareOpened).at(-1);
        const latest = index.latestRun(series);
        expect(latest === undefined || newest === undefined ? latest : compareOpened(latest, newest)).toBe(
          newest === undefined ? undefined : 0,
        );
        expect(ids(index.namersOf(name))).toEqual(
          ids(
            sorted.filter((task) =>
              [...task.rules.after, task.review?.of, task.treeOf, task.opener.id, task.lastRunId].includes(name),
            ),
          ),
        );
        expect(ids(index.scheduled())).toEqual(ids(sorted.filter(isScheduled)));
        expect(index.maxCreatedOrder()).toBe(Math.max(0, ...sorted.map((task) => task.createdOrder ?? 0)));
      }
    }
  });
});

/** Counts the reads of a field of every task stored now, through the one object the module holds of each. */
function countReads(store: Store): () => number {
  let reads = 0;
  for (const task of taskMap(store).values()) {
    for (const key of Object.keys(task)) {
      const value: unknown = Reflect.get(task, key);
      Object.defineProperty(task, key, {
        enumerable: true,
        get: () => {
          reads += 1;
          return value;
        },
      });
    }
  }
  return () => reads;
}

/**
 * A repeating task with a run that works, so that nothing is due and no run
 * opens, and this many ended tasks beside it.
 */
async function used(ended: number): Promise<{ store: Store; tasks: Tasks; template: Task }> {
  const { store } = await storeAt();
  const tasks = setup(store);
  for (let at = 0; at < ended; at += 1) tasks.close(open(tasks).id);
  const template = open(tasks, { start: { kind: "repeat", everyMs: HOUR } });
  tasks.runNow(template.id);
  tasks.tick();
  return { store, tasks, template };
}

// What the server answers for one of its operations: the list in it.
async function answered(
  { store, tasks }: { store: Store; tasks: Tasks },
  operation: "readInbox" | "listScheduled" | "listScheduledRuns",
  params: Record<string, string>,
): Promise<unknown> {
  const options = {
    store,
    projects: [{ id: PROJECT.id, projects: { tasks } }],
    chats: { openQuestions: () => Promise.resolve(new Map()) },
  } as unknown as ResourcesOptions;
  const input = { params, query: new URLSearchParams() } as unknown as HandlerInput;
  const answer = (await HANDLERS[operation]?.(input, options)) as Record<string, unknown>;
  return Object.values(answer)[0];
}

describe("what is read grows with what is asked for, not with the ended tasks", () => {
  const ASKED: readonly (readonly [string, (made: { store: Store; tasks: Tasks; template: Task }) => void | Promise<void>])[] = [
    ["a scheduling round with nothing due", ({ tasks }) => void tasks.tick()],
    ["the list of scheduled tasks", async (made) => {
      expect(await answered(made, "listScheduled", {})).toHaveLength(1);
    }],
    ["the runs of a scheduled task", async (made) => {
      expect(await answered(made, "listScheduledRuns", { task: made.template.id })).toHaveLength(1);
    }],
    ["the tasks of one state", ({ tasks }) => void tasks.list({ state: "working" })],
    ["opening a task and ending it", ({ tasks }) => void tasks.close(open(tasks).id)],
    ["the places a queue has in use", ({ tasks }) => void tasks.queuePlacesUsed("q")],
    ["the inbox", async (made) => {
      expect(await answered(made, "readInbox", {})).toEqual([]);
    }],
  ];

  test("the count sees each read of a task that was stored", async () => {
    const made = await used(3);
    const count = countReads(made.store);
    for (const task of made.tasks.list({ state: "closed" })) expect(task.title).toBeUndefined();
    expect(count()).toBeGreaterThanOrEqual(3);
    made.store.close();
  });

  test.each(ASKED)("%s", async (_name, ask) => {
    const reads = async (ended: number): Promise<number> => {
      const made = await used(ended);
      const count = countReads(made.store);
      await ask(made);
      const read = count();
      made.store.close();
      return read;
    };
    const few = await reads(20);
    // Ten times the ended tasks: not one read more.
    expect(await reads(200)).toBe(few);
  });

  test("a change is read from the store without the tasks that did not change", async () => {
    const asked = async (count: number): Promise<number> => {
      const { store, path } = await storeAt();
      const tasks = setup(store);
      const first = open(tasks);
      for (let at = 1; at < count; at += 1) open(tasks);
      const queries: string[] = [];
      const reader = openStore({ path, onQuery: (sql) => queries.push(sql) });
      taskMap(reader);
      queries.length = 0;
      tasks.close(first.id);
      expect(readTask(reader, first.id)?.state).toBe("closed");
      // Never the versions of every row, nor every row.
      expect(queries.filter((sql) => sql.includes("SELECT id, version"))).toEqual([]);
      reader.close();
      store.close();
      return queries.length;
    };
    expect(await asked(100)).toBe(await asked(5));
  });
});

describe("the index is never ahead of or behind the store", () => {
  test("a removed task leaves it, also when another process removed it", async () => {
    const { store, path } = await storeAt();
    const tasks = setup(store);
    const first = open(tasks);
    const after = open(tasks, { after: [first.id] });
    expect(ids(taskMap(store).namersOf(first.id))).toEqual([after.id]);
    const other = openStore({ path });
    other.purge([{ type: TASK_OBJECT_TYPE, id: after.id }], "test:purge");
    expect(taskMap(store).get(after.id)).toBeUndefined();
    expect(taskMap(store).namersOf(first.id)).toEqual([]);
    expect(ids(taskMap(store).inState("queued"))).toEqual([first.id]);
    other.close();
    store.close();
  });

  test("a write that fails leaves it as it was", async () => {
    const { store } = await storeAt();
    const tasks = setup(store);
    const task = open(tasks);
    const before = taskMap(store).get(task.id);
    const failing: Store = Object.assign(Object.create(store) as Store, {
      putMany: () => {
        throw new Error("the disk is full");
      },
    });
    expect(() => saveTasks(failing, [{ ...task, title: "new" }], "test:fails")).toThrow("the disk is full");
    expect(taskMap(store).get(task.id)).toEqual(before as Task);
    store.close();
  });

  test("a read that fails half way takes none of the change", async () => {
    const { store, path } = await storeAt();
    const tasks = setup(store);
    const [one, two] = [open(tasks), open(tasks)];
    let fail = false;
    const flaky: Store = Object.assign(Object.create(store) as Store, {
      get: (type: string, id: string) => {
        if (fail && id === two.id) throw new Error("the read failed");
        return store.get(type, id);
      },
    });
    taskMap(flaky);
    const other = openStore({ path });
    setup(other);
    const stored = [one, two].map((task) => ({ ...task, title: "new" }));
    saveTasks(other, stored, "test:both");
    fail = true;
    expect(() => taskMap(flaky)).toThrow("the read failed");
    fail = false;
    // Both or neither: after the failure neither was taken, and the next read takes both.
    expect([...taskMap(flaky).values()].map((task) => task.title)).toEqual(["new", "new"]);
    other.close();
    store.close();
  });

  test("a task saved while its own write is told of is not put back to the older one", async () => {
    const { store } = await storeAt();
    const tasks = setup(store);
    const task = open(tasks);
    let done = false;
    const stop = store.watch((fact) => {
      if (done || fact.object?.id !== task.id || fact.object.type !== TASK_OBJECT_TYPE) return;
      done = true;
      const current = readTask(store, task.id);
      if (current !== undefined) saveTask(store, { ...current, title: "second" }, "test:second");
      // Read before the outer write returns, so no later change would correct an older row.
      taskMap(store);
    });
    saveTask(store, { ...task, title: "first" }, "test:first");
    stop();
    expect(taskMap(store).get(task.id)?.title).toBe("second");
    store.close();
  });

  test("after a process is killed it is built from what the store holds", async () => {
    const { store, path } = await storeAt();
    const tasks = setup(store);
    const task = open(tasks);
    taskMap(store);
    const index = join(import.meta.dir, "../../src/index.ts");
    const script = [
      `import { openStore } from ${JSON.stringify(index)};`,
      `const store = openStore({ path: ${JSON.stringify(path)} });`,
      `const row = store.get("task", ${JSON.stringify(task.id)});`,
      `store.put("task", "t-child", { ...row.data, title: "from the child" }, "test:child");`,
      `process.stdout.write("stored\\n");`,
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const child = Bun.spawn({ cmd: [process.execPath, "-e", script], stdout: "pipe", stderr: "inherit" });
    try {
      const reader = child.stdout.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("stored");
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
    expect(taskMap(store).get("t-child")?.title).toBe("from the child");
    const again = openStore({ path });
    expect(ids(taskMap(again).values())).toEqual(ids(taskMap(store).values()));
    expect(ids(taskMap(again).inState("queued"))).toEqual(ids(taskMap(store).inState("queued")));
    again.close();
    store.close();
  });
});
