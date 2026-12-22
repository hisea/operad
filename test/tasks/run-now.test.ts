import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore, openTasks, type Tasks } from "../../src/index.ts";
import { lastRunOf, runWorking } from "../../src/tasks/run-now.ts";
import { TaskIndex } from "../../src/tasks/task-index.ts";
import { scheduledRuns } from "../../src/tasks/scheduled.ts";
import type { Task } from "../../src/tasks/types.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;

async function setup(): Promise<{
  readonly tasks: Tasks;
  readonly store: ReturnType<typeof openStore>;
  readonly now: { value: number };
}> {
  const store = openStore({ path: join(await tempRoot(), "run-now.sqlite") });
  const now = { value: 1_000 };
  let next = 1;
  const tasks: Tasks = openTasks({
    store,
    clock: () => now.value,
    newId: () => `t${next++}`,
    projectSettings: { defaultQueue: "default", queues: { default: { agents: ["fake"], places: 100 } } },
    agents: { agents: { fake: { wallTimeSecs: 100, stallSecs: 10 } } },
  });
  tasks.open({
    id: "report",
    owner: PROJECT,
    opener: OPENER,
    message: "run the report",
    title: "Report",
    rules: {
      queue: "default",
      checks: ["check"],
      doneBy: "checks",
      start: { kind: "repeat", everyMs: 10_000, from: 1_000 },
    },
  });
  tasks.confirm("report");
  return { tasks, store, now };
}

describe("run now", () => {
  test("opens a task from the same rules at once, and the next time it is due does not move", async () => {
    const { tasks, store, now } = await setup();
    try {
      now.value = 3_000;
      const before = tasks.get("report");
      const run = tasks.runNow("report");
      expect(run.id).not.toBe("report");
      expect(run.seriesId).toBe("report");
      expect(run.state).toBe("queued");
      expect(run.messages[0]?.text).toBe("run the report");
      expect(run.title).toBe("Report");
      expect(run.rules.queue).toBe("default");
      expect(run.rules.checks).toEqual(["check"]);
      expect(run.rules.doneBy).toBe("checks");
      expect(run.rules.start).toBeUndefined();
      const after = tasks.get("report");
      expect(after?.lastRunId).toBe(run.id);
      expect(after?.repeatAfter).toBe(before?.repeatAfter);
      expect(after?.reason).toBe(before?.reason);
      expect(tasks.startQueued().map((task) => task.id)).toEqual([run.id]);
    } finally {
      store.close();
    }
  });

  test("is refused while the last run is still working, as a run at its time is skipped; it goes on once the run ended", async () => {
    const { tasks, store, now } = await setup();
    try {
      now.value = 2_000;
      const first = tasks.runNow("report");
      tasks.startQueued();
      expect(() => tasks.runNow("report")).toThrow("The last run is still working.");
      expect(tasks.list({ owner: PROJECT }).filter((task) => task.seriesId === "report")).toHaveLength(1);
      // A run at its time is skipped in the same case.
      now.value = 11_000;
      expect(tasks.tick().skipped).toHaveLength(1);
      tasks.finishWork(first.id);
      tasks.checkPassed(first.id);
      tasks.completeMerge(first.id);
      expect(tasks.runNow("report").id).not.toBe(first.id);
    } finally {
      store.close();
    }
  });

  test("a paused task may be run now, and stays paused with its next time where it was", async () => {
    const { tasks, store, now } = await setup();
    try {
      tasks.pause("report");
      now.value = 5_000;
      const before = tasks.get("report");
      const run = tasks.runNow("report");
      expect(run.seriesId).toBe("report");
      const after = tasks.get("report");
      expect(after?.paused).toBe(true);
      expect(after?.repeatAfter).toBe(before?.repeatAfter);
      expect(after?.reason).toBe("paused");
    } finally {
      store.close();
    }
  });

  test("is refused for a task a person has not confirmed, one that starts once, and one that is not scheduled", async () => {
    const { tasks, store } = await setup();
    try {
      tasks.open({
        id: "wait",
        owner: PROJECT,
        opener: OPENER,
        message: "x",
        rules: { queue: "default", checks: [], doneBy: "accept", start: { kind: "repeat", everyMs: 10_000 } },
      });
      expect(() => tasks.runNow("wait")).toThrow("waiting for confirmation");
      tasks.open({
        id: "once",
        owner: PROJECT,
        opener: OPENER,
        message: "x",
        rules: { queue: "default", checks: [], doneBy: "accept", start: { kind: "at", at: 50_000 } },
      });
      expect(() => tasks.runNow("once")).toThrow("not a repeating task");
      const plain = tasks.open({
        owner: PROJECT,
        opener: OPENER,
        message: "x",
        rules: { queue: "default", checks: [], doneBy: "accept" },
      });
      expect(() => tasks.runNow(plain.id)).toThrow("not a scheduled task");
    } finally {
      store.close();
    }
  });
});

describe("which run is the last one, and whether one works", () => {
  const template = { id: "s", lastRunId: "b" } as unknown as Task;
  // Only the fields the rule reads.
  const run = (id: string, createdAt: number, createdOrder: number | undefined, state: Task["state"]): Task =>
    ({ id, seriesId: "s", createdAt, createdOrder, state, updatedAt: createdAt, rules: { after: [] }, messages: [] }) as unknown as Task;
  for (const [name, runs, last, working] of [
    ["the clock was set back before the second run", [run("a", 1000, 1, "done"), run("b", 900, 2, "working")], "b", true],
    ["an older run works again though the last has ended", [run("a", 800, 1, "working"), run("b", 900, 2, "done")], "b", true],
    ["a run without the order is older than one with it", [run("a", 1000, undefined, "done"), run("b", 900, 5, "done")], "b", false],
    ["two runs without the order go by time", [run("b", 900, undefined, "done"), run("a", 1000, undefined, "done")], "a", false],
    ["two of one time without the order go by id", [run("b", 900, undefined, "done"), run("a", 900, undefined, "done")], "b", false],
  ] as const) {
    test(name, () => {
      const map = new TaskIndex(runs);
      expect(lastRunOf(template, map)?.id).toBe(last);
      expect(runWorking(template, map)).toBe(working);
      // The list of scheduled tasks agrees.
      expect(scheduledRuns(template, runs).runs[0]?.id).toBe(last);
    });
  }
});
