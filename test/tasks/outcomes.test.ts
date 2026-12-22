import { describe, expect, test } from "bun:test";
import {
  MergeCancelledError,
  TaskAuthorisationError,
  TaskClosedError,
  TaskStateError,
} from "../../src/tasks/errors.ts";
import {
  accumulatedChanged,
  afterCheckFailed,
  afterCheckPassed,
  assertAfterDone,
  assertMayAccept,
  assertMayMerge,
  checkedAgainLater,
  followUp,
  prepareOutcomeApplies,
  replyMove,
  type ReplyMove,
} from "../../src/tasks/outcomes.ts";
import type { AcceptOptions, ReplyOptions, StartDecision, Task, TaskAcceptActor } from "../../src/tasks/types.ts";
import { byId, taskRecord, type TaskFields } from "./task-record-fixture.ts";

const NOW = 50;
const POSTED = { text: "more", time: NOW };

const closedX = taskRecord({ id: "x", state: "closed" });
const openZ = taskRecord({ id: "z" });
const doneY = taskRecord({ id: "y", state: "done" });
const others = byId(closedX, openZ, doneY);

/** A task with one round of work that passed its check and waits for the person. */
const WAITING: TaskFields = { state: "pending", head: 1, checked: 1, rules: { doneBy: "accept" } };

function move(fields: TaskFields, options: Pick<ReplyOptions, "delivered" | "offered" | "sender"> = {}): ReplyMove {
  const task = taskRecord(fields);
  const replied: Task = { ...task, messages: [...task.messages, POSTED], unworked: true };
  return replyMove(task, POSTED, replied, () => others, NOW, options);
}

type Expected = Partial<Task> & { readonly kind: Exclude<ReplyMove["kind"], "follow"> };

const linkOpen: TaskFields = {
  state: "working",
  step: "work",
  links: [{ id: "l1", number: 1, kind: "code", state: "open", taskId: "k", startedAt: 1 }],
};

const REPLIES: readonly (readonly [string, TaskFields, Pick<ReplyOptions, "delivered" | "offered" | "sender">, Expected])[] = [
  ["queued: stays queued", { state: "queued" }, {}, { kind: "wait", state: "queued", step: undefined }],
  ["queued at its check: the reply is worked on before any check", { state: "queued", step: "check", head: 1 }, {}, { kind: "wait", state: "queued", step: undefined, head: 1 }],
  ["working, the agent is told later: a new round of work", { state: "working", step: "work", agent: "a" }, {}, { kind: "resume", state: "working", step: "work", agent: "a" }],
  ["working, the running session has the message", { state: "working", step: "work" }, { delivered: true }, { kind: "keep", state: "working", step: "work" }],
  ["working, the message is being offered to the session", { state: "working", step: "work" }, { offered: true }, { kind: "keep", state: "working", step: "work" }],
  ["working while another task does its link: stored, nothing stopped", linkOpen, {}, { kind: "keep", state: "working", step: "work" }],
  ["preparing: prepares again and the run before is cancelled", { state: "working", step: "prepare", prepareRun: 1 }, {}, { kind: "resume", step: "prepare", prepareRun: 2, prepareCancelled: true }],
  ["working after a prepare conflict: prepares first", { state: "working", step: "work", prepareAgain: true, prepareRun: 1 }, {}, { kind: "resume", step: "prepare", prepareRun: 2, prepareCancelled: undefined }],
  ["at a check that holds a place: works again", { state: "working", step: "check", head: 1, agent: "a" }, {}, { kind: "resume", state: "working", step: "work", agent: "a" }],
  ["at a check that holds no place: back to its queue", { state: "working", step: "check", checkUnplaced: true, head: 1 }, {}, { kind: "requeue", state: "queued", step: undefined }],
  ["at an unplaced check after a prepare conflict: back to prepare", { state: "working", step: "check", checkUnplaced: true, prepareAgain: true, head: 1 }, {}, { kind: "requeue", state: "queued", step: "prepare" }],
  ["in review: back to its queue", { state: "working", step: "review", head: 1 }, {}, { kind: "requeue", state: "queued", step: undefined }],
  ["merging: the merge stops and it goes back to its queue", { state: "working", step: "merge", head: 1, mergingRevision: 1 }, {}, { kind: "requeue", state: "queued", step: undefined, mergingRevision: undefined }],
  ["merging after a prepare conflict: back to prepare", { state: "working", step: "merge", prepareAgain: true, head: 1 }, {}, { kind: "requeue", state: "queued", step: "prepare" }],
  ["waiting for the person: back to its queue", WAITING, {}, { kind: "requeue", state: "queued", step: undefined, waived: [] }],
  ["waiting over a closed earlier task: goes on without it", { ...WAITING, rules: { after: ["x", "z"] } }, {}, { kind: "requeue", state: "queued", waived: ["x"] }],
  ["with a task already waived: each closed one is kept once", { ...WAITING, waived: ["w"], rules: { after: ["x"] } }, {}, { kind: "requeue", waived: ["w", "x"] }],
];

