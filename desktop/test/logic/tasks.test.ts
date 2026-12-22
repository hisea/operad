import { afterEach, describe, expect, test } from "bun:test";
import type { TaskSummary } from "../../src/api/operad-api";
import { setWordsLanguage } from "../../src/logic/words";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { answerFor, confirmationFor, isReviewStep, reviewIsOpen, taskActions, taskIsAsking, taskListRows, taskNote, taskStateLine, waitingForTask, waitingIndex, waitingTasksText } from "../../src/logic/tasks";

const ROOT = join(import.meta.dir, "..", "..", "..");

describe("a task that waits for acceptance because of the files it changed", () => {
  const reason = "changes files only the person accepts: docs/adr/0002-core-boundary.md, src/agents/access/index.ts";
  const sample = (extra: Partial<TaskSummary> = {}): TaskSummary => ({
    id: "t1",
    owner: { type: "project", id: "p1" },
    state: "pending",
    queue: "default",
    chat: "c-t1",
    createdAt: 1,
    updatedAt: 1,
    reason,
    ...extra,
  });
  const chain = sample({ progress: [{ kind: "code", doer: "agent", state: "passed", runs: 1, sentBack: 0, failures: 0 }] });
  afterEach(() => setWordsLanguage("en"));

  test("a list says only that it waits for acceptance, in both languages", () => {
    for (const task of [sample(), chain]) expect(taskNote(task)).toBe("waiting for you to accept the task");
    setWordsLanguage("zh-Hans");
    for (const task of [sample(), chain]) expect(taskNote(task)).toBe("等你验收任务");
  });

  test("a list says the same when the server's line carries the files", () => {
    const reasonLine = { code: "changes-files-only-person-accepts", text: reason, files: ["docs/adr/0002-core-boundary.md"] };
    // The first one's text does not start as the server's does: only the code says why it waits.
    for (const task of [sample({ reason: "another wording", reasonLine }), { ...chain, reasonLine }]) {
      expect(taskNote(task)).toBe("waiting for you to accept the task");
      setWordsLanguage("zh-Hans");
      expect(taskNote(task)).toBe("等你验收任务");
      expect(taskStateLine(task)).toContain("docs/adr/0002-core-boundary.md");
      setWordsLanguage("en");
    }
  });

  test("the opened task's state line still names the files", () => {
    for (const task of [sample(), chain]) expect(taskStateLine(task)).toBe(`Pending, ${reason}`);
  });
});

/** The server's two refusals of Done that a person may confirm, as its source writes them. */
const CHECKS_SOURCE = '`task "${id}" has not passed its checks on the latest work${ failed ? "; a person can confirm to merge it without them" : "" }`';
const REVIEW_SOURCE =
  '`the latest review of task "${taskId}" has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them`';

const checksLine = (id: string): string =>
  `task "${id}" has not passed its checks on the latest work; a person can confirm to merge it without them`;
const reviewLine = (id: string): string =>
  `the latest review of task "${id}" has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them`;

describe("confirming a refused Done", () => {
  test("the server still writes the two lines the app matches", () => {
    // The line breaks of the source are not part of the sentence.
    expect(readFileSync(join(ROOT, "src/tasks/outcomes.ts"), "utf8").replace(/\s+/g, " ")).toContain(CHECKS_SOURCE);
    expect(readFileSync(join(ROOT, "src/projects/review.ts"), "utf8")).toContain(REVIEW_SOURCE);
  });

  test("failed checks ask for pastFailedChecks, review findings for pastReviewFindings", () => {
    expect(confirmationFor(checksLine("261217-aaaa"), {})).toEqual({ pastFailedChecks: true });
    expect(confirmationFor(reviewLine("261217-aaaa"), { pastFailedChecks: true })).toEqual({
      pastFailedChecks: true,
      pastReviewFindings: true,
    });
    expect(confirmationFor(checksLine("261217-aaaa"), { pastFailedChecks: true })).toBeUndefined();
    expect(confirmationFor('task "a" is done', {})).toBeUndefined();
  });

  test("a task id with review or checks in it does not change the choice", () => {
    expect(confirmationFor(checksLine("fix-review-checks"), {})).toEqual({ pastFailedChecks: true });
    expect(confirmationFor(reviewLine("run-checks-review"), {})).toEqual({ pastReviewFindings: true });
    expect(confirmationFor('task "a can confirm review" is done', {})).toBeUndefined();
  });
});

