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
  const hasQueueSettings =
    options.projectSettings !== undefined ||
    options.queues !== undefined ||
    options.projectQueues !== undefined ||
    options.queueSettings !== undefined ||
    options.projectQueueSettings !== undefined;
  const queuePlaces = options.queuePlaces ?? {};
  const queueNames = new Set([
    "default",
    "bots",
    "code",
    "other",
    "q",
    "x",
    "y",
    ...Object.keys(queuePlaces),
  ]);
  const queues = Object.fromEntries(
    [...queueNames].map((name) => [
      name,
      { agents: ["fake"], places: queuePlaces[name] ?? 100 },
    ]),
  );
  const hasAgentSettings =
    options.agents !== undefined ||
    options.agentsSettings !== undefined ||
    options.agentSettings !== undefined ||
    options.agentLimiter !== undefined ||
    options.limiter !== undefined;
  const tasks = openTasks({
    store,
    clock: () => now,
    newId: (() => {
      let next = 1;
      return () => `t${next++}`;
    })(),
    ...(hasQueueSettings
      ? {}
      : { projectSettings: { defaultQueue: "default", queues } }),
    ...(hasAgentSettings
      ? {}
      : {
          agents: {
            agents: {
              fake: { sessions: 100, wallTimeSecs: 100, stallSecs: 10 },
            },
          },
        }),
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
      expect(waived.waived).toEqual(["a"]);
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
      expect(waived.waived).toEqual(["old"]);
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

  test("a reply before the merge wrote main stops the merge and returns the task to its queue", async () => {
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
      expect(replied.state).toBe("queued");
      expect(replied.step).toBeUndefined();
      expect(replied.reason).toBe('waiting for a place in queue "default"');
      expect(replied.mergingRevision).toBeUndefined();
      expect(replied.merged).toBe(-1);
      expect(sawAbort).toBe(true);

      release?.({ ok: true });
      const afterMerge = await running;
      expect(afterMerge.state).toBe("queued");
      expect(afterMerge.step).toBeUndefined();
      expect(afterMerge.merged).toBe(-1);
      expect(tasks.get("a")?.state).toBe("queued");

      tasks.start("a");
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
      expect(tasks.get("plain")?.reason).toBe("waiting for you to accept the task");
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

  test("a merge conflict is not done: it goes back to its queue with the conflict as a message", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      driveToMerge(tasks, "a");
      const conflicted = tasks.mergeConflicted("a", "conflict in src/x.ts");
      expect(conflicted.state).toBe("queued");
      expect(conflicted.step).toBeUndefined();
      expect(conflicted.reason).toBe('waiting for a place in queue "default"');
      expect(conflicted.merged).toBe(-1);
      expect(conflicted.messages.at(-1)?.text).toBe("conflict in src/x.ts");
      expect(tasks.start("a")).toMatchObject({ state: "working", step: "work" });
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
      expect(replied.state).toBe("queued");
      expect(replied.step).toBeUndefined();
      expect(() => tasks.completeMerge("a", 1)).toThrow(TaskStateError);
      expect(() => tasks.completeMerge("a")).toThrow(TaskStateError);
      expect(tasks.get("a")?.state).toBe("queued");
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
      const unchanged = tasks.finishWork("accepted-review", { changed: false, result: "ok" });
      // Done by acceptance, nothing changed: done with the result, and no check ran.
      expect(unchanged.state).toBe("done");
      expect(unchanged.result).toBe("ok");
      expect(unchanged.step).toBeUndefined();
      expect(unchanged.merged).toBe(-1);

      openBasic(tasks, "no-result", { doneBy: "accept", checks: [] });
      tasks.start("no-result");
      const last = tasks.finishWork("no-result", { changed: false });
      expect(last.state).toBe("done");
      expect(last.result).toBe(last.messages.at(-1)?.text ?? "");
    } finally {
      store.close();
    }
  });

  test("done by acceptance, a task whose check found nothing changed is done with its last message", async () => {
    const { tasks, store } = await setup({
      checks: { run: () => ({ passed: true, reason: "", changed: false }) },
    });
    try {
      openBasic(tasks, "same", { doneBy: "accept", checks: [] });
      tasks.start("same");
      tasks.finishWork("same");
      const done = await tasks.runChecks("same");
      expect(done.state).toBe("done");
      expect(done.reason).toBeUndefined();
      expect(done.result).toBe("do same");
      expect(done.merged).toBe(-1);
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
    const { tasks, store } = await setup({ queuePlaces: { default: 1 } });
    try {
      openBasic(tasks, "a");
      openBasic(tasks, "b");
      openBasic(tasks, "c", { queue: "other" });

      expect(tasks.queuePlacesUsed("default")).toBe(0);
      const first = tasks.startNext("default");
      expect(first?.id).toBe("a");
      expect(tasks.queuePlacesUsed("default")).toBe(1);
      expect(tasks.startNext("default")).toBeUndefined();
      expect(tasks.queuePlacesUsed("default")).toBe(1);
      expect(() => tasks.start("b")).toThrow(TaskStartRefusedError);

      tasks.finishWork("a");
      tasks.checkFailed("a", "bad");
      tasks.finishWork("a");
      const pending = tasks.checkFailed("a", "bad again");
      expect(pending.state).toBe("pending");
      expect(tasks.queuePlacesUsed("default")).toBe(0);

      const second = tasks.startNext("default");
      expect(second?.id).toBe("b");
      expect(tasks.queuePlacesUsed("default")).toBe(1);
      expect(tasks.queuePlacesUsed("other")).toBe(0);
    } finally {
      store.close();
    }
  });

  test("a queued task keeps its place when its reason changes on a refused start", async () => {
    const { tasks, store } = await setup({ queuePlaces: { default: 1 } });
    try {
      openBasic(tasks, "a");
      openBasic(tasks, "b");
      tasks.start("a");
      expect(() => tasks.start("b")).toThrow(TaskStartRefusedError);
      expect(tasks.get("b")?.state).toBe("queued");
      expect(tasks.get("b")?.reason).toBe('queue "default" is full');
      expect(tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe("rework regressions", () => {
  test("accepting a pending task merges without taking a queue place", async () => {
    const { tasks, store } = await setup({ queuePlaces: { q: 1 } });
    try {
      openBasic(tasks, "a", { queue: "q", doneBy: "accept" });
      openBasic(tasks, "b", { queue: "q", doneBy: "checks" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      expect(tasks.queuePlacesUsed("q")).toBe(0);

      tasks.start("b");
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      const accepted = tasks.accept("a", "person");
      expect(accepted.state).toBe("working");
      expect(accepted.step).toBe("merge");
      expect(accepted.accepted).toBe(true);
      expect(accepted.agent).toBeUndefined();
      expect(tasks.queuePlacesUsed("q")).toBe(1);

      expect(tasks.completeMerge("a").state).toBe("done");
      expect(tasks.get("b")?.state).toBe("working");
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      tasks.finishWork("b");
      tasks.checkPassed("b");
      expect(tasks.completeMerge("b").state).toBe("done");
      expect(tasks.queuePlacesUsed("q")).toBe(0);
    } finally {
      store.close();
    }
  });

  test("a pending task cannot be accepted while a changed earlier task is not done", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      openBasic(tasks, "z");
      tasks.setAfter("a", ["z"]);

      expect(() => tasks.accept("a", "person")).toThrow(TaskStateError);
      expect(tasks.get("a")?.state).toBe("pending");
      expect(tasks.get("a")?.merged).toBe(-1);

      driveToDone(tasks, "z");
      const accepted = tasks.accept("a", "person");
      expect(accepted.step).toBe("merge");
      expect(tasks.completeMerge("a").state).toBe("done");
    } finally {
      store.close();
    }
  });

  test("a reply waives a closed earlier task even after the task has already worked", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      expect(tasks.get("a")?.head).toBe(1);

      openBasic(tasks, "x");
      tasks.close("x");
      tasks.setAfter("a", ["x"]);
      const replied = tasks.reply("a", "go on without x");
      expect(replied.state).toBe("queued");
      expect(replied.waived).toEqual(["x"]);
      expect(replied.reason).toBe('waiting for a place in queue "default"');
      expect(tasks.canStart("a").ok).toBe(true);
      expect(tasks.start("a").state).toBe("working");
    } finally {
      store.close();
    }
  });

  test("changing checks on a pending task sends it back to check with its reason", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      const changed = tasks.updateRules("a", { checks: ["new check"] });
      expect(changed.state).toBe("working");
      expect(changed.step).toBe("check");
      expect(changed.reason).toBe("checks changed, run again");
      expect(changed.checked).toBe(-1);
      expect(() => tasks.accept("a", "person")).toThrow(TaskStateError);
      expect(tasks.get("a")?.merged).toBe(-1);

      expect(tasks.checkPassed("a").state).toBe("pending");
      tasks.accept("a", "person");
      expect(tasks.completeMerge("a").state).toBe("done");
    } finally {
      store.close();
    }
  });

  test("changing checks sends a merge step back to check and invalidates an in-flight check", async () => {
    let release: ((result: { passed: boolean }) => void) | undefined;
    const checks: TaskCheckRunner = {
      run: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    };
    const { tasks, store } = await setup({ checks });
    try {
      openBasic(tasks, "at-merge");
      driveToMerge(tasks, "at-merge");
      expect(tasks.get("at-merge")?.step).toBe("merge");
      const changedMerge = tasks.updateRules("at-merge", { checks: ["new"] });
      expect(changedMerge.step).toBe("check");
      expect(changedMerge.checked).toBe(-1);
      expect(changedMerge.accepted).toBe(false);
      expect(() => tasks.completeMerge("at-merge")).toThrow(TaskStateError);
      tasks.checkPassed("at-merge");
      expect(tasks.completeMerge("at-merge").state).toBe("done");

      openBasic(tasks, "in-flight");
      tasks.start("in-flight");
      tasks.finishWork("in-flight");
      const running = tasks.runChecks("in-flight");
      expect(release).toBeDefined();
      tasks.updateRules("in-flight", { checks: ["new"] });
      release?.({ passed: true });
      const after = await running;
      expect(after.state).toBe("working");
      expect(after.step).toBe("check");
      expect(after.checked).toBe(-1);
      expect(after.fails).toBe(0);
    } finally {
      store.close();
    }
  });

  test("failed checks reset on a pass and on a reply that requeues the task", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      tasks.checkFailed("a", "one failure");
      expect(tasks.get("a")?.fails).toBe(1);
      tasks.finishWork("a");
      const passed = tasks.checkPassed("a");
      expect(passed.state).toBe("pending");
      expect(passed.fails).toBe(0);
      tasks.reply("a", "rework");
      tasks.start("a");
      tasks.finishWork("a");
      const failedOnce = tasks.checkFailed("a", "fresh failure");
      expect(failedOnce.state).toBe("working");
      expect(failedOnce.step).toBe("work");
      expect(failedOnce.fails).toBe(1);

      openBasic(tasks, "b");
      tasks.start("b");
      tasks.finishWork("b");
      tasks.checkFailed("b", "red");
      tasks.finishWork("b");
      expect(tasks.checkFailed("b", "red again").state).toBe("pending");
      expect(tasks.get("b")?.fails).toBe(2);
      const requeued = tasks.reply("b", "try once more");
      expect(requeued.state).toBe("queued");
      expect(requeued.fails).toBe(0);
      tasks.start("b");
      tasks.finishWork("b");
      const nextFailure = tasks.checkFailed("b", "one more");
      expect(nextFailure.state).toBe("working");
      expect(nextFailure.fails).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a new work round clears an earlier changed:false and result", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept", checks: [] });
      tasks.start("a");
      // Done by acceptance, a round that changed nothing ends the task, so the
      // clearing is shown by a task that stays open: a first round that changed.
      tasks.finishWork("a", { result: "old result" });
      expect(tasks.checkPassed("a").state).toBe("pending");
      tasks.reply("a", "now edit");
      tasks.start("a");
      tasks.finishWork("a");
      const working = tasks.get("a");
      expect(working?.changed).toBe(true);
      expect(working?.result).toBeUndefined();
      expect(tasks.checkPassed("a").state).toBe("pending");
      const accepted = tasks.accept("a", "person");
      expect(accepted.step).toBe("merge");
      const done = tasks.completeMerge("a");
      expect(done.state).toBe("done");
      expect(done.head).toBe(2);
      expect(done.merged).toBe(2);

      openBasic(tasks, "b", { checks: [] });
      tasks.start("b");
      tasks.finishWork("b", { changed: false, result: "old result" });
      expect(tasks.checkFailed("b", "rework").step).toBe("work");
      tasks.finishWork("b");
      const second = tasks.get("b");
      expect(second?.changed).toBe(true);
      expect(second?.result).toBeUndefined();
      const checked = tasks.checkPassed("b");
      expect(checked.step).toBe("merge");
      const merged = tasks.completeMerge("b");
      expect(merged.head).toBe(2);
      expect(merged.merged).toBe(2);
    } finally {
      store.close();
    }
  });

  test("prepare cannot end a task that has work or replies from an earlier round", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      tasks.reply("a", "change it");
      tasks.start("a", { prepare: true });
      expect(tasks.get("a")?.step).toBe("prepare");
      expect(() => tasks.prepareNothingToDo("a", "nothing to do")).toThrow(TaskStateError);
      const stuck = tasks.get("a");
      expect(stuck?.state).toBe("working");
      expect(stuck?.step).toBe("prepare");
      expect(stuck?.merged).toBe(-1);
      expect(stuck?.head).toBe(1);
      expect(stuck?.messages.at(-1)?.text).toBe("change it");
      expect(tasks.finishPrepare("a").step).toBe("work");
    } finally {
      store.close();
    }
  });

  test("a reply during prepare keeps the prepare step", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      const started = tasks.start("a", { prepare: true });
      expect(started.prepareRun).toBe(1);
      const replied = tasks.reply("a", "more context");
      expect(replied.state).toBe("working");
      expect(replied.step).toBe("prepare");
      expect(replied.prepareRun).toBe(2);
      expect(replied.prepareCancelled).toBe(true);
      expect(tasks.finishPrepare("a").step).toBe("prepare");
      expect(tasks.finishPrepare("a", 1).step).toBe("prepare");
      expect(tasks.finishPrepare("a", 2).step).toBe("work");
      expect(tasks.get("a")?.prepareCancelled).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("a merger that commits main before its promise resolves is not undone by reply or close", async () => {
    let release: ((result: MergeRunResult) => void) | undefined;
    let committed = false;
    const merger: TaskMerger = {
      merge: (_task, _signal, commit) => {
        commit();
        committed = true;
        return new Promise<MergeRunResult>((resolve) => {
          release = resolve;
        });
      },
    };
    const { tasks, store } = await setup({ merge: merger });
    try {
      openBasic(tasks, "a");
      driveToMerge(tasks, "a");
      const running = tasks.runMerge("a");
      expect(committed).toBe(true);
      expect(tasks.get("a")?.state).toBe("done");
      expect(tasks.get("a")?.merged).toBe(1);

      const follow = tasks.reply("a", "next part");
      expect(follow.rules.after).toEqual(["a"]);
      expect(tasks.get("a")?.state).toBe("done");
      expect(tasks.get("a")?.merged).toBe(1);
      expect(() => tasks.close("a")).toThrow(TaskStateError);

      release?.({ ok: true });
      const finished = await running;
      expect(finished.state).toBe("done");
      expect(finished.merged).toBe(1);
      expect(finished.head).toBe(1);
    } finally {
      store.close();
    }
  });

  test("changing the queue of a working task is refused when the target queue is full", async () => {
    const { tasks, store } = await setup({ queuePlaces: { x: 1, y: 1 } });
    try {
      openBasic(tasks, "a", { queue: "x" });
      openBasic(tasks, "b", { queue: "y" });
      tasks.start("b");
      tasks.start("a");
      expect(() => tasks.updateRules("a", { queue: "y" })).toThrow(TaskStartRefusedError);
      expect(tasks.get("a")?.rules.queue).toBe("x");
      expect(tasks.queuePlacesUsed("x")).toBe(1);
      expect(tasks.queuePlacesUsed("y")).toBe(1);

      tasks.finishWork("b");
      tasks.checkPassed("b");
      tasks.completeMerge("b");
      const moved = tasks.updateRules("a", { queue: "y" });
      expect(moved.rules.queue).toBe("y");
      expect(tasks.queuePlacesUsed("x")).toBe(0);
      expect(tasks.queuePlacesUsed("y")).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a follow-up opened by a reply to a done repeating task does not repeat", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", {
        start: { kind: "repeat", everyMs: 60_000, from: 1_000 },
      });
      tasks.confirm("a");
      const opened = tasks.fireRepeats().opened;
      const run = opened[0];
      if (run === undefined) throw new Error("the repeating task opened no run");
      driveToDone(tasks, run.id);
      expect(tasks.get(run.id)?.state).toBe("done");
      const follow = tasks.reply(run.id, "one more run");
      expect(follow.rules.start).toBeUndefined();
      expect(follow.rules.after).toEqual([run.id]);
      expect(follow.state).toBe("queued");
    } finally {
      store.close();
    }
  });
});

