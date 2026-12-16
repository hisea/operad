import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MergeCancelledError,
  TaskAuthorisationError,
  TaskClosedError,
  TaskCycleError,
  TaskStartRefusedError,
  TaskStateError,
  UnknownAfterTaskError,
  isStartDue,
  nextRepeatTime,
  openStore,
  openTasks,
  startDueAt,
  type MergeRunResult,
  type StartOptions,
  type Task,
  type TaskCheckRunner,
  type TaskMerger,
  type Tasks,
  type TasksOptions,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const BOT = { type: "bot", id: "b1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;

interface Fixture {
  readonly tasks: Tasks;
  readonly store: ReturnType<typeof openStore>;
  setNow(value: number): void;
  now(): number;
}

async function setup(options: Partial<TasksOptions> = {}): Promise<Fixture> {
  const path = join(await tempRoot(), "tasks.sqlite");
  const store = openStore({ path });
  let now = 1_000;
  const tasks = openTasks({
    store,
    clock: () => now,
    newId: (() => {
      let next = 1;
      return () => `t${next++}`;
    })(),
    ...options,
  });
  return {
    tasks,
    store,
    setNow(value) {
      now = value;
    },
    now() {
      return now;
    },
  };
}

function openBasic(
  tasks: Tasks,
  id: string,
  overrides: Partial<NonNullable<Parameters<Tasks["open"]>[0]["rules"]>> = {},
): Task {
  return tasks.open({
    id,
    owner: PROJECT,
    opener: OPENER,
    message: `do ${id}`,
    rules: {
      queue: "default",
      checks: ["bun test"],
      doneBy: "checks",
      ...overrides,
    },
  });
}

function driveToMerge(tasks: Tasks, id: string): Task {
  tasks.start(id);
  tasks.finishWork(id);
  return tasks.checkPassed(id);
}

function driveToDone(tasks: Tasks, id: string): Task {
  tasks.start(id);
  tasks.finishWork(id);
  const checked = tasks.checkPassed(id);
  if (checked.state === "pending") tasks.accept(id, "person");
  return tasks.completeMerge(id);
}

describe("the task object and its fields", () => {
  test("a task belongs to a project or a bot, records its opener and persists its rules", async () => {
    const path = join(await tempRoot(), "tasks.sqlite");
    const store = openStore({ path, clock: () => 5_000 });
    try {
      let generated = 1;
      const tasks = openTasks({
        store,
        clock: () => 5_000,
        newId: () => `generated-${generated++}`,
      });
      const task = tasks.open({
        id: "t1",
        owner: PROJECT,
        opener: OPENER,
        message: "add the parser",
        rules: {
          after: [],
          start: { kind: "at", at: 9_000 },
          queue: "code",
          checks: ["bun test", "bun run lint"],
          doneBy: "accept",
          openerAuthorised: true,
        },
      });
      expect(task.id).toBe("t1");
      expect(task.owner).toEqual(PROJECT);
      expect(task.opener).toEqual(OPENER);
      expect(task.rules).toEqual({
        after: [],
        start: { kind: "at", at: 9_000 },
        queue: "code",
        checks: ["bun test", "bun run lint"],
        doneBy: "accept",
        openerAuthorised: true,
      });
      expect(task.state).toBe("queued");
      expect(task.reason).toBe("starts at 9000");
      expect(task.messages).toEqual([{ text: "add the parser", time: 5_000 }]);
      expect(task.head).toBe(0);
      expect(task.checked).toBe(-1);
      expect(task.merged).toBe(-1);

      const botTask = tasks.open({
        owner: BOT,
        opener: { type: "session", id: "s1" },
        message: "check the inbox",
        rules: {
          queue: "bots",
          start: { kind: "repeat", everyMs: 60_000, from: 10_000 },
          doneBy: "checks",
        },
      });
      expect(botTask.owner).toEqual(BOT);
      expect(botTask.opener).toEqual({ type: "session", id: "s1" });
      expect(botTask.rules.checks).toEqual([]);
      expect(botTask.rules.openerAuthorised).toBe(false);
      expect(botTask.id).toBe("generated-1");
    } finally {
      store.close();
    }

    const reopenedStore = openStore({ path, clock: () => 6_000 });
    try {
      const reopened = openTasks({ store: reopenedStore, clock: () => 6_000 });
      const task = reopened.get("t1");
      expect(task?.rules.start).toEqual({ kind: "at", at: 9_000 });
      expect(task?.owner).toEqual(PROJECT);
      expect(task?.messages[0]?.text).toBe("add the parser");
      expect(reopened.list({ owner: PROJECT }).map((item) => item.id)).toEqual(["t1"]);
      expect(reopened.list({ owner: BOT }).map((item) => item.id)).toHaveLength(1);
      expect(reopened.list({ queue: "bots" }).map((item) => item.owner.type)).toEqual(["bot"]);
    } finally {
      reopenedStore.close();
    }
  });

  test("a new task may name only existing tasks and rules are validated", async () => {
    const { tasks, store } = await setup();
    try {
      expect(() => openBasic(tasks, "t1", { after: ["missing"] })).toThrow(UnknownAfterTaskError);
      expect(() =>
        tasks.open({
          id: "t2",
          owner: PROJECT,
          opener: OPENER,
          message: "x",
          rules: { queue: "  " },
        }),
      ).toThrow();
      expect(() => openBasic(tasks, "t3", { queue: "" })).toThrow();
      expect(() => openBasic(tasks, "t4", { checks: [" "] })).toThrow();
      expect(() =>
        openBasic(tasks, "t5", { start: { kind: "repeat", everyMs: 0 } }),
      ).toThrow();
      expect(() =>
        tasks.open({
          id: "t6",
          owner: { type: "other", id: "x" } as unknown as typeof PROJECT,
          opener: OPENER,
          message: "x",
          rules: { queue: "q" },
        }),
      ).toThrow();
      expect(tasks.list()).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("a change of after that would make a cycle is refused with the cycle named", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      openBasic(tasks, "b", { after: ["a"] });
      openBasic(tasks, "c", { after: ["b"] });

      let caught: unknown;
      try {
        tasks.setAfter("a", ["c"]);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(TaskCycleError);
      expect((caught as TaskCycleError).cycle).toEqual(["a", "c", "b", "a"]);
      expect((caught as TaskCycleError).message).toContain("a → c → b → a");
      expect(tasks.get("a")?.rules.after).toEqual([]);

      expect(() => tasks.setAfter("a", ["a"])).toThrow(TaskCycleError);
      expect(() => tasks.setAfter("a", ["a"])).toThrow("a → a");
      expect(() => tasks.setAfter("a", ["missing"])).toThrow(UnknownAfterTaskError);
      openBasic(tasks, "d");
      expect(tasks.setAfter("a", ["d"]).rules.after).toEqual(["d"]);
    } finally {
      store.close();
    }
  });
});

describe("the five states and the rules from the TLA+ pass", () => {
  test("a reply to a queued task keeps it queued and still waiting for what it waits for", async () => {
    const { tasks, store, setNow } = await setup();
    try {
      openBasic(tasks, "a");
      const waiting = openBasic(tasks, "b", { after: ["a"] });
      expect(waiting.state).toBe("queued");
      expect(waiting.reason).toBe("waiting for tasks: a");
      setNow(2_000);
      const replied = tasks.reply("b", "also change the docs");
      expect(replied.state).toBe("queued");
      expect(replied.reason).toBe("waiting for tasks: a");
      expect(replied.messages.map((message) => message.text)).toEqual([
        "do b",
        "also change the docs",
      ]);
      expect(() => tasks.start("b")).toThrow(TaskStartRefusedError);
      expect(tasks.get("b")?.state).toBe("queued");
    } finally {
      store.close();
    }
  });

  test("a task starts only when the tasks it comes after are done", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      openBasic(tasks, "b", { after: ["a"] });
      openBasic(tasks, "c", { after: ["a", "b"] });

      expect(tasks.canStart("b")).toEqual({
        ok: false,
        reason: "waiting for tasks: a",
        blockedBy: "after",
      });
      expect(() => tasks.start("b")).toThrow(TaskStartRefusedError);
      expect(tasks.get("b")?.state).toBe("queued");
      expect(tasks.get("b")?.reason).toBe("waiting for tasks: a");

      tasks.start("a");
      expect(tasks.get("a")?.state).toBe("working");
      expect(tasks.get("a")?.step).toBe("work");
      expect(tasks.canStart("b").ok).toBe(false);
      tasks.finishWork("a");
      tasks.checkPassed("a");
      tasks.completeMerge("a");
      expect(tasks.get("a")?.state).toBe("done");
      expect(tasks.canStart("b")).toEqual({ ok: true });
      tasks.start("b");
      expect(tasks.get("b")?.state).toBe("working");
      expect(tasks.get("b")?.step).toBe("work");
      expect(tasks.canStart("c").ok).toBe(false);
      tasks.finishWork("b");
      tasks.checkPassed("b");
      tasks.completeMerge("b");
      expect(tasks.canStart("c").ok).toBe(true);
    } finally {
      store.close();
    }
  });

  test("closing an earlier task makes the waiting task pending; a reply waives it into its queue", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      openBasic(tasks, "b", { after: ["a"] });
      tasks.start("a");
      tasks.close("a");
      expect(tasks.get("a")?.state).toBe("closed");

      const pending = tasks.get("b");
      expect(pending?.state).toBe("pending");
      expect(pending?.reason).toBe("after task a was closed");
      expect(() => tasks.start("b")).toThrow(TaskStateError);

      const waived = tasks.reply("b", "go on without a");
      expect(waived.state).toBe("queued");
      expect(waived.waived).toBe(true);
      expect(waived.reason).toBe('waiting for a place in queue "default"');
      expect(tasks.get("b")?.state).toBe("queued");
      expect(tasks.canStart("b")).toEqual({ ok: true });
      expect(tasks.start("b").state).toBe("working");
    } finally {
      store.close();
    }
  });

  test("a task opened after an already closed task is pending until a reply waives it", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "old");
      tasks.close("old");
      const next = openBasic(tasks, "new", { after: ["old"] });
      expect(next.state).toBe("pending");
      expect(next.reason).toBe("after task old was closed");
      const waived = tasks.reply("new", "go on");
      expect(waived.state).toBe("queued");
      expect(waived.waived).toBe(true);
    } finally {
      store.close();
    }
  });

  test("a failed check sends the task back to work; repeated failures make it pending", async () => {
    const { tasks, store } = await setup({ maxCheckFailures: 2 });
    try {
      openBasic(tasks, "a");
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.get("a")?.head).toBe(1);
      expect(tasks.get("a")?.step).toBe("check");
      const failedOnce = tasks.checkFailed("a", "unit test failed");
      expect(failedOnce.state).toBe("working");
      expect(failedOnce.step).toBe("work");
      expect(failedOnce.fails).toBe(1);
      expect(failedOnce.lastFailure).toBe("unit test failed");
      expect(failedOnce.checked).toBe(-1);

      tasks.finishWork("a");
      expect(tasks.get("a")?.head).toBe(2);
      const failedTwice = tasks.checkFailed("a", "still failing");
      expect(failedTwice.state).toBe("pending");
      expect(failedTwice.reason).toBe("check failed 2 times: still failing");
      expect(failedTwice.step).toBeUndefined();
      expect(() => tasks.accept("a", "person")).toThrow(TaskStateError);
      expect(tasks.list().some((task) => task.state === ("failed" as unknown as Task["state"]))).toBe(
        false,
      );

      const requeued = tasks.reply("a", "try again");
      expect(requeued.state).toBe("queued");
      expect(requeued.reason).toBe('waiting for a place in queue "default"');
      expect(requeued.messages.at(-1)?.text).toBe("try again");
    } finally {
      store.close();
    }
  });

  test("a reply before the merge wrote main stops the merge and sends the task back to working", async () => {
    let release: ((result: MergeRunResult) => void) | undefined;
    let sawAbort = false;
    const merger: TaskMerger = {
      merge: (_task, signal) => {
        signal?.addEventListener("abort", () => {
          sawAbort = true;
        });
        return new Promise<MergeRunResult>((resolve) => {
          release = resolve;
        });
      },
    };
    const { tasks, store } = await setup({ merge: merger });
    try {
      openBasic(tasks, "a");
      driveToMerge(tasks, "a");
      expect(tasks.get("a")?.state).toBe("working");
      expect(tasks.get("a")?.step).toBe("merge");
      expect(tasks.get("a")?.mergingRevision).toBe(1);

      const running = tasks.runMerge("a");
      expect(release).toBeDefined();
      const replied = tasks.reply("a", "change the wording first");
      expect(replied.state).toBe("working");
      expect(replied.step).toBe("work");
      expect(replied.mergingRevision).toBeUndefined();
      expect(replied.merged).toBe(-1);
      expect(sawAbort).toBe(true);

      release?.({ ok: true });
      const afterMerge = await running;
      expect(afterMerge.state).toBe("working");
      expect(afterMerge.step).toBe("work");
      expect(afterMerge.merged).toBe(-1);
      expect(tasks.get("a")?.state).toBe("working");

      tasks.finishWork("a");
      expect(tasks.get("a")?.head).toBe(2);
      tasks.checkPassed("a");
      const done = tasks.completeMerge("a");
      expect(done.state).toBe("done");
      expect(done.merged).toBe(2);
      expect(done.head).toBe(2);
    } finally {
      store.close();
    }
  });

  test("a reply after main was written opens a new task that follows the done task", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      driveToDone(tasks, "a");
      expect(tasks.get("a")?.state).toBe("done");

      const follow = tasks.reply("a", "now do the next part");
      expect(follow.id).not.toBe("a");
      expect(follow.state).toBe("queued");
      expect(follow.rules.after).toEqual(["a"]);
      expect(follow.rules.queue).toBe("default");
      expect(follow.rules.checks).toEqual(["bun test"]);
      expect(follow.rules.doneBy).toBe("accept");
      expect(follow.messages[0]?.text).toBe("now do the next part");
      expect(tasks.get("a")?.state).toBe("done");
      expect(tasks.get("a")?.messages).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("closing a task stops a merge or check, ends it and refuses a reply", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      driveToMerge(tasks, "a");
      const closed = tasks.close("a");
      expect(closed.state).toBe("closed");
      expect(closed.step).toBeUndefined();
      expect(closed.merged).toBe(-1);
      expect(() => tasks.completeMerge("a")).toThrow(TaskStateError);
      expect(() => tasks.reply("a", "later")).toThrow(TaskClosedError);
      expect(() => tasks.close("a")).toThrow(TaskStateError);
    } finally {
      store.close();
    }
  });
});

