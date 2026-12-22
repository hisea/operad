// Which tasks hold a place of their queue at their check (ADR 0002 D8).
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore, openTasks, type ProjectSettings, type Task, type Tasks } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const WAITS = 'waiting for a place in queue "default"';

const PLACED: ProjectSettings = {
  defaultQueue: "default",
  queues: {
    default: { agents: ["fake"], places: 1 },
    checks: { agents: [], places: 1 },
    linux: { agents: [], places: 1 },
  },
  checks: ["check"],
  checksQueue: "checks",
};

const UNBOUNDED: ProjectSettings = { ...PLACED, checksQueue: undefined };

async function setup(settings: ProjectSettings) {
  const store = openStore({ path: join(await tempRoot(), "store.sqlite") });
  const now = { value: 1_000 };
  const make = (projectSettings: ProjectSettings): Tasks =>
    openTasks({
      store,
      clock: () => now.value,
      projectSettings,
      agents: { agents: { fake: { sessions: 1, wallTimeSecs: 100, stallSecs: 10 } } },
      // A check that runs until it is stopped.
      checks: {
        run: (_task, signal) =>
          new Promise((resolve) => signal?.addEventListener("abort", () => resolve({ passed: false }), { once: true })),
      },
    });
  return { store, now, tasks: make(settings), reopen: make };
}

function open(tasks: Tasks, id: string, rules: Partial<Parameters<Tasks["open"]>[0]["rules"]> = {}): Task {
  return tasks.open({
    id,
    owner: { type: "project", id: "p1" },
    opener: { type: "chat", id: "c1" },
    message: `do ${id}`,
    rules: { queue: "default", checks: ["check"], doneBy: "accept", ...rules },
  });
}

/** The task's round ends, so it is at its check. */
function toCheck(tasks: Tasks, id: string): Task {
  tasks.start(id);
  return tasks.finishWork(id);
}

describe("the place of a task at its check", () => {
  test("is kept when a check command has no place of its own", async () => {
    const { tasks, store } = await setup(UNBOUNDED);
    try {
      open(tasks, "a");
      open(tasks, "b");
      expect(toCheck(tasks, "a").checkUnplaced).toBeUndefined();
      expect(tasks.queuePlacesUsed("default")).toBe(1);
      expect(tasks.canStart("b")).toMatchObject({ ok: false, blockedBy: "queue" });
      // Its failure goes straight back to work, in the place it kept.
      expect(tasks.checkFailed("a", "red")).toMatchObject({ state: "working", step: "work", agent: "fake" });
    } finally {
      store.close();
    }
  });

  test("is given up when every check entry names a queue, and kept when one does not", async () => {
    const own = { run: "check", queue: "linux" };
    const { tasks, store } = await setup({ ...UNBOUNDED, checks: [own, "other"] });
    try {
      open(tasks, "a", { checks: ["check"] });
      expect(toCheck(tasks, "a").checkUnplaced).toBe(true);
      expect(tasks.queuePlacesUsed("default")).toBe(0);
      open(tasks, "b", { checks: ["check", "other"] });
      expect(toCheck(tasks, "b").checkUnplaced).toBeUndefined();
      expect(tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a task that goes back to work goes before one that has not started, unless that one was moved to the front", async () => {
    const { tasks, store, now } = await setup(PLACED);
    try {
      open(tasks, "early", { start: { kind: "at", at: 5_000 } });
      open(tasks, "front", { start: { kind: "at", at: 5_000 } });
      now.value = 2_000;
      open(tasks, "late");
      toCheck(tasks, "late");
      expect(tasks.checkFailed("late", "red")).toMatchObject({ state: "queued", reason: WAITS });
      now.value = 5_000;
      expect(tasks.startNext("default")?.id).toBe("late");
      tasks.finishWork("late");
      tasks.moveToFront("front");
      tasks.reply("late", "again");
      expect(tasks.startNext("default")?.id).toBe("front");
      tasks.finishWork("front");
      expect(tasks.startNext("default")?.id).toBe("late");
    } finally {
      store.close();
    }
  });

  test("a message while the check runs stops it and the task waits for a place", async () => {
    const { tasks, store } = await setup(PLACED);
    try {
      open(tasks, "a");
      open(tasks, "b");
      toCheck(tasks, "a");
      tasks.start("b");
      const running = tasks.runChecks("a");
      expect(tasks.reply("a", "also this")).toMatchObject({ state: "queued", reason: WAITS });
      await running;
      expect(tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      store.close();
    }
  });

  test("checks run again take no place, though the queue is full", async () => {
    const { tasks, store } = await setup(PLACED);
    try {
      open(tasks, "a");
      open(tasks, "b");
      toCheck(tasks, "a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      tasks.start("b");
      expect(tasks.recheck("a")).toMatchObject({ state: "working", step: "check", checkUnplaced: true });
      expect(tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      store.close();
    }
  });

  test("changed checks that need a place wait for one", async () => {
    const { tasks, store } = await setup({ ...UNBOUNDED, checks: [{ run: "check", queue: "linux" }] });
    try {
      open(tasks, "a");
      open(tasks, "b");
      toCheck(tasks, "a");
      tasks.start("b");
      const changed = tasks.updateRules("a", { checks: ["unqueued"] });
      expect(changed).toMatchObject({ state: "queued", step: "check" });
      expect(tasks.queuePlacesUsed("default")).toBe(1);
      tasks.close("b");
      expect(tasks.startNext("default")).toMatchObject({ id: "a", step: "check" });
      expect(tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a task stored holding its place at its check gives it up when the check starts again", async () => {
    const { tasks, store, reopen } = await setup(UNBOUNDED);
    try {
      open(tasks, "a");
      open(tasks, "b");
      toCheck(tasks, "a");
      const restarted = reopen(PLACED);
      expect(restarted.queuePlacesUsed("default")).toBe(1);
      const running = restarted.runChecks("a");
      expect(restarted.queuePlacesUsed("default")).toBe(0);
      expect(restarted.start("b")).toMatchObject({ state: "working", agent: "fake" });
      restarted.stopActive();
      await running;
    } finally {
      store.close();
    }
  });
});