describe("what a reply does with a task", () => {
  test.each(REPLIES)("%s", (_name, fields, options, expected) => {
    const result = move(fields, options);
    if (result.kind === "follow") throw new Error("expected a task, not a follow-up");
    const { kind, ...changes } = expected;
    expect(result.kind).toBe(kind);
    for (const [key, value] of Object.entries(changes)) {
      expect([key, result.task[key as keyof Task]]).toEqual([key, value]);
    }
    expect(result.task.messages.at(-1)?.text).toBe("more");
  });

  test("a done task is followed by a new one, a closed task refuses", () => {
    expect(move({ state: "done" })).toEqual({ kind: "follow" });
    expect(() => move({ state: "closed" })).toThrow(TaskClosedError);
  });

  test("a message the session holds is marked as delivered or offered", () => {
    for (const mark of ["delivered", "offered"] as const) {
      const result = move({ state: "working", step: "work" }, { [mark]: true });
      expect(result.kind === "follow" ? undefined : result.task.messages.at(-1)).toEqual({ ...POSTED, [mark]: true });
    }
  });

  test("the follow-up takes the rules and comes after the done task, and does not repeat", () => {
    const done = taskRecord({
      state: "done",
      model: "m",
      rules: { queue: "q", checks: ["c"], doneBy: "accept", openerAuthorised: true, after: ["y"], start: { kind: "repeat", everyMs: 5 } },
    });
    expect(followUp(done, "next", undefined)).toStrictEqual({
      owner: done.owner,
      opener: done.opener,
      message: "next",
      model: "m",
      rules: { after: ["t"], queue: "q", checks: ["c"], doneBy: "accept", openerAuthorised: true },
    });
  });
});

interface Acceptance {
  readonly by?: TaskAcceptActor;
  readonly options?: AcceptOptions;
  readonly stopsHere?: boolean;
}

const failed: TaskFields = { state: "pending", head: 1, checked: -1, failedRevision: 1, lastFailure: "red" };
const trusted: TaskFields = { ...WAITING, rules: { doneBy: "accept", openerAuthorised: true } };
const botNoChecks: TaskFields = { owner: { type: "bot", id: "b" }, state: "pending", head: 1, rules: { checks: [] } };

/** The name, the task, who accepts, and whether the checks passed or the refusal. */
const ACCEPTANCES: readonly (readonly [string, TaskFields, Acceptance, boolean | (new (...args: never[]) => Error)])[] = [
  ["the person, checks passed on the latest work", WAITING, {}, true],
  ["the opener, authorised", trusted, { by: "opener" }, true],
  ["the opener, not authorised", WAITING, { by: "opener" }, TaskAuthorisationError],
  ["before any work", { state: "working", step: "work" }, {}, TaskStateError],
  ["before a check passed", { state: "working", step: "check", head: 1 }, {}, TaskStateError],
  ["the check was of older work", { ...WAITING, head: 2, checked: 1 }, {}, TaskStateError],
  ["a reply no work has answered", { ...WAITING, unworked: true }, {}, TaskStateError],
  ["failed checks, the person has not confirmed", failed, {}, TaskStateError],
  ["failed checks, the person confirms", failed, { options: { pastFailedChecks: true } }, false],
  ["failed checks, the opener", { ...failed, rules: { openerAuthorised: true } }, { by: "opener", options: { pastFailedChecks: true } }, TaskAuthorisationError],
  ["failed checks, the server", failed, { by: "server", options: { pastFailedChecks: true } }, TaskAuthorisationError],
  ["a confirmation passes nothing that has not failed", { state: "working", step: "check", head: 1 }, { options: { pastFailedChecks: true } }, TaskStateError],
  ["a bot's task with no checks", botNoChecks, {}, true],
  ["the person ends a chain that changed nothing", { state: "pending", head: 1, changed: false }, { stopsHere: true }, true],
  ["the person ends a chain with changes unchecked", { state: "pending", head: 1, changed: true }, { stopsHere: true }, TaskStateError],
];

