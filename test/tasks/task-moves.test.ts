import { describe, expect, test } from "bun:test";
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
  lastAgent: "claude",
  mergingRevision: 3,
  prepareRun: 7,
  prepareCancelled: true,
  createdAt: 1,
  updatedAt: 1,
};

const LEFT = { step: undefined, reason: undefined, agent: undefined, mergingRevision: undefined };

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
  ["in review", (task) => inReview(task, NOW), { ...LEFT, state: "working", step: "review", agentModel: undefined }],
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
