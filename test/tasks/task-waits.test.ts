import { describe, expect, test } from "bun:test";
import {
  assertChecks,
  assertNoCycle,
  assertOwner,
  assertStart,
  isStartDue,
} from "../../src/tasks/rules.ts";
import { TaskCycleError, TaskRuleError } from "../../src/tasks/errors.ts";
import { queuedReason } from "../../src/tasks/task-waits.ts";
import { byId, taskRecord, type TaskFields } from "./task-record-fixture.ts";

const others = byId(
  taskRecord({ id: "x", state: "closed" }),
  taskRecord({ id: "z" }),
  taskRecord({ id: "y", state: "done" }),
);

/** What a queued task says it waits for: the first of these that holds it. */
const WAITS: readonly (readonly [string, TaskFields, number, string])[] = [
  ["a place in its queue", {}, 10, 'waiting for a place in queue "default"'],
  ["paused before anything else", { paused: true, rules: { after: ["z"] } }, 10, "paused"],
  ["a task before it, before its start time", { rules: { after: ["z"], start: { kind: "at", at: 90 } } }, 10, "waiting for tasks: z"],
  ["a closed task it has not waived", { rules: { after: ["x"] } }, 10, "waiting for tasks: x"],
  ["a closed task it goes on without", { waived: ["x"], rules: { after: ["x", "y"] } }, 10, 'waiting for a place in queue "default"'],
  ["its start time", { rules: { start: { kind: "at", at: 90 } } }, 89, "starts at 90"],
  ["a start time that has come", { rules: { start: { kind: "at", at: 90 } } }, 90, 'waiting for a place in queue "default"'],
  ["the merge before it", { accepted: true, head: 1, checked: 1 }, 10, "waiting to merge"],
];

describe("why a queued task waits", () => {
  test.each(WAITS)("%s", (_name, fields, now, reason) => {
    expect(queuedReason(taskRecord(fields), others, now)).toBe(reason);
  });

  test("a start time is due from that moment", () => {
    const task = taskRecord({ rules: { start: { kind: "at", at: 90 } } });
    expect([isStartDue(task, 89), isStartDue(task, 90)]).toEqual([false, true]);
  });
});

const REFUSED_RULES: readonly (readonly [string, () => unknown])[] = [
  ["an owner that is neither a project nor a bot", () => assertOwner({ type: "other", id: "x" })],
  ["a blank check command", () => assertChecks([" "])],
  ["an interval of nothing", () => assertStart({ kind: "repeat", everyMs: 0 })],
  ["a start of no known kind", () => assertStart({ kind: "soon" })],
];

describe("rules that are refused", () => {
  test.each(REFUSED_RULES)("%s", (_name, act) => {
    expect(act).toThrow(TaskRuleError);
  });

  test.each([
    [["c"], "a → c → b → a"],
    [["a"], "a → a"],
  ])("after %p would make a cycle, which is named", (after, cycle) => {
    const edges = new Map([["a", [] as string[]], ["b", ["a"]], ["c", ["b"]]]);
    const act = () => assertNoCycle("a", after, (id) => edges.get(id) ?? []);
    expect(act).toThrow(TaskCycleError);
    expect(act).toThrow(cycle);
  });
});
