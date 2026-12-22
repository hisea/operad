import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MergeCancelledError,
  TaskClosedError,
  TaskCycleError,
  TaskStartRefusedError,
  TaskStateError,
  UnknownAfterTaskError,
  openStore,
  openTasks,
  type MergeRunResult,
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
  const hasQueueSettings = options.projectSettings !== undefined;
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
    options.agents !== undefined || options.agentLimiter !== undefined;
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

describe("what is stored of a task", () => {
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

  test("work, a failed check, more work, acceptance and merge are all stored", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a", { doneBy: "accept" });
      tasks.start("a");
      tasks.finishWork("a", { result: "old result" });
      tasks.checkFailed("a", "red");
      expect(tasks.get("a")).toMatchObject({ state: "working", step: "work", fails: 1, lastFailure: "red" });
      // A round that changed nothing keeps the changes of the round before, and no earlier result.
      tasks.finishWork("a", { changed: false });
      expect(tasks.get("a")).toMatchObject({ head: 2, changed: true });
      expect(tasks.get("a")?.result).toBeUndefined();
      expect(tasks.checkPassed("a")).toMatchObject({ state: "pending", fails: 0, checked: 2 });
      expect(tasks.accept("a", "person")).toMatchObject({ state: "working", step: "merge", acceptedBy: "person" });
      expect(tasks.completeMerge("a")).toMatchObject({ state: "done", head: 2, merged: 2 });

      const follow = tasks.reply("a", "now the next part");
      expect(follow.rules.after).toEqual(["a"]);
      expect(tasks.get("a")?.messages).toHaveLength(1);

      openBasic(tasks, "b");
      tasks.start("b");
      tasks.finishWork("b");
      tasks.checkFailed("b", "red");
      tasks.finishWork("b");
      expect(tasks.checkFailed("b", "red again")).toMatchObject({ state: "pending", fails: 2 });
      expect(tasks.reply("b", "try once more")).toMatchObject({ state: "queued", fails: 0 });
      // What was changed before the reply is still to be merged.
      tasks.start("b");
      tasks.finishWork("b", { changed: false });
      expect(tasks.checkPassed("b")).toMatchObject({ step: "merge", changed: true });
      tasks.completeMerge("b");

      openBasic(tasks, "same", { doneBy: "accept", checks: [] });
      tasks.start("same");
      expect(tasks.finishWork("same", { changed: false })).toMatchObject({ state: "done", result: "do same", merged: -1 });
    } finally {
      store.close();
    }
  });
});