describe("taskActions", () => {
  test("offers each of the four actions where the task's state allows it", () => {
    expect(taskActions("pending")).toEqual(["done", "runChecksAgain", "close"]);
    expect(taskActions("queued")).toEqual(["moveToFront", "close"]);
    expect(taskActions("working")).toEqual(["close"]);
    expect(taskActions("working", "review")).toEqual(["done", "close"]);
    expect(taskActions("done")).toEqual([]);
    expect(taskActions("closed")).toEqual([]);
  });

  test("a task in review shows in review", () => {
    const task = {
      id: "t",
      owner: { type: "project", id: "p" },
      state: "working",
      step: "review",
      queue: "default",
      chat: "t",
      createdAt: 1,
      updatedAt: 1,
    } as const;
    expect(taskNote(task)).toBe("in review");
    expect(isReviewStep(task)).toBe(true);
    expect(isReviewStep({ ...task, step: "work" })).toBe(false);
    expect(isReviewStep({ state: "pending" })).toBe(false);
  });

  test("a review is open while queued or working and ended when done or closed", () => {
    expect(reviewIsOpen({ state: "queued" })).toBe(true);
    expect(reviewIsOpen({ state: "working" })).toBe(true);
    expect(reviewIsOpen({ state: "done" })).toBe(false);
    expect(reviewIsOpen({ state: "closed" })).toBe(false);
  });

  test("a working task shows its reason beside the step when present", () => {
    const task = {
      id: "t",
      owner: { type: "project", id: "p" },
      state: "working",
      step: "check",
      reason: 'queue "checks" is full',
      queue: "default",
      chat: "t",
      createdAt: 1,
      updatedAt: 1,
    } as const;
    expect(taskNote(task)).toBe('Running checks, queue "checks" is full');
    expect(taskStateLine(task)).toBe('Running checks, queue "checks" is full');
  });
});

describe("taskStateLine", () => {
  const sample = (state: "queued" | "working" | "pending" | "done" | "closed", extra: { step?: "prepare" | "work" | "check" | "merge" | "review"; reason?: string } = {}) => ({
    id: "t1",
    owner: { type: "project" as const, id: "p1" },
    state,
    queue: "default",
    chat: "c1",
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });

  test("says the state once: step word while working, state and reason otherwise", () => {
    expect(taskStateLine(sample("working", { step: "work" }))).toBe("Working");
    expect(taskStateLine(sample("working", { step: "check" }))).toBe("Running checks");
    expect(taskStateLine(sample("working", { step: "review" }))).toBe("Working, in review");
    expect(taskStateLine(sample("working", { step: "merge", reason: 'queue "checks" is full' }))).toBe(
      'Merging, queue "checks" is full',
    );
    expect(taskStateLine(sample("working"))).toBe("Working");
    expect(taskStateLine(sample("pending", { reason: "waiting for acceptance" }))).toBe("Pending, waiting for acceptance");
    expect(taskStateLine(sample("pending"))).toBe("Pending");
    expect(taskStateLine(sample("queued", { reason: "waiting for t0" }))).toBe("Queued, waiting for t0");
    expect(taskStateLine(sample("done"))).toBe("Done");
    expect(taskStateLine(sample("closed"))).toBe("Closed");
  });
});

describe("taskListRows", () => {
  const make = (id: string, state: "queued" | "working" | "pending" | "done" | "closed", extra: Partial<Parameters<typeof taskListRows>[0][number]> = {}) => ({
    id,
    title: id,
    owner: { type: "project" as const, id: "p1" },
    state,
    queue: "default",
    chat: `chat-${id}`,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });

  test("leaves a review out when the reviewed task is known, and keeps it when it is pending or asks a question", () => {
    const parent = make("t1", "pending");
    const hidden = make("r-working", "working", { reviewOf: "t1" });
    const pending = make("r-pending", "pending", { reviewOf: "t1" });
    const asking = make("r-asking", "working", { reviewOf: "t1" });
    expect(taskListRows([parent, hidden, pending, asking], { asking: (task) => task.id === asking.id }).map((task) => task.id)).toEqual([
      "t1",
      "r-pending",
      "r-asking",
    ]);
  });

  test("keeps a review when the task it reviews is not known, and hides it once the app knows that task", () => {
    const hidden = make("r1", "done", { reviewOf: "t9" });
    expect(taskListRows([hidden], { known: () => false }).map((task) => task.id)).toEqual(["r1"]);
    expect(taskListRows([hidden], { known: () => true })).toEqual([]);
    expect(taskListRows([make("t9", "done"), hidden]).map((task) => task.id)).toEqual(["t9"]);
    expect(taskListRows([hidden], { known: (id) => id === "t9" })).toEqual([]);
  });

  test("keeps every task from a server without reviewOf as before", () => {
    const tasks = [make("t1", "working"), make("t2", "done")];
    expect(taskListRows(tasks, { known: () => true }).map((task) => task.id)).toEqual(["t1", "t2"]);
  });
});

