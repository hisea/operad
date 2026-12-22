import { describe, expect, test } from "bun:test";
import { isStartDue, nextRepeatTime, startDueAt, type TaskStart } from "../../src/index.ts";

const task = (start: TaskStart) => ({
  rules: { after: [], queue: "default", checks: [], doneBy: "checks" as const, openerAuthorised: false, start },
  createdAt: 1_000,
});
const every = task({ kind: "repeat", everyMs: 60_000, from: 10_000 });
const once = task({ kind: "at", at: 5_000 });

describe("start rules and repeat times", () => {
  test("an interval rule is due from its first time", () => {
    expect(startDueAt(every)).toBe(10_000);
    for (const [now, due] of [[9_999, false], [10_000, true]] as const) {
      expect([now, isStartDue(every, now)]).toEqual([now, due]);
    }
  });

  test("an interval rule gives the next time after now; a single time has none", () => {
    for (const [now, next] of [[10_000, 70_000], [69_999, 70_000], [70_000, 130_000]] as const) {
      expect([now, nextRepeatTime(every, now)]).toEqual([now, next]);
    }
    expect(nextRepeatTime(once, 5_000)).toBeUndefined();
  });
});