describe("events that read and write other stored tasks", () => {
  test("a task starts only when the tasks before it are done, and a refused rule stores nothing", async () => {
    const { tasks, store } = await setup();
    try {
      expect(() => openBasic(tasks, "t", { after: ["missing"] })).toThrow(UnknownAfterTaskError);
      expect(tasks.list()).toEqual([]);
      openBasic(tasks, "a");
      openBasic(tasks, "b", { after: ["a"] });
      expect(() => tasks.updateRules("a", { after: ["b"] })).toThrow(TaskCycleError);
      expect(() => tasks.updateRules("a", { after: ["missing"] })).toThrow(UnknownAfterTaskError);
      expect(tasks.get("a")?.rules.after).toEqual([]);
      expect(tasks.canStart("b")).toEqual({ ok: false, reason: "waiting for tasks: a", blockedBy: "after" });
      expect(() => tasks.start("b")).toThrow(TaskStartRefusedError);
      expect(tasks.reply("b", "also the docs")).toMatchObject({ state: "queued", reason: "waiting for tasks: a" });
      driveToDone(tasks, "a");
      expect(tasks.start("b").state).toBe("working");
    } finally {
      store.close();
    }
  });

  test("closing a task makes every stored task after it wait for the person", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      openBasic(tasks, "c");
      openBasic(tasks, "b", { after: ["a"] });
      openBasic(tasks, "accepting", { doneBy: "accept" });
      tasks.start("accepting");
      tasks.finishWork("accepting");
      tasks.checkPassed("accepting");
      tasks.updateRules("accepting", { after: ["a"] });
      driveToMerge(tasks, "c");
      openBasic(tasks, "worked", { doneBy: "accept" });
      tasks.start("worked");
      tasks.finishWork("worked");
      tasks.checkPassed("worked");

      tasks.close("a");
      for (const id of ["b", "accepting"]) {
        expect(tasks.get(id)).toMatchObject({ state: "pending", reason: "after task a was closed" });
      }
      expect(() => tasks.accept("accepting", "person")).toThrow("after task a was closed");
      // The reason goes with the rule, also once there is work.
      expect(tasks.updateRules("accepting", { after: [] })).toMatchObject({ state: "queued", head: 1 });

      // A task with work that now comes after a closed one says so.
      expect(tasks.updateRules("worked", { after: ["a"] })).toMatchObject({ state: "pending", head: 1, reason: "after task a was closed" });

      // A merge that is closed ends for good.
      expect(tasks.close("c")).toMatchObject({ state: "closed", merged: -1 });
      expect(() => tasks.completeMerge("c")).toThrow(TaskStateError);
      expect(() => tasks.reply("c", "later")).toThrow(TaskClosedError);
      expect(() => tasks.close("c")).toThrow(TaskStateError);

      // Going on without one closed task says nothing about another added later.
      expect(tasks.reply("b", "go on without a")).toMatchObject({ state: "queued", waived: ["a"] });
      expect(tasks.updateRules("b", { after: ["a", "c"] })).toMatchObject({
        state: "pending",
        reason: "after task c was closed",
        waived: ["a"],
      });
      expect(tasks.updateRules("b", { after: [] })).toMatchObject({ state: "queued" });
    } finally {
      store.close();
    }
  });

  test("places are counted over the stored tasks: a pending task and a merge hold none", async () => {
    const { tasks, store, setNow } = await setup({ queuePlaces: { q: 1, other: 1 } });
    try {
      openBasic(tasks, "a", { queue: "q", doneBy: "accept" });
      openBasic(tasks, "b", { queue: "q" });
      openBasic(tasks, "c", { queue: "other", start: { kind: "at", at: 5_000 } });
      expect(tasks.canStart("c")).toEqual({ ok: false, reason: "starts at 5000", blockedBy: "start" });
      setNow(5_000);
      tasks.start("c");

      expect(tasks.startNext("q")?.id).toBe("a");
      expect(() => tasks.start("b")).toThrow(TaskStartRefusedError);
      expect(tasks.get("b")).toMatchObject({ state: "queued", reason: 'queue "q" is full' });
      expect(() => tasks.updateRules("a", { queue: "other" })).toThrow(TaskStartRefusedError);
      expect(tasks.get("a")?.rules.queue).toBe("q");

      tasks.finishWork("a");
      tasks.checkPassed("a");
      expect(tasks.queuePlacesUsed("q")).toBe(0);
      tasks.start("b");
      // New checks wait for the place another task holds.
      expect(tasks.updateRules("a", { checks: ["new"] })).toMatchObject({ state: "queued", step: "check" });
      tasks.close("b");
      expect(tasks.startNext("q")).toMatchObject({ id: "a", step: "check" });
      tasks.checkPassed("a");
      openBasic(tasks, "d", { queue: "q" });
      tasks.start("d");
      // Accepted while the queue is full: it merges without a place.
      expect(tasks.accept("a", "person")).toMatchObject({ state: "working", step: "merge" });
      expect(tasks.queuePlacesUsed("q")).toBe(1);
      tasks.finishWork("d");
      expect(tasks.checkPassed("d")).toMatchObject({ state: "queued", reason: "waiting to merge" });
      expect(tasks.completeMerge("a").state).toBe("done");
    } finally {
      store.close();
    }
  });

  test("new checks put stored work back before its merge", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "at-merge");
      driveToMerge(tasks, "at-merge");
      expect(tasks.updateRules("at-merge", { checks: ["new"] })).toMatchObject({ step: "check", checked: -1, accepted: false });
      expect(() => tasks.completeMerge("at-merge")).toThrow(TaskStateError);

      openBasic(tasks, "waiting", { doneBy: "accept" });
      tasks.start("waiting");
      tasks.finishWork("waiting");
      tasks.checkPassed("waiting");
      expect(tasks.updateRules("waiting", { checks: ["new"] })).toMatchObject({
        state: "working",
        step: "check",
        reason: "checks changed, run again",
        checked: -1,
      });
      expect(() => tasks.accept("waiting", "person")).toThrow(TaskStateError);

      // Replied to before the checks changed: it works on the reply first.
      openBasic(tasks, "replied", { doneBy: "accept" });
      tasks.start("replied");
      tasks.finishWork("replied");
      tasks.checkPassed("replied");
      tasks.reply("replied", "also the docs");
      const changed = tasks.updateRules("replied", { checks: ["new"] });
      expect(changed).toMatchObject({ state: "queued", head: 1 });
      expect(changed.step).toBeUndefined();
      expect(tasks.start("replied")).toMatchObject({ step: "work", head: 1 });

      // Accepted and waiting behind another merge: the new checks run before it merges.
      openBasic(tasks, "merging");
      driveToMerge(tasks, "merging");
      openBasic(tasks, "behind");
      expect(driveToMerge(tasks, "behind")).toMatchObject({ state: "queued", reason: "waiting to merge" });
      expect(tasks.updateRules("behind", { checks: ["new"] })).toMatchObject({ state: "queued", step: "check", accepted: false });
    } finally {
      store.close();
    }
  });

  test("prepare outcomes are stored for the run that is wanted", async () => {
    const { tasks, store } = await setup();
    try {
      openBasic(tasks, "a");
      const started = tasks.start("a", { prepare: true });
      const replied = tasks.reply("a", "also X");
      expect(replied).toMatchObject({ step: "prepare", prepareRun: 2, prepareCancelled: true });
      expect(tasks.prepareNothingToDo("a", "nothing", started.prepareRun).step).toBe("prepare");
      expect(tasks.finishPrepare("a").step).toBe("prepare");
      expect(tasks.prepareNothingToDo("a", "nothing new", replied.prepareRun)).toMatchObject({
        state: "done",
        result: "nothing new",
        head: 0,
      });

      // Work from an earlier round cannot be dropped by a prepare that has nothing to do.
      openBasic(tasks, "worked", { doneBy: "accept" });
      tasks.start("worked");
      tasks.finishWork("worked");
      tasks.checkPassed("worked");
      tasks.reply("worked", "change it");
      tasks.start("worked", { prepare: true });
      expect(() => tasks.prepareNothingToDo("worked", "nothing")).toThrow(TaskStateError);
      expect(tasks.finishPrepare("worked").step).toBe("work");

      // After a conflict in prepare, the next round of each kind prepares first.
      openBasic(tasks, "conflict");
      tasks.start("conflict", { prepare: true });
      expect(tasks.prepareConflicted("conflict", "conflict in README.md")).toMatchObject({ step: "work", prepareAgain: true });
      tasks.finishWork("conflict");
      expect(tasks.checkFailed("conflict", "red")).toMatchObject({ step: "prepare", prepareRun: 2 });
      expect(tasks.finishPrepare("conflict").prepareAgain).toBeUndefined();
      expect(tasks.restartPrepare("conflict")).toMatchObject({ step: "prepare", prepareRun: 3 });
    } finally {
      store.close();
    }
  });
});