describe("taskIsAsking", () => {
  const running = {
    id: "t2",
    owner: { type: "project" as const, id: "p1" },
    state: "working" as const,
    step: "work" as const,
    queue: "default",
    chat: "chat-t2",
    createdAt: 1,
    updatedAt: 1,
  };
  const question = { id: "q1", text: "Keep going?", askedAt: 1 };

  test("is true when the inbox has an open question for the task (or its chat), and false otherwise", () => {
    expect(taskIsAsking(running, { inbox: { items: [{ kind: "question", chat: "chat-t2", question, task: running }] } })).toBe(true);
    expect(taskIsAsking(running, { inbox: { items: [{ kind: "question", chat: "chat-t2", question }] } })).toBe(true);
    expect(taskIsAsking(running, { inbox: { items: [{ kind: "question", chat: "other", question, task: { ...running, id: "t9", chat: "chat-t9" } }] } })).toBe(false);
    expect(taskIsAsking(running, { inbox: { items: [] } })).toBe(false);
    expect(taskIsAsking(running)).toBe(false);
  });

  test("is true while the open chat has questions, and turns false once they are gone", () => {
    expect(taskIsAsking(running, { chatQuestions: [question] })).toBe(true);
    expect(taskIsAsking(running, { chatQuestions: [] })).toBe(false);
  });
});

describe("waitingForTask and waitingTasksText", () => {
  const make = (id: string, state: "queued" | "working" | "pending" | "done" | "closed", extra: { reason?: string; after?: readonly string[]; title?: string } = {}) => ({
    id,
    owner: { type: "project" as const, id: "p1" },
    state,
    queue: "default",
    chat: `c-${id}`,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });

  test("finds queued or pending tasks waiting for a task via reason or after", () => {
    const candidates = [
      make("t1", "pending"),
      make("t2", "queued", { reason: "waiting for tasks: t1, t9", title: "Follow up" }),
      make("t3", "queued", { after: ["t1"], title: "Explicit after" }),
      make("t4", "queued", { reason: "waiting for t10" }),
      make("t5", "done", { reason: "waiting for tasks: t1" }),
      make("t6", "queued", { reason: "waiting for t1", title: "Single form" }),
    ];
    expect(waitingForTask("t1", candidates).map((task) => task.id)).toEqual(["t2", "t3", "t6"]);
    expect(waitingTasksText(-1)).toBeUndefined();
    expect(waitingTasksText(0)).toBeUndefined();
    expect(waitingTasksText(1)).toBe("1 task waits for this");
    expect(waitingTasksText(2)).toBe("2 tasks wait for this");
    expect(waitingTasksText(5)).toBe("5 tasks wait for this");
  });

  test("the index of all the tasks gives for each task what waitingForTask gives, in the same order", () => {
    const candidates = [
      make("t1", "pending"),
      make("t2", "queued", { reason: "waiting for tasks: t1, t9" }),
      make("t3", "queued", { after: ["t1", "t1", "t2"] }),
      make("t4", "queued", { reason: "waiting for t10" }),
      make("t5", "done", { reason: "waiting for tasks: t1" }),
      make("t6", "queued", { reason: "waiting for t1" }),
      make("t7", "pending", { after: ["t7"] }),
      make("t8", "queued", { reason: 'queue "default" is full' }),
    ];
    const index = waitingIndex(candidates);
    for (const id of ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10", "none"]) {
      expect(index(id)).toEqual(waitingForTask(id, candidates));
    }
    expect(index("t1").map((task) => task.id)).toEqual(["t2", "t3", "t6"]);
    expect(index("t7")).toEqual([]);
  });
});

test("an answer carries what was written beside what was picked, and shows both", () => {
  const one = { id: "q1", text: "Which?" } as Parameters<typeof answerFor>[0];
  expect(answerFor(one, { choice: "Add", text: " and test it " })).toEqual({ body: { choice: "Add", text: "and test it" }, shown: "Add" });
  expect(answerFor(one, { choice: "Add", text: "  " })).toEqual({ body: { choice: "Add" }, shown: "Add" });
  expect(answerFor({ ...one, multiple: true }, { choices: ["a", "b"], text: "c" })).toEqual({ body: { choices: ["a", "b"], text: "c" }, shown: "a, b, c" });
});
