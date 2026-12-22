import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  openStore,
  openTasks,
  type Task,
  type Tasks,
  type TasksOptions,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;

interface Fixture {
  readonly tasks: Tasks;
  readonly store: ReturnType<typeof openStore>;
  readonly now: { value: number };
}

async function setup(options: Partial<TasksOptions> = {}): Promise<Fixture> {
  const path = join(await tempRoot(), "repeats.sqlite");
  const store = openStore({ path });
  const now = { value: 1_000 };
  let next = 1;
  const tasks = openTasks({
    store,
    clock: () => now.value,
    newId: () => `t${next++}`,
    projectSettings: {
      defaultQueue: "default",
      queues: { default: { agents: ["fake"], places: 100 } },
    },
    agents: {
      agents: { fake: { sessions: 100, wallTimeSecs: 100, stallSecs: 10 } },
    },
    ...options,
  });
  return { tasks, store, now };
}

function openRepeat(tasks: Tasks, id: string): Task {
  return tasks.open({
    id,
    owner: PROJECT,
    opener: OPENER,
    message: "run the report",
    rules: {
      queue: "default",
      checks: ["check"],
      doneBy: "checks",
      start: { kind: "repeat", everyMs: 1_000, from: 1_000 },
    },
  });
}

describe("a repeating task opens a new task at each of its times", () => {
  test("does not run until a person confirms it once, then opens and starts a run from the same rules", async () => {
    const { tasks, store, now } = await setup();
    try {
      const template = openRepeat(tasks, "report");
      expect(template.confirmed).toBe(false);
      expect(template.reason).toBe("waiting for confirmation");

      const before = tasks.tick();
      expect(before.opened).toEqual([]);
      expect(before.started).toEqual([]);
      expect(tasks.get("report")?.state).toBe("queued");
      expect(tasks.get("report")?.reason).toBe("waiting for confirmation");

      const confirmed = tasks.confirm("report");
      expect(confirmed.confirmed).toBe(true);
      const fired = tasks.tick();
      expect(fired.opened).toHaveLength(1);
      const run = fired.opened[0];
      expect(run).toBeDefined();
      if (run === undefined) return;
      expect(run.id).not.toBe("report");
      expect(run.state).toBe("working");
      expect(run.messages[0]?.text).toBe("run the report");
      expect(run.rules.queue).toBe("default");
      expect(run.rules.checks).toEqual(["check"]);
      expect(run.rules.doneBy).toBe("checks");
      expect(run.rules.start).toBeUndefined();
      expect(run.seriesId).toBe("report");
      expect(fired.started.map((task) => task.id)).toEqual([run.id]);
      expect(tasks.get("report")?.lastRunId).toBe(run.id);
      expect(tasks.get("report")?.repeatAfter).toBe(1_000);

      now.value = 1_500;
      expect(tasks.tick().opened).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("skips a time in one line while the previous run has not ended, and opens the next once it ended", async () => {
    const { tasks, store, now } = await setup();
    try {
      openRepeat(tasks, "report");
      tasks.confirmRepeat("report");
      const firstRun = tasks.tick().opened[0];
      if (firstRun === undefined) throw new Error("no first run");

      now.value = 2_000;
      const skippedTick = tasks.tick();
      expect(skippedTick.opened).toEqual([]);
      expect(skippedTick.skipped).toHaveLength(1);
      const skip = skippedTick.skipped[0];
      expect(skip?.taskId).toBe("report");
      expect(skip?.time).toBe(2_000);
      expect(skip?.line).toBe("skipped 1 times, next at 3000");
      expect(skip?.line.includes("\n")).toBe(false);
      expect(skippedTick.lines).toEqual([skip?.line ?? ""]);
      const template = tasks.get("report");
      expect(template?.lastSkip).toBe(skip?.line);
      expect(template?.messages.at(-1)?.text).toBe(skip?.line);
      expect(template?.repeatAfter).toBe(2_000);

      tasks.finishWork(firstRun.id);
      tasks.checkPassed(firstRun.id);
      expect(tasks.completeMerge(firstRun.id).state).toBe("done");

      now.value = 3_000;
      const nextTick = tasks.tick();
      expect(nextTick.opened).toHaveLength(1);
      const secondRun = nextTick.opened[0];
      expect(secondRun?.id).not.toBe(firstRun.id);
      expect(nextTick.skipped).toEqual([]);
      expect(tasks.get("report")?.lastRunId).toBe(secondRun?.id);
      expect(tasks.get("report")?.repeatAfter).toBe(3_000);
    } finally {
      store.close();
    }
  });

  test("a closed previous run counts as ended: the missed times are made up with one run, and skipped all together while it works", async () => {
    const { tasks, store, now } = await setup();
    try {
      openRepeat(tasks, "report");
      tasks.confirm("report");
      const first = tasks.tick().opened[0];
      if (first === undefined) throw new Error("no first run");
      tasks.close(first.id);

      now.value = 4_000;
      const tick = tasks.tick();
      // 2000, 3000 and 4000 were missed: one run makes them up.
      expect(tick.opened).toHaveLength(1);
      expect(tick.skipped).toEqual([]);
      expect(tasks.get("report")?.repeatAfter).toBe(4_000);

      // That run is still working at 5000, 6000 and 7000.
      now.value = 7_500;
      const later = tasks.tick();
      expect(later.opened).toEqual([]);
      expect(later.skipped).toHaveLength(1);
      expect(later.skipped[0]?.count).toBe(3);
      expect(later.skipped[0]?.time).toBe(7_000);
      expect(later.skipped[0]?.line).toBe("skipped 3 times, next at 8000");
      const template = tasks.get("report");
      expect(
        template?.messages.filter((message) => message.text.startsWith("skipped ")),
      ).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("confirmation before the first time keeps the first time, and confirmation after it starts at the next", async () => {
    const { tasks, store, now } = await setup();
    try {
      openRepeat(tasks, "early");
      tasks.confirm("early");
      expect(tasks.tick().opened).toHaveLength(1);

      now.value = 1_000;
      tasks.open({
        id: "late",
        owner: PROJECT,
        opener: OPENER,
        message: "late report",
        rules: {
          queue: "default",
          checks: ["check"],
          doneBy: "checks",
          start: { kind: "repeat", everyMs: 1_000, from: 500 },
        },
      });
      now.value = 1_250;
      tasks.confirm("late");
      expect(tasks.get("late")?.repeatAfter).toBe(500);
      now.value = 1_499;
      expect(tasks.fireRepeats().opened).toEqual([]);
      now.value = 1_500;
      const opened = tasks.fireRepeats().opened;
      expect(opened).toHaveLength(1);
      expect(opened[0]?.messages[0]?.text).toBe("late report");
    } finally {
      store.close();
    }
  });
});
