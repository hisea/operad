import { describe, expect, test } from "bun:test";
import { validateProjectSettings, type Task } from "../../src/index.ts";
import {
  commandPlaces,
  taskPlaces,
  type ActivePlace,
  type NeededPlace,
  type TaskPlace,
} from "../../src/connection/task-places.ts";
import type { ResolvedProjectSettings } from "../../src/tasks/project-settings.ts";

const settings: ResolvedProjectSettings = validateProjectSettings({
  remote: null,
  defaultQueue: "default",
  queues: {
    default: { agents: ["fake"], places: 2 },
    checks: { places: 1 },
    linux: { places: 1, workerNode: "linux" },
    build: { places: 1, workerNode: "linux" },
    review: { agents: ["fake"], places: 1 },
  },
  checks: [
    { run: "linux-check", queue: "linux" },
    { run: "local-check", queue: "checks" },
  ],
});

const base: Task = {
  id: "t",
  owner: { type: "project", id: "p" },
  opener: { type: "chat", id: "c" },
  rules: {
    after: [],
    queue: "default",
    checks: [],
    doneBy: "accept",
    openerAuthorised: false,
  },
  state: "working",
  step: "work",
  messages: [],
  head: 1,
  checked: -1,
  merged: -1,
  fails: 0,
  waived: [],
  accepted: false,
  prepareRun: 0,
  createdAt: 1,
  updatedAt: 1,
};

function task(overrides: Omit<Partial<Task>, "rules"> & { readonly rules?: Partial<Task["rules"]> } = {}): Task {
  return {
    ...base,
    ...overrides,
    rules: { ...base.rules, ...(overrides.rules ?? {}) },
  };
}

function places(commands: readonly ({ readonly run: string; readonly queue: string } | string)[]): readonly NeededPlace[] {
  return commandPlaces(commands, settings);
}

const execTask = task({
  id: "t",
  state: "working",
  step: "check",
  chain: [
    { kind: "code", doer: "agent", queue: "default", brief: "work.md", changes: true, reviews: false },
    { kind: "package", doer: "exec", queue: "build", commands: ["package it"], inWorkTree: true, changes: false, reviews: false },
  ],
  chainRun: { position: 1, rounds: 0, news: 1 },
  links: [
    { id: "t-1", number: 1, kind: "code", state: "passed", startedAt: 1, endedAt: 2 },
    { id: "t-2", number: 2, kind: "package", state: "open", startedAt: 3 },
  ],
});

function reviewOf(reviewed: Task, review: Task): ReadonlyMap<string, Task> {
  return new Map([[reviewed.id, reviewed], [review.id, review]]);
}

const LINKED_REVIEWED = task({
  id: "a",
  step: "review",
  links: [{ id: "a-3", number: 3, kind: "review", state: "open", startedAt: 1, reviewTaskId: "r" }],
});
const RUNNING_REVIEW = task({
  id: "r",
  state: "working",
  step: "work",
  review: { of: "a", commit: "c0" },
  rules: { queue: "review", checks: [], doneBy: "checks" },
});
const WAITING_REVIEW = { ...RUNNING_REVIEW, state: "queued" as const, step: undefined, reason: 'queue "review" is full' };

