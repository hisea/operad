import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { AgentLimiter, openStore, openTasks, type Tasks, type TasksOptions } from "../../src/index.ts";
import {
  doneWith,
  inReview,
  mergingOrWaiting,
  pendingWith,
  queuedAgain,
  uncheckedAgain,
  workingAgain,
} from "../../src/tasks/task-moves.ts";
import type { Task } from "../../src/tasks/types.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const NOW = 50;

/** A task with every field set that a change of its state may touch. */
const BEFORE: Task = {
  id: "t1",
  title: "a task",
  owner: { type: "project", id: "p" },
  opener: { type: "chat", id: "c" },
  rules: { after: [], queue: "default", checks: ["test"], doneBy: "accept", openerAuthorised: false },
  state: "working",
  step: "check",
  reason: "queue is full",
  messages: [{ text: "do it", time: 1 }],
  head: 3,
  checked: 3,
  merged: -1,
  fails: 1,
  failures: 4,
  lastFailure: "check failed",
  failedRevision: 2,
  unchecked: 2,
  waived: [],
  accepted: true,
  acceptedBy: "person",
  result: "earlier result",
  changed: true,
  agent: "claude",
  agentModel: "a-model",
  checkUnplaced: true,
  lastAgent: "claude",
  mergingRevision: 3,
  prepareRun: 7,
  prepareCancelled: true,
  createdAt: 1,
  updatedAt: 1,
};

const LEFT = {
  step: undefined,
  reason: undefined,
  agent: undefined,
  agentModel: undefined,
  checkUnplaced: undefined,
  mergingRevision: undefined,
};

const CASES: readonly (readonly [string, (task: Task) => Task, Partial<Task>])[] = [
  ["waits for the person", (task) => pendingWith(task, NOW, "why"), { ...LEFT, state: "pending", reason: "why" }],
  ["queued again", (task) => queuedAgain(task, NOW), { ...LEFT, state: "queued" }],
  ["queued again, to prepare first", (task) => queuedAgain(task, NOW, "prepare"), { ...LEFT, state: "queued", step: "prepare" }],
  [
    "back to work, with the agent it has",
    (task) => workingAgain(task, NOW, false),
    { state: "working", step: "work", reason: undefined, mergingRevision: undefined },
  ],
  [
    "back to work, to prepare first",
    (task) => workingAgain(task, NOW, true),
    { state: "working", step: "prepare", reason: undefined, mergingRevision: undefined, prepareRun: 8, prepareCancelled: undefined },
  ],
  ["in review", (task) => inReview(task, NOW), { ...LEFT, state: "working", step: "review" }],
  ["merging", (task) => mergingOrWaiting(task, NOW, false), { ...LEFT, state: "working", step: "merge", mergingRevision: 3 }],
  ["waiting for another merge", (task) => mergingOrWaiting(task, NOW, true), { ...LEFT, state: "queued", reason: "waiting to merge" }],
  ["done, keeping its result", (task) => doneWith(task, NOW), { ...LEFT, state: "done" }],
  ["done with a result", (task) => doneWith(task, NOW, "all good"), { ...LEFT, state: "done", result: "all good" }],
  ["done with an empty result", (task) => doneWith(task, NOW, ""), { ...LEFT, state: "done", result: "" }],
  [
    "to be checked again",
    (task) => uncheckedAgain(task, NOW),
    {
      checked: -1,
      fails: 0,
      lastFailure: undefined,
      accepted: false,
      acceptedBy: undefined,
      unchecked: undefined,
      failedRevision: undefined,
      mergingRevision: undefined,
    },
  ],
];

describe("the changes of a task's state that several events make", () => {
  test.each(CASES)("%s: these fields change and no other", (_name, move, changes) => {
    const before = structuredClone(BEFORE);
    expect(move(before)).toStrictEqual({ ...BEFORE, ...changes, updatedAt: NOW });
    expect(before).toStrictEqual(BEFORE);
  });
});

const AGENTS = { agents: { fake: { sessions: 5, wallTimeSecs: 100, stallSecs: 10 } } };

