import { expect, test } from "bun:test";
import type { TaskSummary } from "../../src/api/operad-api";
import { ago, groupByState, stepBars } from "../../src/logic/steps";

const task = (id: string, state: TaskSummary["state"], extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  owner: { type: "project", id: "p" },
  state,
  queue: "default",
  chat: `c-${id}`,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

test("the four bars follow the state and the step", () => {
  expect(stepBars(task("a", "working", { step: "check" }))).toEqual(["done", "done", "now", "todo"]);
  expect(stepBars(task("a", "working", { step: "review" }))).toEqual(["done", "done", "done", "now"]);
  expect(stepBars(task("a", "working"))).toEqual(["now", "todo", "todo", "todo"]);
  expect(stepBars(task("a", "pending", { reason: "Waiting for acceptance" }))).toEqual(["done", "done", "done", "todo"]);
  expect(stepBars(task("a", "pending", { reason: "Checks failed: a test" }))).toEqual(["done", "done", "bad", "todo"]);
  expect(stepBars(task("a", "done"))).toEqual(["done", "done", "done", "done"]);
  expect(stepBars(task("a", "queued"))).toEqual(["todo", "todo", "todo", "todo"]);
});

test("times are short", () => {
  const minute = 60_000;
  expect(ago(30 * minute, 28 * minute)).toBe("2m");
  expect(ago(0, 10)).toBe("0m");
  expect(ago(90 * minute, 0)).toBe("1h");
  expect(ago(50 * 60 * minute, 0)).toBe("2d");
});

test("the table groups by state: pending, working, queued, done, closed; newest first", () => {
  const groups = groupByState([
    task("q", "queued"),
    task("d", "done"),
    task("p1", "pending", { updatedAt: 1 }),
    task("p2", "pending", { updatedAt: 5 }),
    task("w", "working"),
  ]);
  expect(groups.map((group) => [group.state, group.tasks.map((one) => one.id)])).toEqual([
    ["pending", ["p2", "p1"]],
    ["working", ["w"]],
    ["queued", ["q"]],
    ["done", ["d"]],
  ]);
});
