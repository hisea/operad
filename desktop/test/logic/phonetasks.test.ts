import { expect, test } from "bun:test";
import type { Inbox, TaskSummary } from "../../src/api/operad-api";
import { entryKey, headingIndices, nextShown, PART, rowLine, taskEntries, waitingOn } from "../../src/logic/phonetasks";

function task(id: string, extra: Partial<TaskSummary> = {}): TaskSummary {
  return { id, owner: { type: "project", id: "p1" }, state: "pending", queue: "default", chat: `chat-${id}`, createdAt: 1, updatedAt: 1, ...extra };
}

test("Active holds Pending, Working and Queued in that order, each with its count, newest first", () => {
  const tasks = [task("q", { state: "queued" }), task("w", { state: "working" }), task("p1"), task("p2", { updatedAt: 5 }), task("d", { state: "done" })];
  const { entries, total } = taskEntries(tasks, "active", 100);
  expect(total).toBe(4);
  expect(entries).toEqual([
    { kind: "heading", state: "pending", count: 2 },
    { kind: "row", id: "p2", last: false },
    { kind: "row", id: "p1", last: true },
    { kind: "heading", state: "working", count: 1 },
    { kind: "row", id: "w", last: true },
    { kind: "heading", state: "queued", count: 1 },
    { kind: "row", id: "q", last: true },
  ]);
  expect(headingIndices(entries)).toEqual([0, 3, 5]);
});

test("Done and Closed hold their own tasks only", () => {
  const tasks = [task("d", { state: "done" }), task("c", { state: "closed" }), task("p")];
  expect(taskEntries(tasks, "done", 10).entries.map(entryKey)).toEqual(["group:done", "d"]);
  expect(taskEntries(tasks, "closed", 10).entries.map(entryKey)).toEqual(["group:closed", "c"]);
});

test("only the first rows asked for are taken, and the heading still counts them all", () => {
  const tasks = Array.from({ length: 450 }, (_, at) => task(`d${at}`, { state: "done", updatedAt: 1000 - at }));
  const first = taskEntries(tasks, "done", PART);
  expect(first.entries.length).toBe(PART + 1);
  expect(first.entries[0]).toEqual({ kind: "heading", state: "done", count: 450 });
  expect(first.total).toBe(450);
  expect(first.tasks.size).toBe(PART);
  expect(nextShown(PART, 450)).toBe(2 * PART);
  expect(nextShown(440, 450)).toBe(450);
});

test("a group none of whose rows is taken has no heading", () => {
  const tasks = [task("p"), task("w", { state: "working" })];
  expect(taskEntries(tasks, "active", 1).entries.map(entryKey)).toEqual(["group:pending", "p"]);
});

test("a review of a task in the list is not a row unless it is pending; the links of a chain are not rows", () => {
  const tasks = [
    task("a", { state: "working" }),
    task("r", { state: "working", step: "review", reviewOf: "a" }),
    task("r2", { state: "pending", reviewOf: "a" }),
    task("c", { state: "working", progress: [] }),
    task("c-1", { state: "working" }),
  ];
  const ids = taskEntries(tasks, "active", 10).entries.flatMap((entry) => (entry.kind === "row" ? [entry.id] : []));
  expect(ids.sort()).toEqual(["a", "c", "r2"]);
});

test("a task that is over says its model and how long ago it ended", () => {
  const now = 10 * 60_000;
  expect(rowLine(task("d", { state: "done", model: "anthropic/opus", updatedAt: 0 }), now)).toBe("opus, 10m ago");
  expect(rowLine(task("p", { reason: "waiting for acceptance", model: "anthropic/opus" }), now)).toBe("opus, waiting for acceptance");
});

test("the number beside a project counts what waits on it", () => {
  const inbox: Inbox = {
    items: [
      { kind: "task", task: task("a") },
      { kind: "task", task: task("b", { owner: { type: "bot", id: "b1" } }) },
      // A bot with the id of a project is another owner.
      { kind: "task", task: task("e", { owner: { type: "bot", id: "p1" } }) },
      { kind: "question", chat: "c", question: { id: "q", text: "?", askedAt: 1 }, task: task("c") },
    ],
  };
  expect(waitingOn(inbox, { type: "project", id: "p1" })).toBe(2);
  expect(waitingOn(inbox, { type: "bot", id: "b1" })).toBe(1);
  expect(waitingOn(inbox, { type: "bot", id: "p1" })).toBe(1);
  expect(waitingOn(inbox, { type: "project", id: "zz" })).toBe(0);
});