describe("rework 3 regressions", () => {
  test("queue capacity has one source and a pending check change waits for a place", async () => {
    const { tasks, store } = await setup({ queuePlaces: { q: 1 } });
    try {
      openBasic(tasks, "a", { queue: "q", doneBy: "accept" });
      openBasic(tasks, "b", { queue: "q" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      tasks.start("b");
      expect(tasks.queuePlacesUsed("q")).toBe(1);

      const changed = tasks.updateRules("a", { checks: ["new check"] });
      expect(changed.state).toBe("queued");
      expect(changed.step).toBe("check");
      expect(changed.reason).toBe("checks changed, run again");
      expect(tasks.queuePlacesUsed("q")).toBe(1);

      tasks.finishWork("b");
      tasks.checkPassed("b");
      tasks.completeMerge("b");
      expect(tasks.queuePlacesUsed("q")).toBe(0);
      const started = tasks.startNext("q");
      expect(started?.id).toBe("a");
      expect(started?.step).toBe("check");
      expect(started?.reason).toBeUndefined();
      expect(tasks.queuePlacesUsed("q")).toBe(1);
    } finally {
      store.close();
    }
  });

  test("changed code accumulates across work rounds until a merge", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "after-check-failure");
      tasks.start("after-check-failure");
      tasks.finishWork("after-check-failure");
      expect(tasks.get("after-check-failure")?.changed).toBe(true);
      tasks.checkFailed("after-check-failure", "fix test");
      tasks.finishWork("after-check-failure", { changed: false });
      const failedRound = tasks.get("after-check-failure");
      expect(failedRound?.changed).toBe(true);
      expect(failedRound?.result).toBeUndefined();
      expect(tasks.checkPassed("after-check-failure").step).toBe("merge");
      const merged = tasks.completeMerge("after-check-failure");
      expect(merged.state).toBe("done");
      expect(merged.head).toBe(2);
      expect(merged.merged).toBe(2);

      openBasic(tasks, "after-reply", { doneBy: "accept" });
      tasks.start("after-reply");
      tasks.finishWork("after-reply");
      expect(tasks.checkPassed("after-reply").state).toBe("pending");
      tasks.reply("after-reply", "keep the first change");
      tasks.start("after-reply");
      tasks.finishWork("after-reply", { changed: false });
      expect(tasks.get("after-reply")?.changed).toBe(true);
      expect(tasks.checkPassed("after-reply").state).toBe("pending");
      tasks.accept("after-reply", "person");
      const replied = tasks.completeMerge("after-reply");
      expect(replied.state).toBe("done");
      expect(replied.head).toBe(2);
      expect(replied.merged).toBe(2);

      openBasic(tasks, "after-conflict");
      driveToMerge(tasks, "after-conflict");
      tasks.mergeConflicted("after-conflict", "conflict");
      tasks.start("after-conflict");
      tasks.finishWork("after-conflict", { changed: false });
      expect(tasks.get("after-conflict")?.changed).toBe(true);
      expect(tasks.checkPassed("after-conflict").step).toBe("merge");
      const conflicted = tasks.completeMerge("after-conflict");
      expect(conflicted.state).toBe("done");
      expect(conflicted.head).toBe(2);
      expect(conflicted.merged).toBe(2);

      openBasic(tasks, "no-code", { checks: [] });
      tasks.start("no-code");
      tasks.finishWork("no-code", { changed: false, result: "reviewed" });
      tasks.checkFailed("no-code", "again");
      tasks.finishWork("no-code", { changed: false, result: "reviewed again" });
      expect(tasks.get("no-code")?.changed).toBe(false);
      const reviewed = tasks.checkPassed("no-code");
      expect(reviewed.state).toBe("done");
      expect(reviewed.merged).toBe(-1);
      expect(reviewed.result).toBe("reviewed again");
    } finally {
      store.close();
    }
  });

  test("a reply during prepare cancels the earlier run so its outcome is ignored", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "d");
      const started = tasks.start("d", { prepare: true });
      expect(started.prepareRun).toBe(1);
      const replied = tasks.reply("d", "also X");
      expect(replied.state).toBe("working");
      expect(replied.step).toBe("prepare");
      expect(replied.prepareRun).toBe(2);
      expect(replied.prepareCancelled).toBe(true);

      const stale = tasks.prepareNothingToDo("d", "nothing to do", started.prepareRun);
      expect(stale.state).toBe("working");
      expect(stale.step).toBe("prepare");
      expect(stale.head).toBe(0);
      const untagged = tasks.prepareNothingToDo("d", "nothing to do");
      expect(untagged.state).toBe("working");
      expect(untagged.step).toBe("prepare");
      expect(untagged.head).toBe(0);

      const current = tasks.prepareNothingToDo("d", "nothing again", replied.prepareRun);
      expect(current.state).toBe("done");
      expect(current.result).toBe("nothing again");
      expect(current.head).toBe(0);
    } finally {
      store.close();
    }
  });

  test("the closed-earlier reason is recomputed on an after change whatever head is", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      expect(tasks.get("a")?.head).toBe(1);

      openBasic(tasks, "x");
      tasks.close("x");
      const closed = tasks.setAfter("a", ["x"]);
      expect(closed.state).toBe("pending");
      expect(closed.reason).toBe("after task x was closed");
      expect(closed.head).toBe(1);

      const cleared = tasks.setAfter("a", []);
      expect(cleared.state).toBe("queued");
      expect(cleared.reason).toBe('waiting for a place in queue "default"');
    } finally {
      store.close();
    }
  });
});