describe("checks and merges that run", () => {
  test("the check runner's and the merger's answers drive a task to its end", async () => {
    const checks: TaskCheckRunner = {
      run: (task) =>
        task.id === "same"
          ? { passed: true, reason: "", changed: false }
          : { passed: task.rules.checks.length > 0, reason: "empty checks" },
    };
    const { tasks, store } = await setup({ checks, merge: { merge: () => ({ ok: true }) } });
    try {
      openBasic(tasks, "a");
      tasks.start("a");
      tasks.finishWork("a");
      expect((await tasks.runChecks("a")).step).toBe("merge");
      expect(await tasks.runMerge("a")).toMatchObject({ state: "done", merged: 1 });

      openBasic(tasks, "failed", { checks: [] });
      tasks.start("failed");
      tasks.finishWork("failed");
      expect(await tasks.runChecks("failed")).toMatchObject({ state: "working", step: "work", fails: 1 });

      // The check found nothing changed: there is nothing for the person to accept.
      openBasic(tasks, "same", { doneBy: "accept", checks: [] });
      tasks.start("same");
      tasks.finishWork("same");
      expect(await tasks.runChecks("same")).toMatchObject({ state: "done", result: "do same", merged: -1 });
    } finally {
      store.close();
    }
  });

  test("a check still running is ignored after a reply or new checks", async () => {
    let release: ((result: { passed: boolean }) => void) | undefined;
    const checks: TaskCheckRunner = {
      run: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    };
    const { tasks, store } = await setup({ checks });
    try {
      for (const [id, interrupt, step] of [
        ["replied", () => tasks.reply("replied", "changed the instruction"), "work"],
        ["rechecked", () => tasks.updateRules("rechecked", { checks: ["new"] }), "check"],
      ] as const) {
        openBasic(tasks, id);
        tasks.start(id);
        tasks.finishWork(id);
        const running = tasks.runChecks(id);
        interrupt();
        release?.({ passed: true });
        expect(await running).toMatchObject({ state: "working", step, checked: -1, head: 1, fails: 0 });
      }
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
      // A completion of the merge the reply cancelled is refused, with or without its revision.
      expect(() => tasks.completeMerge("a", 1)).toThrow(TaskStateError);
      expect(() => tasks.completeMerge("a")).toThrow(TaskStateError);
      expect(tasks.get("a")?.state).toBe("queued");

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
