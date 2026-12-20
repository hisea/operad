import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { listScheduled, openStore, openTasks, type Tasks, type TaskOwner } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT: TaskOwner = { type: "project", id: "alpha" };
const OPENER = { type: "chat", id: "chat" } as const;
const iso = (text: string): number => Date.parse(text);

async function setup(startAt: string) {
  const store = openStore({ path: join(await tempRoot(), "once.sqlite") });
  const now = { value: iso(startAt) };
  let next = 1;
  const tasks: Tasks = openTasks({
    store,
    clock: () => now.value,
    newId: () => `t${next++}`,
    projectSettings: { defaultQueue: "default", queues: { default: { agents: ["fake"], places: 100 } } },
    agents: { agents: { fake: { sessions: 100, wallTimeSecs: 100, stallSecs: 10 } } },
  });
  const openOnce = (at: string) =>
    tasks.open(
      {
        id: "once",
        owner: PROJECT,
        opener: OPENER,
        message: "look",
        title: "Once",
        rules: { queue: "default", checks: [], doneBy: "accept", start: { kind: "at", at: iso(at) } },
      },
      { confirmed: true },
    );
  return { tasks, store, now, openOnce };
}

describe("a task that starts once is paused, let go on and given a new time", () => {
  test("paused, it does not start when its time comes", async () => {
    const { tasks, store, now, openOnce } = await setup("2026-03-02T08:00:00Z");
    try {
      openOnce("2026-03-02T09:00:00Z");
      const paused = tasks.pause("once");
      expect(paused.paused).toBe(true);
      expect(paused.reason).toBe("paused");
      const view = listScheduled(tasks.list())[0];
      expect(view?.paused).toBe(true);
      expect(view?.next).toBeUndefined();
      now.value = iso("2026-03-02T10:00:00Z");
      tasks.tick();
      expect(tasks.get("once")?.state).toBe("queued");
      expect(tasks.canStart("once").ok).toBe(false);
    } finally {
      store.close();
    }
  });

  test("going on before its time keeps the time, and it starts then", async () => {
    const { tasks, store, now, openOnce } = await setup("2026-03-02T08:00:00Z");
    try {
      openOnce("2026-03-02T09:00:00Z");
      tasks.pause("once");
      const resumed = tasks.resume("once");
      expect(resumed.paused).toBeUndefined();
      expect(listScheduled(tasks.list())[0]?.next).toBe(iso("2026-03-02T09:00:00Z"));
      now.value = iso("2026-03-02T08:30:00Z");
      tasks.tick();
      expect(tasks.get("once")?.state).toBe("queued");
      now.value = iso("2026-03-02T09:00:00Z");
      tasks.tick();
      expect(tasks.get("once")?.state).toBe("working");
    } finally {
      store.close();
    }
  });

  test("going on after its time has passed starts it once, at once", async () => {
    const { tasks, store, now, openOnce } = await setup("2026-03-02T08:00:00Z");
    try {
      openOnce("2026-03-02T09:00:00Z");
      tasks.pause("once");
      now.value = iso("2026-03-02T12:00:00Z");
      tasks.resume("once");
      tasks.startQueued();
      expect(tasks.get("once")?.state).toBe("working");
      expect(tasks.list().filter((task) => task.id === "once")).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("a new time replaces the old one", async () => {
    const { tasks, store, now, openOnce } = await setup("2026-03-02T08:00:00Z");
    try {
      openOnce("2026-03-02T09:00:00Z");
      const changed = tasks.reschedule("once", { kind: "at", at: iso("2026-03-02T15:00:00Z") });
      expect(changed.rules.start).toEqual({ kind: "at", at: iso("2026-03-02T15:00:00Z") });
      expect(listScheduled(tasks.list())[0]?.next).toBe(iso("2026-03-02T15:00:00Z"));
      now.value = iso("2026-03-02T09:30:00Z");
      tasks.tick();
      expect(tasks.get("once")?.state).toBe("queued");
      now.value = iso("2026-03-02T15:00:00Z");
      tasks.tick();
      expect(tasks.get("once")?.state).toBe("working");
    } finally {
      store.close();
    }
  });

  test("a task that starts once takes a new time, not a repeating rule; one that has started cannot be paused", async () => {
    const { tasks, store, now, openOnce } = await setup("2026-03-02T08:00:00Z");
    try {
      openOnce("2026-03-02T09:00:00Z");
      expect(() => tasks.reschedule("once", { kind: "repeat", everyMs: 60_000 })).toThrow("not a repeating rule");
      now.value = iso("2026-03-02T09:00:00Z");
      tasks.tick();
      expect(() => tasks.pause("once")).toThrow("not a scheduled task");
    } finally {
      store.close();
    }
  });
});
