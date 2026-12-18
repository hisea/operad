import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { confirmationFor, taskActions, taskNote } from "../../src/logic/tasks";

const ROOT = join(import.meta.dir, "..", "..", "..");

/** The server's two refusals of Done that a person may confirm, as its source writes them. */
const CHECKS_SOURCE = '`task "${id}" has not passed its checks on the latest work${\n          failed ? "; a person can confirm to merge it without them" : ""\n        }`';
const REVIEW_SOURCE =
  '`the latest review of task "${taskId}" has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them`';

const checksLine = (id: string): string =>
  `task "${id}" has not passed its checks on the latest work; a person can confirm to merge it without them`;
const reviewLine = (id: string): string =>
  `the latest review of task "${id}" has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them`;

describe("confirming a refused Done", () => {
  test("the server still writes the two lines the app matches", () => {
    expect(readFileSync(join(ROOT, "src/tasks/tasks.ts"), "utf8")).toContain(CHECKS_SOURCE);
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

  test("a task in review shows Working, in review", () => {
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
  });
});