describe("checks, acceptance, authorisation, merge and the end", () => {
  test("checks passing completes a task by itself and merges the latest revision", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "checks" });
      tasks.start("a");
      tasks.finishWork("a");
      const merging = tasks.checkPassed("a");
      expect(merging.state).toBe("working");
      expect(merging.step).toBe("merge");
      expect(merging.checked).toBe(1);
      expect(merging.accepted).toBe(true);
      expect(merging.acceptedBy).toBe("itself");
      const done = tasks.completeMerge("a");
      expect(done.state).toBe("done");
      expect(done.merged).toBe(1);
      expect(done.checked).toBe(1);
      expect(done.head).toBe(1);
      expect(done.step).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("acceptance is by the person, or by the opener only when authorised", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "plain", { doneBy: "accept", openerAuthorised: false });
      driveToMerge(tasks, "plain");
      // checkPassed for doneBy accept lands pending, not merging.
      expect(tasks.get("plain")?.state).toBe("pending");
      expect(tasks.get("plain")?.reason).toBe("waiting for acceptance");
      expect(() => tasks.accept("plain", "opener")).toThrow(TaskAuthorisationError);
      expect(tasks.get("plain")?.state).toBe("pending");
      expect(tasks.get("plain")?.merged).toBe(-1);
      const accepted = tasks.accept("plain", "person");
      expect(accepted.state).toBe("working");
      expect(accepted.step).toBe("merge");
      expect(accepted.acceptedBy).toBe("person");
      const done = tasks.completeMerge("plain");
      expect(done.state).toBe("done");
      expect(done.merged).toBe(1);

      openBasic(tasks, "trusted", { doneBy: "accept", openerAuthorised: true });
      driveToMerge(tasks, "trusted");
      expect(tasks.get("trusted")?.state).toBe("pending");
      const byOpener = tasks.accept("trusted", "opener");
      expect(byOpener.acceptedBy).toBe("opener");
      expect(tasks.completeMerge("trusted").state).toBe("done");
    } finally {
      store.close();
    }
  });

  test("accepting before checks passed on the latest work is refused", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      expect(() => tasks.accept("a", "person")).toThrow(TaskStateError);
      tasks.finishWork("a");
      expect(() => tasks.accept("a", "person")).toThrow(TaskStateError);
      tasks.checkPassed("a");
      expect(tasks.get("a")?.state).toBe("pending");
      const accepted = tasks.accept("a", "person");
      expect(accepted.state).toBe("working");
      expect(accepted.step).toBe("merge");
    } finally {
      store.close();
    }
  });

  test("a merge conflict is not done: it goes back to work with the conflict as a message", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      driveToMerge(tasks, "a");
      const conflicted = tasks.mergeConflicted("a", "conflict in src/x.ts");
      expect(conflicted.state).toBe("working");
      expect(conflicted.step).toBe("work");
      expect(conflicted.merged).toBe(-1);
      expect(conflicted.messages.at(-1)?.text).toBe("conflict in src/x.ts");
      tasks.finishWork("a");
      expect(tasks.get("a")?.head).toBe(2);
      tasks.checkPassed("a");
      const done = tasks.completeMerge("a");
      expect(done.state).toBe("done");
      expect(done.merged).toBe(2);
    } finally {
      store.close();
    }
  });

  test("a stale merge completion is refused after a reply cancelled it", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      driveToMerge(tasks, "a");
      const replied = tasks.reply("a", "new instruction");
      expect(replied.step).toBe("work");
      expect(() => tasks.completeMerge("a", 1)).toThrow(TaskStateError);
      expect(() => tasks.completeMerge("a")).toThrow(TaskStateError);
      expect(tasks.get("a")?.state).toBe("working");
    } finally {
      store.close();
    }
  });

  test("a bot's task and a task that changed nothing end without a merge", async () => {
    const { tasks, store } = await setup();
    try {
      tasks.open({
        id: "bot-task",
        owner: BOT,
        opener: { type: "session", id: "s1" },
        message: "report the weather",
        rules: { queue: "bots", checks: [], doneBy: "checks" },
      });
      tasks.start("bot-task");
      tasks.finishWork("bot-task", { result: "sunny" });
      const botDone = tasks.checkPassed("bot-task");
      expect(botDone.state).toBe("done");
      expect(botDone.result).toBe("sunny");
      expect(botDone.merged).toBe(-1);

      openBasic(tasks, "review", { checks: [] });
      tasks.start("review");
      tasks.finishWork("review", { changed: false, result: "looks good" });
      const reviewDone = tasks.checkPassed("review");
      expect(reviewDone.state).toBe("done");
      expect(reviewDone.result).toBe("looks good");
      expect(reviewDone.merged).toBe(-1);

      openBasic(tasks, "accepted-review", { doneBy: "accept", checks: [] });
      tasks.start("accepted-review");
      tasks.finishWork("accepted-review", { changed: false, result: "ok" });
      expect(tasks.checkPassed("accepted-review").state).toBe("pending");
      expect(tasks.accept("accepted-review", "person").state).toBe("done");
    } finally {
      store.close();
    }
  });

  test("prepare runs before work and may end the task with its answer", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "empty");
      const preparing = tasks.start("empty", { prepare: true } satisfies StartOptions);
      expect(preparing.step).toBe("prepare");
      const ended = tasks.prepareNothingToDo("empty", "nothing new");
      expect(ended.state).toBe("done");
      expect(ended.result).toBe("nothing new");
      expect(ended.head).toBe(0);

      openBasic(tasks, "ready");
      tasks.start("ready", { prepare: true });
      const working = tasks.finishPrepare("ready");
      expect(working.state).toBe("working");
      expect(working.step).toBe("work");
    } finally {
      store.close();
    }
  });

  test("the injected check and merge fakes drive the whole pipeline", async () => {
    let checksRun = 0;
    const checks: TaskCheckRunner = {
      run(task) {
        checksRun += 1;
        return { passed: task.rules.checks.length > 0, reason: "empty checks" };
      },
    };
    const merge: TaskMerger = {
      merge: () => ({ ok: true }),
    };
    const { tasks, store } = await setup({ checks, merge });
    try {
      openBasic(tasks, "a");
      tasks.start("a");
      tasks.finishWork("a");
      const passing = await tasks.runChecks("a");
      expect(checksRun).toBe(1);
      expect(passing.step).toBe("merge");
      const done = await tasks.runMerge("a");
      expect(done.state).toBe("done");
      expect(done.merged).toBe(1);

      openBasic(tasks, "failed", { checks: [] });
      tasks.start("failed");
      tasks.finishWork("failed");
      const failed = await tasks.runChecks("failed");
      expect(failed.state).toBe("working");
      expect(failed.step).toBe("work");
      expect(failed.fails).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a stale async check result arrives after a reply and is ignored", async () => {
    let release: ((result: { passed: boolean; reason?: string }) => void) | undefined;
    const checks: TaskCheckRunner = {
      run: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    };
    const { tasks, store } = await setup({ checks });
    try {
      openBasic(tasks, "a");
      tasks.start("a");
      tasks.finishWork("a");
      const running = tasks.runChecks("a");
      expect(release).toBeDefined();
      const replied = tasks.reply("a", "changed the instruction");
      expect(replied.step).toBe("work");
      release?.({ passed: true });
      const after = await running;
      expect(after.state).toBe("working");
      expect(after.step).toBe("work");
      expect(after.checked).toBe(-1);
      expect(after.head).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe("start times, repeats and the queue functions left for D8", () => {
  test("a task waits for its start time, and repeat rules give the next time", async () => {
    const { tasks, store, setNow } = await setup();
    try {
      const at = openBasic(tasks, "at", { start: { kind: "at", at: 5_000 } });
      expect(at.reason).toBe("starts at 5000");
      expect(tasks.canStart("at")).toEqual({
        ok: false,
        reason: "starts at 5000",
        blockedBy: "start",
      });
      setNow(5_000);
      expect(tasks.start("at").state).toBe("working");

      const repeat = openBasic(tasks, "repeat", {
        start: { kind: "repeat", everyMs: 60_000, from: 10_000 },
      });
      expect(startDueAt(repeat)).toBe(10_000);
      expect(isStartDue(repeat, 9_999)).toBe(false);
      expect(isStartDue(repeat, 10_000)).toBe(true);
      expect(nextRepeatTime(repeat, 10_000)).toBe(70_000);
      expect(nextRepeatTime(repeat, 69_999)).toBe(70_000);
      expect(nextRepeatTime(repeat, 70_000)).toBe(130_000);
      expect(nextRepeatTime(at, 5_000)).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("queue helpers start at most the queue's places and pending holds none", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      openBasic(tasks, "b");
      openBasic(tasks, "c", { queue: "other" });

      expect(tasks.queuePlacesUsed("default")).toBe(0);
      const first = tasks.startNext("default", 1);
      expect(first?.id).toBe("a");
      expect(tasks.queuePlacesUsed("default")).toBe(1);
      expect(tasks.startNext("default", 1)).toBeUndefined();
      expect(tasks.queuePlacesUsed("default")).toBe(1);
      expect(() => tasks.start("b", { queuePlaces: 1 })).toThrow(TaskStartRefusedError);

      tasks.finishWork("a");
      tasks.checkFailed("a", "bad");
      tasks.finishWork("a");
      const pending = tasks.checkFailed("a", "bad again");
      expect(pending.state).toBe("pending");
      expect(tasks.queuePlacesUsed("default")).toBe(0);

      const second = tasks.startNext("default", 1);
      expect(second?.id).toBe("b");
      expect(tasks.queuePlacesUsed("default")).toBe(1);
      expect(tasks.queuePlacesUsed("other")).toBe(0);
    } finally {
      store.close();
    }
  });

  test("a queued task keeps its place when its reason changes on a refused start", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      openBasic(tasks, "b");
      tasks.start("a", { queuePlaces: 1 });
      expect(() => tasks.start("b", { queuePlaces: 1 })).toThrow(TaskStartRefusedError);
      expect(tasks.get("b")?.state).toBe("queued");
      expect(tasks.get("b")?.reason).toBe('queue "default" is full');
      expect(tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      store.close();
    }
  });
});