describe("rework 4 regressions", () => {
  test("changing checks on a pending task respects its dependencies and never-worked state", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "closed");
      tasks.close("closed");
      openBasic(tasks, "waits-on-closed", { after: ["closed"] });
      const closedChange = tasks.updateRules("waits-on-closed", {
        checks: ["new check"],
      });
      expect(closedChange.state).toBe("pending");
      expect(closedChange.step).toBeUndefined();
      expect(closedChange.reason).toBe("after task closed was closed");
      expect(closedChange.checked).toBe(-1);
      expect(() => tasks.checkPassed("waits-on-closed")).toThrow(TaskStateError);

      tasks.open({
        id: "bot-waits",
        owner: BOT,
        opener: { type: "session", id: "s1" },
        message: "bot work",
        rules: {
          after: ["closed"],
          queue: "bots",
          checks: ["old"],
          doneBy: "checks",
        },
      });
      const botChange = tasks.updateRules("bot-waits", { checks: ["new"] });
      expect(botChange.state).toBe("pending");
      expect(botChange.step).toBeUndefined();
      expect(botChange.reason).toBe("after task closed was closed");
      expect(tasks.get("bot-waits")?.state).toBe("pending");

      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      openBasic(tasks, "z");
      tasks.setAfter("a", ["z"]);
      const waiting = tasks.updateRules("a", { checks: ["new check"] });
      expect(waiting.state).toBe("queued");
      expect(waiting.step).toBe("check");
      expect(waiting.reason).toBe("waiting for tasks: z");
      expect(waiting.checked).toBe(-1);
      expect(tasks.queuePlacesUsed("default")).toBe(0);
      expect(() => tasks.start("a")).toThrow(TaskStartRefusedError);
      expect(tasks.get("a")?.state).toBe("queued");

      driveToDone(tasks, "z");
      const started = tasks.start("a");
      expect(started.state).toBe("working");
      expect(started.step).toBe("check");
      expect(started.head).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a reply to a task queued at check works on the reply before checking", async () => {
    const { tasks, store } = await setup({ queuePlaces: { q: 1 } });
    try {
      openBasic(tasks, "a", { queue: "q", doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      openBasic(tasks, "b", { queue: "q" });
      tasks.start("b");
      expect(tasks.queuePlacesUsed("q")).toBe(1);

      const changed = tasks.updateRules("a", { checks: ["new check"] });
      expect(changed.state).toBe("queued");
      expect(changed.step).toBe("check");
      const replied = tasks.reply("a", "also X");
      expect(replied.state).toBe("queued");
      expect(replied.step).toBeUndefined();
      expect(replied.messages.at(-1)?.text).toBe("also X");

      tasks.close("b");
      expect(tasks.queuePlacesUsed("q")).toBe(0);
      const started = tasks.start("a");
      expect(started.state).toBe("working");
      expect(started.step).toBe("work");
      expect(started.head).toBe(1);
      tasks.finishWork("a");
      expect(tasks.get("a")?.head).toBe(2);
      expect(tasks.get("a")?.step).toBe("check");
      expect(tasks.checkPassed("a").state).toBe("pending");
      tasks.accept("a", "person");
      const done = tasks.completeMerge("a");
      expect(done.state).toBe("done");
      expect(done.head).toBe(2);
      expect(done.merged).toBe(2);
      expect(done.messages.at(-1)?.text).toBe("also X");
    } finally {
      store.close();
    }
  });

  test("after a prepare conflict the next round runs prepare first", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      tasks.start("a", { prepare: true });
      const conflicted = tasks.prepareConflicted("a", "conflict in README.md");
      expect(conflicted.state).toBe("working");
      expect(conflicted.step).toBe("work");
      expect(conflicted.prepareAgain).toBe(true);

      const replied = tasks.reply("a", "go on");
      expect(replied.step).toBe("prepare");
      expect(replied.prepareRun).toBe(2);
      expect(tasks.finishPrepare("a").step).toBe("work");
      expect(tasks.get("a")?.prepareAgain).toBeUndefined();

      openBasic(tasks, "b");
      tasks.start("b", { prepare: true });
      tasks.prepareConflicted("b", "conflict in README.md");
      tasks.finishWork("b");
      const retried = tasks.checkFailed("b", "check failed");
      expect(retried.state).toBe("working");
      expect(retried.step).toBe("prepare");
      expect(retried.prepareRun).toBe(2);

      openBasic(tasks, "c");
      tasks.start("c", { prepare: true });
      tasks.prepareConflicted("c", "conflict in README.md");
      const restarted = tasks.restartPrepare("c");
      expect(restarted.step).toBe("prepare");
      expect(restarted.prepareRun).toBe(2);
    } finally {
      store.close();
    }
  });
});