describe("who may accept a task, and when", () => {
  test.each(ACCEPTANCES)("%s", (_name, fields, { by = "person", options = {}, stopsHere = false }, expected) => {
    const act = () => assertMayAccept(taskRecord(fields), by, options, stopsHere);
    if (typeof expected === "boolean") expect(act()).toBe(expected);
    else expect(act).toThrow(expected);
  });
});

const merging: TaskFields = { state: "working", step: "merge", head: 2, checked: 2, mergingRevision: 2, accepted: true };

const MERGES: readonly (readonly [string, TaskFields, number | undefined, (new (...args: never[]) => Error) | undefined])[] = [
  ["the merge under way", merging, 2, undefined],
  ["with no revision named", merging, undefined, undefined],
  ["cancelled", { ...merging, mergingRevision: undefined }, undefined, MergeCancelledError],
  ["of older work than the task has", { ...merging, head: 3 }, undefined, MergeCancelledError],
  ["another revision than the one under way", merging, 1, MergeCancelledError],
  ["not checked", { ...merging, checked: 1 }, 2, TaskStateError],
  ["accepted without checks by the person", { ...merging, checked: -1, unchecked: 2 }, 2, undefined],
  ["not accepted, done by acceptance", { ...merging, accepted: false, rules: { doneBy: "accept" } }, 2, TaskAuthorisationError],
  ["not marked accepted, done by its checks", { ...merging, accepted: false }, 2, undefined],
];

describe("whether a merge may be recorded", () => {
  test.each(MERGES)("%s", (_name, fields, revision, refusal) => {
    const act = () => assertMayMerge(taskRecord(fields), revision);
    if (refusal === undefined) expect(act).not.toThrow();
    else expect(act).toThrow(refusal);
  });
});

const EARLIER: readonly (readonly [string, readonly string[], readonly string[], string | undefined])[] = [
  ["nothing before it", [], [], undefined],
  ["a done task", ["y"], [], undefined],
  ["a closed task it goes on without", ["x"], ["x"], undefined],
  ["a closed task", ["x"], [], "after task x was closed"],
  ["a task not done", ["y", "z"], [], "waiting for tasks: z"],
  ["a task that is not there", ["gone"], [], "waiting for tasks: gone"],
];

describe("what finishing a task needs of the tasks before it", () => {
  test.each(EARLIER)("%s", (_name, after, waived, refusal) => {
    const act = () => assertAfterDone(taskRecord({ waived, rules: { after } }), others);
    if (refusal === undefined) expect(act).not.toThrow();
    else expect(act).toThrow(`cannot finish: ${refusal}`);
  });
});

const atCheck: TaskFields = { state: "working", step: "check", head: 1, checked: 1 };
const merge = { state: "working", step: "merge", mergingRevision: 1 } as const;

const PASSES: readonly (readonly [string, TaskFields, boolean, Partial<Task>])[] = [
  ["done by its checks: accepts itself and merges", atCheck, false, { ...merge, accepted: true, acceptedBy: "itself" }],
  ["while another task of the project merges", atCheck, true, { state: "queued", reason: "waiting to merge", accepted: true }],
  ["a bot's task has nothing to merge", { ...atCheck, owner: { type: "bot", id: "b" }, result: "sunny" }, false, { state: "done", result: "sunny" }],
  ["nothing changed: done with its last message", { ...atCheck, changed: false }, false, { state: "done", result: "do it" }],
  ["done by acceptance: waits for the person", { ...atCheck, rules: { doneBy: "accept" } }, false, { state: "pending", reason: "waiting for you to accept the task", accepted: false }],
  ["done by acceptance, nothing changed", { ...atCheck, changed: false, rules: { doneBy: "accept" } }, false, { state: "done", result: "do it" }],
];

describe("a task of the fixed steps whose checks passed", () => {
  test.each(PASSES)("%s", (_name, fields, busy, expected) => {
    const other = taskRecord({ id: "o", state: "working", step: "merge" });
    const next = afterCheckPassed(taskRecord(fields), NOW, () => byId(...(busy ? [other] : [])), undefined);
    for (const [key, value] of Object.entries(expected)) {
      expect([key, next[key as keyof Task]]).toEqual([key, value]);
    }
  });
});

