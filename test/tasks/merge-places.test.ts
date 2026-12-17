import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentLimiter,
  openStore,
  openTasks,
  type AgentsSettings,
  type MergeRunResult,
  type ProjectSettings,
  type Task,
  type TaskMerger,
  type Tasks,
  type TasksOptions,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;

function queueSettings(places = 1): ProjectSettings {
  return { defaultQueue: "q", queues: { q: { agents: ["fake"], places } } };
}

function agentSettings(sessions = 1): AgentsSettings {
  return {
    agents: {
      fake: { sessions, wallTimeSecs: 100, stallSecs: 10 },
    },
  };
}

interface Fixture {
  readonly tasks: Tasks;
  readonly store: ReturnType<typeof openStore>;
  readonly limiter: AgentLimiter;
  readonly now: { value: number };
}

async function setup(options: Partial<TasksOptions> = {}): Promise<Fixture> {
  const path = join(await tempRoot(), "merge-places.sqlite");
  const store = openStore({ path });
  const now = { value: 1_000 };
  const settings = agentSettings();
  const limiter = new AgentLimiter({ settings });
  let next = 1;
  const tasks = openTasks({
    store,
    clock: () => now.value,
    newId: () => `t${next++}`,
    projectSettings: queueSettings(),
    agentLimiter: limiter,
    agentsSettings: settings,
    ...options,
  });
  return { tasks, store, limiter, now };
}

function openTask(
  tasks: Tasks,
  id: string,
  rules: Partial<Parameters<Tasks["open"]>[0]["rules"]> = {},
): Task {
  return tasks.open({
    id,
    owner: PROJECT,
    opener: OPENER,
    message: `do ${id}`,
    rules: {
      queue: "q",
      checks: ["check"],
      doneBy: "accept",
      ...rules,
    },
  });
}

function driveToPending(tasks: Tasks, id: string): Task {
  tasks.start(id);
  tasks.finishWork(id);
  const checked = tasks.checkPassed(id);
  expect(checked.state).toBe("pending");
  return checked;
}