describe("task gaps from the T-0006 review", () => {
  test("a check change on a pending task waits for its start time before taking a place", async () => {
    const { tasks, store, setNow } = await setup({ queuePlaces: { q: 1 } });
    try {
      openBasic(tasks, "a", { queue: "q", doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");

      setNow(2_000);
      const changed = tasks.updateRules("a", {
        checks: ["new check"],
        start: { kind: "at", at: 5_000 },
      });
      expect(changed.state).toBe("queued");
      expect(changed.step).toBe("check");
      expect(changed.reason).toBe("starts at 5000");
      expect(tasks.queuePlacesUsed("q")).toBe(0);
      expect(() => tasks.start("a")).toThrow(TaskStartRefusedError);
      expect(tasks.get("a")?.state).toBe("queued");

      setNow(5_000);
      const started = tasks.start("a");
      expect(started.state).toBe("working");
      expect(started.step).toBe("check");
      expect(started.head).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a check change on an accepted task waiting to merge keeps a check step", async () => {
    const { tasks, store } = await setup({ queuePlaces: { q: 1 } });
    try {
      openBasic(tasks, "a", { queue: "q", doneBy: "accept" });
      openBasic(tasks, "c", { queue: "q" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      tasks.start("c");
      tasks.finishWork("c");
      expect(tasks.checkPassed("c").step).toBe("merge");

      const accepted = tasks.accept("a", "person");
      expect(accepted.state).toBe("queued");
      expect(accepted.reason).toBe("waiting to merge");
      expect(accepted.accepted).toBe(true);

      const changed = tasks.updateRules("a", { checks: ["new check"] });
      expect(changed.state).toBe("queued");
      expect(changed.step).toBe("check");
      expect(changed.head).toBe(1);
      expect(changed.checked).toBe(-1);
      expect(changed.accepted).toBe(false);

      tasks.close("c");
      const started = tasks.startNext("q");
      expect(started?.id).toBe("a");
      expect(started?.step).toBe("check");
      expect(started?.head).toBe(1);
      expect(tasks.get("a")?.step).toBe("check");
    } finally {
      store.close();
    }
  });

  test("a reply cleared before a check change is still worked on before checking", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      const replied = tasks.reply("a", "also change the docs");
      expect(replied.state).toBe("queued");
      expect(replied.step).toBeUndefined();

      const changed = tasks.updateRules("a", { checks: ["new check"] });
      expect(changed.state).toBe("queued");
      expect(changed.step).toBeUndefined();
      expect(changed.head).toBe(1);

      const started = tasks.startNext("default");
      expect(started?.id).toBe("a");
      expect(started?.step).toBe("work");
      expect(started?.head).toBe(1);
      tasks.finishWork("a");
      expect(tasks.get("a")?.head).toBe(2);
      expect(tasks.checkPassed("a").state).toBe("pending");
      tasks.accept("a", "person");
      const done = tasks.completeMerge("a");
      expect(done.state).toBe("done");
      expect(done.head).toBe(2);
      expect(done.merged).toBe(2);
    } finally {
      store.close();
    }
  });

  test("closing an earlier task makes every task after it pending with that reason", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "waiting", { doneBy: "accept" });
      tasks.start("waiting");
      tasks.finishWork("waiting");
      expect(tasks.checkPassed("waiting").state).toBe("pending");
      expect(tasks.get("waiting")?.reason).toBe("waiting for you to accept the task");
      openBasic(tasks, "x");
      tasks.setAfter("waiting", ["x"]);
      expect(tasks.get("waiting")?.state).toBe("pending");
      tasks.close("x");

      const pending = tasks.get("waiting");
      expect(pending?.state).toBe("pending");
      expect(pending?.reason).toBe("after task x was closed");
      expect(pending?.step).toBeUndefined();
      expect(() => tasks.accept("waiting", "person")).toThrow("after task x was closed");
      expect(tasks.get("waiting")?.state).toBe("pending");
      expect(tasks.get("waiting")?.merged).toBe(-1);
      const waived = tasks.reply("waiting", "go on without x");
      expect(waived.state).toBe("queued");
      expect(waived.waived).toEqual(["x"]);

      openBasic(tasks, "failed", { doneBy: "accept" });
      tasks.start("failed");
      tasks.finishWork("failed");
      tasks.checkFailed("failed", "bad");
      tasks.finishWork("failed");
      expect(tasks.checkFailed("failed", "bad again").state).toBe("pending");
      openBasic(tasks, "y");
      tasks.setAfter("failed", ["y"]);
      tasks.close("y");
      expect(tasks.get("failed")?.state).toBe("pending");
      expect(tasks.get("failed")?.reason).toBe("after task y was closed");
    } finally {
      store.close();
    }
  });

  test("go on without it is recorded per closed task, so a newly added closed task makes it pending again", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      openBasic(tasks, "c");
      tasks.close("a");
      tasks.close("c");
      const b = openBasic(tasks, "b", { after: ["a"] });
      expect(b.state).toBe("pending");
      expect(b.reason).toBe("after task a was closed");

      const waivedA = tasks.reply("b", "go on without a");
      expect(waivedA.state).toBe("queued");
      expect(waivedA.waived).toEqual(["a"]);
      expect(tasks.canStart("b").ok).toBe(true);

      const added = tasks.setAfter("b", ["a", "c"]);
      expect(added.state).toBe("pending");
      expect(added.reason).toBe("after task c was closed");
      expect(added.waived).toEqual(["a"]);
      expect(tasks.canStart("b").ok).toBe(false);

      const waivedBoth = tasks.reply("b", "go on without c too");
      expect(waivedBoth.state).toBe("queued");
      expect(waivedBoth.waived).toEqual(["a", "c"]);
      expect(tasks.canStart("b")).toEqual({ ok: true });
    } finally {
      store.close();
    }
  });
});