/** The tasks module over one store, opened again as after a restart; `checksQueue` gives checks places of their own. */
async function service(checksQueue: boolean) {
  const store = openStore({ path: join(await tempRoot(), "moves.sqlite") });
  const code = { agents: [{ agent: "fake", models: ["a-model"] }], places: 5 };
  const settings = checksQueue
    ? { defaultQueue: "code", checksQueue: "checks", queues: { code, checks: { agents: [], places: 1 } } }
    : { defaultQueue: "code", queues: { code } };
  const openAgain = (served?: readonly string[]) => {
    const limiter = new AgentLimiter({ settings: AGENTS });
    const options: TasksOptions = {
      store,
      clock: () => NOW,
      agents: AGENTS,
      agentLimiter: limiter,
      projectSettings: { p: settings },
      ...(served === undefined ? {} : { servedProjects: served }),
    };
    return { tasks: openTasks(options), limiter };
  };
  return { store, openAgain, ...openAgain() };
}

function opened(tasks: Tasks, id: string, doneBy: "accept" | "checks" = "accept"): void {
  tasks.open({
    id,
    owner: { type: "project", id: "p" },
    opener: { type: "chat", id: "c" },
    message: `do ${id}`,
    rules: { queue: "code", checks: ["test"], doneBy },
  });
}

const atCheck = (tasks: Tasks): void => void tasks.finishWork("t", { changed: true });
const waits = (tasks: Tasks): void => {
  atCheck(tasks);
  tasks.checkPassed("t");
};
const fails = (tasks: Tasks): void => {
  atCheck(tasks);
  tasks.checkFailed("t", "red");
};
const merges = (tasks: Tasks): void => {
  waits(tasks);
  tasks.accept("t", "person");
};
const otherMerges = (tasks: Tasks): void => {
  opened(tasks, "other", "checks");
  tasks.start("other");
  tasks.finishWork("other");
  tasks.checkPassed("other");
};

/** Nothing of the agent is left, and its session's place is free for another task. */
const GIVEN_UP = { agent: undefined, agentModel: undefined, checkUnplaced: undefined, held: false };
/** Kept on purpose: the same agent goes on in the same session. */
const KEPT = { agent: "fake", agentModel: "a-model", checkUnplaced: undefined, held: true };
const PLACE_LINE = 'waiting for a place in queue "code"';

interface WayOut {
  readonly way: string;
  readonly prepare?: true;
  readonly checksQueue?: true;
  readonly go: (tasks: Tasks) => void;
  readonly left: Readonly<Record<string, unknown>>;
}

/** A question is not among them: its task goes on working while the person is asked. */
const WAYS_OUT: readonly WayOut[] = [
  { way: "done", go: (t) => void t.finishWork("t", { changed: false }), left: { ...GIVEN_UP, state: "done", reason: undefined } },
  { way: "nothing to do", prepare: true, go: (t) => void t.prepareNothingToDo("t", "nothing"), left: { ...GIVEN_UP, state: "done", reason: undefined } },
  { way: "closed", go: (t) => void t.close("t"), left: { ...GIVEN_UP, state: "closed", reason: undefined } },
  {
    way: "closed at a check without a place",
    checksQueue: true,
    go: (t) => {
      atCheck(t);
      t.close("t");
    },
    left: { ...GIVEN_UP, state: "closed", reason: undefined },
  },
  { way: "failed preparation", prepare: true, go: (t) => void t.prepareFailed("t", "boom"), left: { ...GIVEN_UP, state: "pending", reason: "prepare failed: boom" } },
  { way: "stopped by a person, a limit or a crash", go: (t) => void t.stepFailed("t", "stopped"), left: { ...GIVEN_UP, state: "pending", reason: "stopped" } },
  { way: "conflict while preparing", prepare: true, go: (t) => void t.prepareConflicted("t", "conflict"), left: { ...KEPT, state: "working", step: "work", reason: undefined } },
  { way: "reply", go: (t) => void t.reply("t", "more"), left: { ...KEPT, state: "working", step: "work", reason: undefined } },
  { way: "waits for the person", go: waits, left: { ...GIVEN_UP, state: "pending", reason: "waiting for you to accept the task" } },
  { way: "waits for the person after a check without a place", checksQueue: true, go: waits, left: { ...GIVEN_UP, state: "pending" } },
  {
    way: "in review",
    go: (t) => {
      waits(t);
      t.open({
        id: "r",
        owner: { type: "project", id: "p" },
        opener: { type: "chat", id: "c" },
        message: "read it",
        review: { of: "t", commit: "c0" },
        reviewAutomatic: true,
        rules: { queue: "code", checks: [], doneBy: "checks" },
      });
      t.reviewStarted("t", "r");
    },
    left: { ...GIVEN_UP, state: "working", step: "review", reason: undefined },
  },
  { way: "failed check", go: fails, left: { ...KEPT, state: "working", step: "work", reason: undefined } },
  { way: "failed check without a place", checksQueue: true, go: fails, left: { ...GIVEN_UP, state: "queued", reason: PLACE_LINE } },
  {
    way: "failed check at the limit",
    go: (t) => {
      fails(t);
      fails(t);
    },
    left: { ...GIVEN_UP, state: "pending", reason: "check failed 2 times: red" },
  },
  { way: "merging", go: merges, left: { ...GIVEN_UP, state: "working", step: "merge", reason: undefined } },
  {
    way: "waiting for another merge",
    go: (t) => {
      otherMerges(t);
      merges(t);
    },
    left: { ...GIVEN_UP, state: "queued", reason: "waiting to merge" },
  },
  {
    way: "conflict at the merge",
    go: (t) => {
      merges(t);
      t.mergeConflicted("t", "conflict");
    },
    left: { ...GIVEN_UP, state: "queued", reason: PLACE_LINE },
  },
];

