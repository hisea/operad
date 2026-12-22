// A test of the task's own that timed out alone is its code's fault only when
// the machine's load was below the flaky load limit.

import { describe, expect, test } from "bun:test";
import { judgeCheck, type CheckVerdict } from "../../src/projects/notcode.ts";

const CASES: readonly (readonly [name: string, load1: number, limit: number | undefined, action: CheckVerdict["action"]])[] = [
  ["below the configured limit", 1, 2, "code"],
  ["over the configured limit", 3, 2, "wait-code"],
  ["below twice the cores by default", 19, undefined, "code"],
  ["at twice the cores by default", 20, undefined, "wait-code"],
];

describe("the flaky load limit", () => {
  for (const [name, load1, limit, action] of CASES) test(name, () => {
    const verdict = judgeCheck({
      outcome: {
        passed: false,
        reason: "check failed",
        failure: { testNames: ["widget"], testFailures: [{ name: "widget", ms: 30_000 }], testFile: "test/widget.test.ts", aloneRerun: true },
      },
      changedFiles: ["test/widget.test.ts"],
      root: ".",
      load: { load1, cores: 10 },
      flakyLoadLimit: limit,
    });
    expect(verdict.action).toBe(action);
  });
});