describe("task ids", () => {
  test("a new task's id is YYMMDD-xxxx from the local date of the injected clock", async () => {
    const { tasks, store, setNow } = await setup({ newId: undefined });
    try {
      setNow(new Date(2026, 11, 16, 23, 30, 0).getTime());
      const first = tasks.open({
        owner: PROJECT,
        opener: OPENER,
        message: "first",
        rules: { queue: "default" },
      });
      expect(first.id).toMatch(/^\d{6}-[23456789abcdefghjkmnpqrstuvwxyz]{4}$/);
      expect(first.id.startsWith("261216-")).toBe(true);

      setNow(new Date(2027, 0, 5, 0, 15, 0).getTime());
      const second = tasks.open({
        owner: PROJECT,
        opener: OPENER,
        message: "second",
        rules: { queue: "default" },
      });
      expect(second.id).toMatch(/^\d{6}-[23456789abcdefghjkmnpqrstuvwxyz]{4}$/);
      expect(second.id.startsWith("270105-")).toBe(true);
    } finally {
      store.close();
    }
  });

  test("a collision with an existing id generates another id", async () => {
    const forced = ["261216-k3m9", "261216-k3m9", "261216-k3m9", "261216-abcd"];
    let index = 0;
    const { tasks, store } = await setup({
      newId: () => {
        const id = forced[index];
        index += 1;
        if (id === undefined) throw new Error("ran out of forced ids");
        return id;
      },
    });
    try {
      tasks.open({
        id: "261216-k3m9",
        owner: BOT,
        opener: OPENER,
        message: "existing",
        rules: { queue: "bots" },
      });
      const next = tasks.open({
        owner: PROJECT,
        opener: OPENER,
        message: "new",
        rules: { queue: "default" },
      });
      expect(next.id).toBe("261216-abcd");
      expect(tasks.list().map((task) => task.id).sort()).toEqual([
        "261216-abcd",
        "261216-k3m9",
      ]);
    } finally {
      store.close();
    }
  });

  test("running out of id attempts fails with a clear error", async () => {
    const { tasks, store } = await setup({ newId: () => "261216-k3m9" });
    try {
      openBasic(tasks, "261216-k3m9");
      expect(() =>
        tasks.open({
          owner: PROJECT,
          opener: OPENER,
          message: "new",
          rules: { queue: "default" },
        }),
      ).toThrow("could not generate a unique task id after 100 attempts");
      expect(tasks.list()).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("an existing task-<uuid> task still reads, replies and closes", async () => {
    const oldId = "task-38004820-a58c-4988-a3cb-8cb6c7c5a369";
    const { tasks, store, setNow } = await setup();
    try {
      tasks.open({
        id: oldId,
        owner: PROJECT,
        opener: OPENER,
        message: "old task",
        rules: { queue: "default" },
      });
      setNow(2_000);
      expect(tasks.get(oldId)?.id).toBe(oldId);
      const replied = tasks.reply(oldId, "a later message");
      expect(replied.id).toBe(oldId);
      expect(replied.messages.map((message) => message.text)).toEqual([
        "old task",
        "a later message",
      ]);
      const closed = tasks.close(oldId);
      expect(closed.id).toBe(oldId);
      expect(closed.state).toBe("closed");
    } finally {
      store.close();
    }
  });
});