function whatIsLeft(tasks: Tasks, limiter: AgentLimiter): Record<string, unknown> {
  const task = tasks.get("t");
  if (task === undefined) throw new Error("no task");
  const { state, step, reason, agent, agentModel, checkUnplaced } = task;
  const held = limiter.holders("fake").includes("t");
  expect(tasks.agentPlace("t") !== undefined).toBe(held);
  return { state, step, reason, agent, agentModel, checkUnplaced, held };
}

describe("every way out of working", () => {
  test.each(WAYS_OUT.map((row) => [row.way, row] as const))("%s: what it leaves, also after a restart", async (_way, row) => {
    const w = await service(row.checksQueue === true);
    try {
      opened(w.tasks, "t");
      w.tasks.start("t", { prepare: row.prepare === true });
      expect(w.limiter.holders("fake")).toEqual(["t"]);
      row.go(w.tasks);
      expect(whatIsLeft(w.tasks, w.limiter)).toMatchObject(row.left);
      const again = w.openAgain();
      expect(whatIsLeft(again.tasks, again.limiter)).toMatchObject(row.left);
    } finally {
      w.store.close();
    }
  });
});

describe("a task whose project is not served", () => {
  const LINE = 'project "p" is not served';

  test.each([
    ["a conflict at the merge", (t: Tasks): void => void t.mergeConflicted("t", "conflict")],
    [
      "new checks while it is queued",
      (t: Tasks): void => {
        t.reply("t", "more");
        t.updateRules("t", { checks: ["other"] });
      },
    ],
  ] as const)("says so in its queue after %s", async (_way, go) => {
    const w = await service(false);
    try {
      opened(w.tasks, "t");
      w.tasks.start("t");
      merges(w.tasks);
      w.tasks.unserveProject("p");
      go(w.tasks);
      expect(w.tasks.get("t")).toMatchObject({ state: "queued", reason: LINE });
    } finally {
      w.store.close();
    }
  });

  test("says so when it is ready to merge behind another merge", async () => {
    const w = await service(false);
    try {
      otherMerges(w.tasks);
      opened(w.tasks, "t", "checks");
      w.tasks.start("t");
      atCheck(w.tasks);
      w.tasks.unserveProject("p");
      expect(w.tasks.checkPassed("t")).toMatchObject({ state: "queued", reason: LINE });
    } finally {
      w.store.close();
    }
  });

  const AT: readonly (readonly [string, (tasks: Tasks) => void])[] = [
    ["queued", () => undefined],
    ["prepare", (t) => void t.start("t", { prepare: true })],
    ["work", (t) => void t.start("t")],
    [
      "check",
      (t) => {
        t.start("t");
        atCheck(t);
      },
    ],
    [
      "merge",
      (t) => {
        t.start("t");
        merges(t);
      },
    ],
  ];
  test.each(AT)("waits in its queue when the server starts without the project, and goes on once it is served: %s", async (at, go) => {
    const w = await service(false);
    try {
      opened(w.tasks, "t");
      go(w.tasks);
      const again = w.openAgain([]);
      expect(whatIsLeft(again.tasks, again.limiter)).toMatchObject({ ...GIVEN_UP, state: "queued", reason: LINE });
      expect(again.tasks.startQueued()).toEqual([]);
      const served = w.openAgain(["p"]);
      const step = at === "queued" ? "work" : at;
      expect(served.tasks.startQueued()[0]).toMatchObject({ id: "t", state: "working", step });
    } finally {
      w.store.close();
    }
  });
});