describe("a task's merge takes no queue place or agent", () => {
  test("with every place of the queue taken by working tasks, an accepted task merges at once", async () => {
    const merger: TaskMerger = { merge: () => ({ ok: true }) };
    const { tasks, store, limiter } = await setup({ merge: merger });
    try {
      openTask(tasks, "a");
      openTask(tasks, "b");
      driveToPending(tasks, "b");

      tasks.start("a");
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      expect(limiter.used("fake")).toBe(1);

      const accepted = tasks.accept("b", "person");
      expect(accepted.state).toBe("working");
      expect(accepted.step).toBe("merge");
      expect(accepted.agent).toBeUndefined();
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      expect(limiter.used("fake")).toBe(1);

      const done = await tasks.runMerge("b");
      expect(done.state).toBe("done");
      expect(done.merged).toBe(1);
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      expect(limiter.used("fake")).toBe(1);
      expect(tasks.get("a")?.state).toBe("working");
    } finally {
      store.close();
    }
  });

  test("two accepted tasks of one project merge one after the other", async () => {
    let active = 0;
    let mostActive = 0;
    const started: string[] = [];
    const releases = new Map<string, (result: MergeRunResult) => void>();
    const merger: TaskMerger = {
      merge(task) {
        started.push(task.id);
        active += 1;
        mostActive = Math.max(mostActive, active);
        return new Promise<MergeRunResult>((resolve) => {
          releases.set(task.id, (result) => {
            active -= 1;
            resolve(result);
          });
        });
      },
    };
    const { tasks, store } = await setup({ merge: merger });
    try {
      openTask(tasks, "a");
      openTask(tasks, "b");
      driveToPending(tasks, "a");
      driveToPending(tasks, "b");

      const first = tasks.accept("a", "person");
      expect(first.state).toBe("working");
      expect(first.step).toBe("merge");
      const second = tasks.accept("b", "person");
      expect(second.state).toBe("queued");
      expect(second.reason).toBe("waiting to merge");

      const firstMerge = tasks.runMerge("a");
      expect(releases.has("a")).toBe(true);
      expect(started).toEqual(["a"]);
      expect(tasks.tick().started).toEqual([]);
      expect(tasks.get("b")?.state).toBe("queued");

      releases.get("a")?.({ ok: true });
      expect((await firstMerge).state).toBe("done");

      const restarted = tasks.tick();
      expect(restarted.started.map((task) => task.id)).toEqual(["b"]);
      expect(tasks.get("b")?.step).toBe("merge");
      const secondMerge = tasks.runMerge("b");
      expect(releases.has("b")).toBe(true);
      expect(started).toEqual(["a", "b"]);
      releases.get("b")?.({ ok: true });
      expect((await secondMerge).state).toBe("done");

      expect(mostActive).toBe(1);
      expect(tasks.get("a")?.state).toBe("done");
      expect(tasks.get("b")?.state).toBe("done");
    } finally {
      store.close();
    }
  });

  test("the queued reason of a task waiting to merge names the merge, not the queue", async () => {
    let release: ((result: MergeRunResult) => void) | undefined;
    const merger: TaskMerger = {
      merge: () =>
        new Promise<MergeRunResult>((resolve) => {
          release = resolve;
        }),
    };
    const { tasks, store } = await setup({ merge: merger });
    try {
      openTask(tasks, "working");
      openTask(tasks, "first");
      openTask(tasks, "second");
      driveToPending(tasks, "first");
      driveToPending(tasks, "second");

      tasks.start("working");
      const merging = tasks.accept("first", "person");
      expect(merging.step).toBe("merge");
      const waiting = tasks.accept("second", "person");
      expect(waiting.state).toBe("queued");
      expect(waiting.reason).toBe("waiting to merge");
      expect(waiting.reason).not.toContain("queue");
      expect(tasks.canStart("second")).toEqual({
        ok: false,
        reason: "waiting to merge",
        blockedBy: "merge",
      });
      expect(tasks.queuePlacesUsed("q")).toBe(1);

      const running = tasks.runMerge("first");
      if (release === undefined) throw new Error("the first merge did not start");
      release({ ok: true });
      expect((await running).state).toBe("done");
    } finally {
      store.close();
    }
  });

  test("a merge conflict or a failed merged check goes back to the queue and starts when the queue has a place", async () => {
    for (const failure of ["conflict", "merged check"] as const) {
      const { tasks, store, limiter } = await setup();
      try {
        openTask(tasks, "a");
        openTask(tasks, "b");
        driveToPending(tasks, "b");
        tasks.start("a");
        expect(tasks.queuePlacesUsed("q")).toBe(1);
        expect(tasks.accept("b", "person").step).toBe("merge");
        expect(tasks.queuePlacesUsed("q")).toBeLessThanOrEqual(1);

        const failed =
          failure === "conflict"
            ? tasks.mergeConflicted("b", "conflict in src/x.ts")
            : tasks.stepFailed("b", "The check of the merged branch failed");
        expect(failed.state).toBe("queued");
        expect(failed.step).toBeUndefined();
        expect(failed.reason).toBe('waiting for a place in queue "q"');
        expect(failed.accepted).toBe(false);
        expect(failed.messages.at(-1)?.text).toContain(
          failure === "conflict" ? "conflict in src/x.ts" : "merged branch failed",
        );
        expect(tasks.queuePlacesUsed("q")).toBe(1);
        expect(tasks.canStart("b")).toEqual({
          ok: false,
          reason: 'queue "q" is full',
          blockedBy: "queue",
        });
        expect(tasks.tick().started).toEqual([]);
        expect(tasks.queuePlacesUsed("q")).toBeLessThanOrEqual(1);

        tasks.close("a");
        expect(tasks.queuePlacesUsed("q")).toBe(0);
        const started = tasks.tick().started;
        expect(started.map((task) => task.id)).toEqual(["b"]);
        expect(tasks.get("b")).toMatchObject({
          state: "working",
          step: "work",
          agent: "fake",
        });
        expect(tasks.queuePlacesUsed("q")).toBe(1);
        expect(limiter.used("fake")).toBe(1);
      } finally {
        store.close();
      }
    }
  });

  test("a reply to a merging task goes to the queue and it starts only when a place is free", async () => {
    let release: ((result: MergeRunResult) => void) | undefined;
    let sawAbort = false;
    const merger: TaskMerger = {
      merge(_task, signal) {
        signal.addEventListener("abort", () => {
          sawAbort = true;
        });
        return new Promise<MergeRunResult>((resolve) => {
          release = resolve;
        });
      },
    };
    const { tasks, store, limiter } = await setup({ merge: merger });
    try {
      openTask(tasks, "a");
      openTask(tasks, "b");
      driveToPending(tasks, "b");
      tasks.start("a");
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      expect(tasks.accept("b", "person").step).toBe("merge");
      expect(tasks.queuePlacesUsed("q")).toBeLessThanOrEqual(1);

      const running = tasks.runMerge("b");
      if (release === undefined) throw new Error("the merge did not start");
      const replied = tasks.reply("b", "change it before merging");
      expect(replied.state).toBe("queued");
      expect(replied.step).toBeUndefined();
      expect(replied.reason).toBe('waiting for a place in queue "q"');
      expect(replied.agent).toBeUndefined();
      expect(replied.mergingRevision).toBeUndefined();
      expect(replied.accepted).toBe(false);
      expect(replied.merged).toBe(-1);
      expect(sawAbort).toBe(true);
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      expect(tasks.queuePlacesUsed("q")).toBeLessThanOrEqual(1);
      expect(tasks.tick().started).toEqual([]);

      release({ ok: true });
      const afterMerge = await running;
      expect(afterMerge.state).toBe("queued");
      expect(afterMerge.merged).toBe(-1);
      expect(tasks.get("b")?.state).toBe("queued");
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      expect(tasks.queuePlacesUsed("q")).toBeLessThanOrEqual(1);

      tasks.close("a");
      expect(tasks.queuePlacesUsed("q")).toBe(0);
      const started = tasks.tick().started;
      expect(started.map((task) => task.id)).toEqual(["b"]);
      expect(tasks.get("b")).toMatchObject({
        state: "working",
        step: "work",
        agent: "fake",
      });
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      expect(tasks.queuePlacesUsed("q")).toBeLessThanOrEqual(1);
      expect(limiter.used("fake")).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a reply to a merging task with prepareAgain returns queued with step prepare", async () => {
    const { tasks, store } = await setup();
    try {
      openTask(tasks, "a", { doneBy: "checks" });
      tasks.start("a", { prepare: true });
      tasks.prepareConflicted("a", "conflict in README.md");
      expect(tasks.get("a")?.prepareAgain).toBe(true);
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").step).toBe("merge");

      const replied = tasks.reply("a", "change it");
      expect(replied.state).toBe("queued");
      expect(replied.step).toBe("prepare");
      expect(replied.reason).toBe('waiting for a place in queue "q"');
      expect(replied.mergingRevision).toBeUndefined();
      expect(replied.agent).toBeUndefined();

      const started = tasks.start("a");
      expect(started.state).toBe("working");
      expect(started.step).toBe("prepare");
      expect(tasks.finishPrepare("a").step).toBe("work");
    } finally {
      store.close();
    }
  });
});
