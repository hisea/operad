import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import {
  TaskAuthorisationError,
  TaskStartRefusedError,
  TaskStateError,
  openStore,
  openTasks,
  type CheckRunResult,
  type MergeRunResult,
  type TaskCheckRunner,
  type TaskMerger,
  type Tasks,
  type TasksOptions,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;

function passingChecks(): TaskCheckRunner {
  return { run: () => ({ passed: true }) };
}

function passingMerge(): TaskMerger {
  return { merge: () => ({ ok: true }) };
}

async function setup(options: Partial<TasksOptions> = {}): Promise<{
  tasks: Tasks;
  store: ReturnType<typeof openStore>;
}> {
  const path = join(await tempRoot(), "invariants.sqlite");
  const store = openStore({ path });
  let next = 1;
  const hasQueueSettings =
    options.projectSettings !== undefined ||
    options.queues !== undefined ||
    options.projectQueues !== undefined ||
    options.queueSettings !== undefined ||
    options.projectQueueSettings !== undefined;
  const queuePlaces = options.queuePlaces ?? {};
  const queueNames = new Set(["q", ...Object.keys(queuePlaces)]);
  const queues = Object.fromEntries(
    [...queueNames].map((name) => [
      name,
      { agents: ["fake"], places: queuePlaces[name] ?? 100 },
    ]),
  );
  const tasks = openTasks({
    store,
    clock: () => 1_000,
    newId: () => `t${next++}`,
    checks: passingChecks(),
    merge: passingMerge(),
    ...(hasQueueSettings
      ? {}
      : { projectSettings: { defaultQueue: "q", queues } }),
    ...(options.agents === undefined &&
    options.agentsSettings === undefined &&
    options.agentSettings === undefined &&
    options.agentLimiter === undefined &&
    options.limiter === undefined
      ? {
          agents: {
            agents: {
              fake: { sessions: 100, wallTimeSecs: 100, stallSecs: 10 },
            },
          },
        }
      : {}),
    ...options,
  });
  return { tasks, store };
}

function open(
  tasks: Tasks,
  id: string,
  rules: Partial<Parameters<Tasks["open"]>[0]["rules"] & object> = {},
): void {
  tasks.open({
    id,
    owner: PROJECT,
    opener: OPENER,
    message: `do ${id}`,
    rules: {
      queue: "q",
      checks: ["check"],
      doneBy: "checks",
      ...rules,
    },
  });
}

async function runToDone(tasks: Tasks, id: string): Promise<void> {
  tasks.start(id);
  tasks.finishWork(id);
  await tasks.runChecks(id);
  if (tasks.get(id)?.state === "pending") {
    tasks.accept(id, "person");
  }
  await tasks.runMerge(id);
}

/** DepsOnMain: work starts only on top of the tasks it comes after. */
function assertDepsOnMain(tasks: Tasks): void {
  for (const task of tasks.list()) {
    if (task.state !== "working" && task.state !== "done" && task.head === 0) continue;
    for (const depId of task.rules.after) {
      const dep = tasks.get(depId);
      expect(dep).toBeDefined();
      const merged = dep?.merged ?? -1;
      expect(merged >= 0 || task.waived.includes(depId)).toBe(true);
    }
  }
}

/** CheckedOnMain: what reaches main passed its checks. */
function assertCheckedOnMain(tasks: Tasks): void {
  for (const task of tasks.list()) {
    if (task.merged < 0) continue;
    expect(task.merged).toBeLessThanOrEqual(task.checked);
  }
}

/** Authorised: main only gets a task a person accepted or pre-authorised. */
function assertAuthorised(tasks: Tasks): void {
  for (const task of tasks.list()) {
    if (task.merged < 0) continue;
    const authorised =
      task.accepted ||
      task.rules.doneBy === "checks" ||
      (task.rules.openerAuthorised && task.acceptedBy === "opener");
    expect(authorised).toBe(true);
  }
}

/** DoneIsLatest: a done task's last instruction reached main. */
function assertDoneIsLatest(tasks: Tasks): void {
  for (const task of tasks.list()) {
    if (task.state !== "done") continue;
    if (task.owner.type !== "project" || task.changed === false) continue;
    expect(task.merged).toBe(task.head);
  }
}

/** QueueCap: a queue never holds more than its places. */
function assertQueueCap(tasks: Tasks, queue: string, cap: number): void {
  expect(tasks.queuePlacesUsed(queue)).toBeLessThanOrEqual(cap);
}

test("DepsOnMain: a task never starts or finishes before the tasks it comes after are done", async () => {
  const { tasks, store } = await setup();
  try {
    open(tasks, "a");
    open(tasks, "b", { after: ["a"] });
    expect(() => tasks.start("b")).toThrow(TaskStartRefusedError);
    assertDepsOnMain(tasks);

    await runToDone(tasks, "a");
    assertDepsOnMain(tasks);
    tasks.start("b");
    assertDepsOnMain(tasks);
    tasks.finishWork("b");
    assertDepsOnMain(tasks);
    await tasks.runChecks("b");
    expect(tasks.get("b")?.step).toBe("merge");
    assertDepsOnMain(tasks);
    await tasks.runMerge("b");
    expect(tasks.get("b")?.state).toBe("done");
    assertDepsOnMain(tasks);

    open(tasks, "c");
    open(tasks, "d", { after: ["c"] });
    tasks.close("c");
    expect(tasks.get("d")?.state).toBe("pending");
    tasks.reply("d", "go on without c");
    tasks.start("d");
    assertDepsOnMain(tasks);
    tasks.finishWork("d");
    await tasks.runChecks("d");
    await tasks.runMerge("d");
    expect(tasks.get("d")?.state).toBe("done");
    assertDepsOnMain(tasks);
  } finally {
    store.close();
  }
});

test("CheckedOnMain: nothing merges before its checks pass on the latest work", async () => {
  const { tasks, store } = await setup();
  try {
    open(tasks, "a", { doneBy: "accept" });
    tasks.start("a");
    tasks.finishWork("a");
    tasks.checkFailed("a", "test failed");
    expect(tasks.get("a")?.state).toBe("working");
    expect(tasks.get("a")?.step).toBe("work");
    expect(() => tasks.accept("a", "person")).toThrow(TaskStateError);
    assertCheckedOnMain(tasks);

    tasks.finishWork("a");
    expect(tasks.get("a")?.head).toBe(2);
    await tasks.runChecks("a");
    expect(tasks.get("a")?.state).toBe("pending");
    expect(tasks.get("a")?.checked).toBe(2);
    assertCheckedOnMain(tasks);
    tasks.accept("a", "person");
    await tasks.runMerge("a");
    const done = tasks.get("a");
    expect(done?.state).toBe("done");
    expect(done?.merged).toBe(2);
    expect(done?.checked).toBe(2);
    assertCheckedOnMain(tasks);

    open(tasks, "b");
    await runToDone(tasks, "b");
    assertCheckedOnMain(tasks);
  } finally {
    store.close();
  }
});

test("Authorised: main only gets a task accepted by a person or an authorised opener", async () => {
  const { tasks, store } = await setup();
  try {
    open(tasks, "person-only", { doneBy: "accept", openerAuthorised: false });
    tasks.start("person-only");
    tasks.finishWork("person-only");
    await tasks.runChecks("person-only");
    expect(tasks.get("person-only")?.state).toBe("pending");
    expect(() => tasks.accept("person-only", "opener")).toThrow(TaskAuthorisationError);
    expect(tasks.get("person-only")?.merged).toBe(-1);
    assertAuthorised(tasks);
    tasks.accept("person-only", "person");
    await tasks.runMerge("person-only");
    expect(tasks.get("person-only")?.state).toBe("done");
    assertAuthorised(tasks);

    open(tasks, "opener", { doneBy: "accept", openerAuthorised: true });
    tasks.start("opener");
    tasks.finishWork("opener");
    await tasks.runChecks("opener");
    tasks.accept("opener", "opener");
    await tasks.runMerge("opener");
    expect(tasks.get("opener")?.state).toBe("done");
    assertAuthorised(tasks);

    open(tasks, "itself", { doneBy: "checks" });
    await runToDone(tasks, "itself");
    expect(tasks.get("itself")?.state).toBe("done");
    assertAuthorised(tasks);

    expect(tasks.list().filter((task) => task.merged >= 0)).toHaveLength(3);
  } finally {
    store.close();
  }
});

test("DoneIsLatest: a done task's last instruction is what reached main", async () => {
  const releases: ((result: MergeRunResult) => void)[] = [];
  let calls = 0;
  const merger: TaskMerger = {
    merge: () => {
      calls += 1;
      return new Promise<MergeRunResult>((resolve) => {
        releases.push(resolve);
      });
    },
  };
  const { tasks, store } = await setup({ merge: merger });
  try {
    open(tasks, "a", { doneBy: "checks" });
    tasks.start("a");
    tasks.finishWork("a");
    await tasks.runChecks("a");
    expect(tasks.get("a")?.step).toBe("merge");

    const firstMerge = tasks.runMerge("a");
    expect(calls).toBe(1);
    const replied = tasks.reply("a", "change it before merging");
    expect(replied.state).toBe("queued");
    expect(replied.step).toBeUndefined();
    releases[0]?.({ ok: true });
    await firstMerge;
    expect(tasks.get("a")?.state).toBe("queued");
    expect(tasks.get("a")?.merged).toBe(-1);

    tasks.start("a");
    tasks.finishWork("a");
    await tasks.runChecks("a");
    const secondMerge = tasks.runMerge("a");
    expect(calls).toBe(2);
    releases[1]?.({ ok: true });
    await secondMerge;
    const done = tasks.get("a");
    expect(done?.state).toBe("done");
    expect(done?.head).toBe(2);
    expect(done?.merged).toBe(2);
    assertDoneIsLatest(tasks);

    const follow = tasks.reply("a", "one more thing");
    expect(follow.rules.after).toEqual(["a"]);
    expect(follow.state).toBe("queued");
    expect(tasks.get("a")?.state).toBe("done");
    assertDoneIsLatest(tasks);
  } finally {
    store.close();
  }
});

test("QueueCap: a queue never holds more places than it has", async () => {
  const { tasks, store } = await setup({ queuePlaces: { q: 1 } });
  try {
    open(tasks, "a");
    open(tasks, "b");
    open(tasks, "c");

    expect(tasks.startNext("q")?.id).toBe("a");
    assertQueueCap(tasks, "q", 1);
    expect(tasks.startNext("q")).toBeUndefined();
    assertQueueCap(tasks, "q", 1);
    expect(() => tasks.start("b")).toThrow(TaskStartRefusedError);
    assertQueueCap(tasks, "q", 1);

    tasks.finishWork("a");
    tasks.checkFailed("a", "red");
    tasks.finishWork("a");
    expect(tasks.checkFailed("a", "red again").state).toBe("pending");
    expect(tasks.queuePlacesUsed("q")).toBe(0);
    assertQueueCap(tasks, "q", 1);

    expect(tasks.startNext("q")?.id).toBe("b");
    assertQueueCap(tasks, "q", 1);
    tasks.finishWork("b");
    await tasks.runChecks("b");
    expect(tasks.get("b")?.step).toBe("merge");
    assertQueueCap(tasks, "q", 1);
    await tasks.runMerge("b");
    expect(tasks.get("b")?.state).toBe("done");
    assertQueueCap(tasks, "q", 1);

    expect(tasks.startNext("q")?.id).toBe("c");
    assertQueueCap(tasks, "q", 1);
  } finally {
    store.close();
  }
});

test("checks and merge fakes report their results through the module", async () => {
  const outcomes: CheckRunResult[] = [{ passed: false, reason: "red" }, { passed: true }];
  let index = 0;
  const checks: TaskCheckRunner = {
    run: () => outcomes[index++] ?? { passed: true },
  };
  const merges: MergeRunResult[] = [
    { ok: false, conflict: "conflict" },
    { ok: true },
  ];
  let mergeIndex = 0;
  const merge: TaskMerger = {
    merge: () => merges[mergeIndex++] ?? { ok: true },
  };
  const { tasks, store } = await setup({ checks, merge });
  try {
    open(tasks, "a");
    tasks.start("a");
    tasks.finishWork("a");
    const failed = await tasks.runChecks("a");
    expect(failed.step).toBe("work");
    tasks.finishWork("a");
    const passed = await tasks.runChecks("a");
    expect(passed.step).toBe("merge");
    const conflicted = await tasks.runMerge("a");
    expect(conflicted.state).toBe("queued");
    expect(conflicted.reason).toBe('waiting for a place in queue "q"');
    expect(conflicted.messages.at(-1)?.text).toBe("conflict");
    tasks.start("a");
    tasks.finishWork("a");
    await tasks.runChecks("a");
    const done = await tasks.runMerge("a");
    expect(done.state).toBe("done");
    expect(done.merged).toBe(done.head);
  } finally {
    store.close();
  }
});