const FAILS: readonly (readonly [string, TaskFields, number, "wait" | "requeue" | "again", Partial<Task>])[] = [
  ["the first failure: works again", { agent: "a" }, 1, "again", { state: "working", step: "work", agent: "a" }],
  ["after a prepare conflict: prepares first", { prepareAgain: true, prepareRun: 1 }, 1, "again", { step: "prepare", prepareRun: 2 }],
  ["with no place held: waits for one", { checkUnplaced: true }, 1, "requeue", { state: "queued", step: undefined }],
  ["with no place held, to prepare first", { checkUnplaced: true, prepareAgain: true }, 1, "requeue", { state: "queued", step: "prepare" }],
  ["the second failure: waits for the person", {}, 2, "wait", { state: "pending", step: undefined, reason: "check failed 2 times: red" }],
  ["the last failure with no place held", { checkUnplaced: true }, 2, "wait", { state: "pending" }],
];

describe("a task of the fixed steps whose check failed", () => {
  test.each(FAILS)("%s", (_name, fields, fails, kind, expected) => {
    const task = taskRecord({ ...atCheck, ...fields });
    const result = afterCheckFailed(task, { ...task, fails }, "check failed 2 times: red", NOW, 2);
    expect(result.kind).toBe(kind);
    for (const [key, value] of Object.entries(expected)) {
      expect([key, result.task[key as keyof Task]]).toEqual([key, value]);
    }
  });
});

const STARTS: StartDecision = { ok: true };
const full: StartDecision = { ok: false, reason: "queue is full", blockedBy: "queue" };
const early: StartDecision = { ok: false, reason: "starts at 90", blockedBy: "start" };
const gone: StartDecision = { ok: false, reason: "after task x was closed", blockedBy: "closed" };

/** The task whose new checks are to run, what starting it now would meet, and what it becomes. */
const AGAIN: readonly (readonly [string, TaskFields, StartDecision, Partial<Task>])[] = [
  ["a place is free: it starts at its check", WAITING, STARTS, { state: "working", step: "check" }],
  ["the queue is full: it waits at its check", WAITING, full, { state: "queued", step: "check", reason: "checks changed" }],
  ["its start time has not come", WAITING, early, { state: "queued", step: "check", reason: "starts at 90" }],
  ["the start is refused for a closed task", WAITING, gone, { state: "pending", step: undefined, reason: "after task x was closed" }],
  ["an earlier task was closed", { ...WAITING, rules: { after: ["x"] } }, STARTS, { state: "pending", step: undefined, reason: "after task x was closed" }],
  ["an earlier task is not done", { ...WAITING, rules: { after: ["z"] } }, STARTS, { state: "queued", step: "check", reason: "waiting for tasks: z" }],
  ["it never worked and an earlier task is not done", { state: "pending", rules: { after: ["z"] } }, STARTS, { state: "queued", step: undefined, reason: "waiting for tasks: z" }],
  ["it never worked: it waits to work, not to check", { state: "pending" }, STARTS, { state: "queued", step: undefined, reason: "waits" }],
  ["a reply no work has answered stays with the person", { ...WAITING, unworked: true }, STARTS, { state: "pending" }],
];

describe("a pending task whose checks must run again", () => {
  test.each(AGAIN)("%s", (_name, fields, decision, expected) => {
    const task = taskRecord(fields);
    const next = checkedAgainLater(task, task, others, NOW, "checks changed", {
      queuedReason: () => "waits",
      decide: () => decision,
      start: (queued) => ({ ...queued, state: "working" }),
    });
    for (const [key, value] of Object.entries(expected)) {
      expect([key, next[key as keyof Task]]).toEqual([key, value]);
    }
  });
});

describe("what one round of work leaves behind", () => {
  test.each([
    [undefined, undefined, true],
    [false, undefined, true],
    [false, true, true],
    [false, false, false],
    [undefined, false, false],
    [true, false, true],
  ] as const)("changes before %p, this round %p: %p", (before, round, changed) => {
    expect(accumulatedChanged(before, round)).toBe(changed);
  });

  test.each([
    ["the run now wanted", { prepareRun: 2 }, 2, true],
    ["an earlier run", { prepareRun: 2 }, 1, false],
    ["no run named", {}, undefined, true],
    ["no run named after a reply cancelled it", { prepareCancelled: true }, undefined, false],
    ["the new run, named, after a cancel", { prepareRun: 2, prepareCancelled: true }, 2, true],
  ] as const)("a prepare's outcome, %s: applies %#", (_name, fields, run, applies) => {
    expect(prepareOutcomeApplies(taskRecord(fields), run)).toBe(applies);
  });
});