const CASES: {
  readonly name: string;
  readonly task: Task;
  readonly merge: readonly NeededPlace[];
  readonly active: readonly ActivePlace[];
  readonly expected: readonly TaskPlace[];
  readonly byId?: ReadonlyMap<string, Task>;
}[] = [
  {
    name: "pending waits for a person",
    task: task({ id: "p", state: "pending", step: undefined, reason: "waiting for a person" }),
    merge: [],
    active: [{ queue: "default", taskIds: ["p"] }],
    expected: [],
  },
  {
    name: "agent",
    task: task(),
    merge: [],
    active: [{ queue: "default", taskIds: ["t"] }],
    expected: [{ queue: "default", held: true }],
  },
  {
    name: "agent waiting",
    task: task(),
    merge: [],
    active: [],
    expected: [{ queue: "default", held: false }],
  },
  {
    name: "check in one queue",
    task: task({
      step: "check",
      checkUnplaced: true,
      rules: { checks: ["linux-check"] },
    }),
    merge: [],
    active: [{ queue: "linux", taskIds: ["t"] }],
    expected: [{ queue: "linux", commands: ["linux-check"], held: true }],
  },
  {
    name: "check in two queues, one held and one waiting",
    task: task({
      step: "check",
      checkUnplaced: true,
      rules: { checks: ["linux-check", "local-check"] },
    }),
    merge: [],
    active: [{ queue: "linux", taskIds: ["t"] }],
    expected: [
      { queue: "linux", commands: ["linux-check"], held: true },
      { queue: "checks", commands: ["local-check"], held: false },
    ],
  },
  {
    name: "exec link on a node, held",
    task: execTask,
    merge: [],
    active: [{ queue: "build", taskIds: ["t"] }],
    expected: [{ queue: "build", commands: ["package it"], held: true }],
  },
  {
    name: "exec link on a node, waiting",
    task: execTask,
    merge: [],
    active: [],
    expected: [{ queue: "build", commands: ["package it"], held: false }],
  },
  {
    name: "merge of one, waiting",
    task: task({ step: "merge" }),
    merge: places([{ run: "task-check", queue: "linux" }]),
    active: [],
    expected: [{ queue: "linux", commands: ["task-check"], held: false }],
  },
  {
    name: "merge of one, held",
    task: task({ step: "merge" }),
    merge: places([{ run: "task-check", queue: "linux" }]),
    active: [{ queue: "linux", taskIds: ["t"] }],
    expected: [{ queue: "linux", commands: ["task-check"], held: true }],
  },
  {
    name: "merge batch of two whose leader has no checks, waiting",
    task: task({ id: "lead", step: "merge", rules: { checks: [] } }),
    merge: places([{ run: "task-check", queue: "linux" }]),
    active: [],
    expected: [{ queue: "linux", commands: ["task-check"], held: false }],
  },
  {
    name: "merge batch of two whose leader has no checks, held",
    task: task({ id: "lead", step: "merge", rules: { checks: [] } }),
    merge: places([{ run: "task-check", queue: "linux" }]),
    active: [{ queue: "linux", taskIds: ["lead", "art"] }],
    expected: [{ queue: "linux", commands: ["task-check"], held: true }],
  },
  {
    name: "merge in two queues, one held",
    task: task({ step: "merge" }),
    merge: places([
      { run: "linux-merge", queue: "linux" },
      { run: "checks-merge", queue: "checks" },
    ]),
    active: [{ queue: "linux", taskIds: ["t"] }],
    expected: [
      { queue: "linux", commands: ["linux-merge"], held: true },
      { queue: "checks", commands: ["checks-merge"], held: false },
    ],
  },
  {
    name: "a task accepted past its checks",
    task: task({ step: "merge", unchecked: 1 }),
    merge: [],
    active: [{ queue: "linux", taskIds: ["t"] }],
    expected: [],
  },
  {
    name: "review running",
    task: LINKED_REVIEWED,
    merge: [],
    active: [{ queue: "review", taskIds: ["r"] }],
    expected: [{ queue: "review", held: true }],
    byId: reviewOf(LINKED_REVIEWED, RUNNING_REVIEW),
  },
  {
    name: "review waiting for a place",
    task: LINKED_REVIEWED,
    merge: [],
    active: [],
    expected: [{ queue: "review", held: false }],
    byId: reviewOf(LINKED_REVIEWED, WAITING_REVIEW),
  },
  {
    name: "review on a worker node",
    task: LINKED_REVIEWED,
    merge: [],
    active: [{ queue: "linux", taskIds: ["r"] }],
    expected: [{ queue: "linux", held: true }],
    byId: reviewOf(LINKED_REVIEWED, task({
      id: "r",
      state: "working",
      step: "work",
      review: { of: "a", commit: "c0" },
      rules: { queue: "linux", checks: [], doneBy: "checks" },
    })),
  },
  {
    name: "review opened by hand is listed as itself",
    task: RUNNING_REVIEW,
    merge: [],
    active: [{ queue: "review", taskIds: ["r"] }],
    expected: [{ queue: "review", held: true }],
    byId: reviewOf(task({ id: "a", state: "pending", step: undefined, reason: "waiting for a person" }), RUNNING_REVIEW),
  },
  {
    name: "the linked review task is not listed again",
    task: RUNNING_REVIEW,
    merge: [],
    active: [{ queue: "review", taskIds: ["r"] }],
    expected: [],
    byId: reviewOf(LINKED_REVIEWED, RUNNING_REVIEW),
  },
];

describe("the places a task's present step needs", () => {
  test.each(CASES)("$name", ({ task: current, merge, active, expected, byId }) => {
    expect(taskPlaces(current, settings, merge, active, byId)).toEqual(expected);
  });
});
