/** A chain's review link on records alone, and what the link check says of it. */

import { describe, expect, test } from "bun:test";
import { linkProblem, type ChainLink, type Task, type TaskLink } from "../../src/index.ts";
import { linkPassed, reviewAgain, withoutCheck } from "../../src/tasks/chain-run.ts";
import { attachReview, reviewLinkToOpen, waitsForReview } from "../../src/tasks/links.ts";

const CODE: ChainLink = { kind: "code", doer: "agent", changes: true, reviews: false, queue: "q", brief: "code.md" };
const CHECK: ChainLink = { kind: "check", doer: "exec", changes: false, reviews: false, queue: "q", commands: ["true"] };
const REVIEW: ChainLink = { kind: "review", doer: "agent", changes: false, reviews: true, queue: "q", brief: "review.md" };

const link = (number: number, kind: string, state: TaskLink["state"]): TaskLink => ({
  id: `t-${number}`,
  number,
  kind,
  state,
  startedAt: number * 2,
  ...(state === "open" ? {} : { endedAt: number * 2 + 1 }),
});

const AT_CHECK: Task = {
  id: "t",
  owner: { type: "project", id: "p" },
  opener: { type: "session", id: "lead" },
  messages: [{ text: "do it", time: 1 }],
  rules: { after: [], queue: "q", checks: ["true"], doneBy: "accept", openerAuthorised: false },
  state: "working",
  step: "check",
  fails: 0,
  head: 1,
  checked: 1,
  merged: -1,
  accepted: false,
  waived: [],
  changed: true,
  prepareRun: 0,
  createdAt: 1,
  updatedAt: 1,
  chain: [CODE, CHECK, REVIEW],
  links: [link(1, "code", "passed"), link(2, "check", "open")],
  chainRun: { position: 1, rounds: 0, news: 1 },
};

function numbered(task: Task, number: number, change: Partial<TaskLink>): Task {
  return {
    ...task,
    links: task.links?.map((item) => (item.number === number ? { ...item, ...change } : item)),
  };
}

describe("a chain's review link", () => {
  test("begins in the write that ends the link before it, and then names its review", () => {
    const entered = linkPassed(AT_CHECK, 10);
    expect(entered).toMatchObject({ state: "working", step: "review", chainRun: { position: 2 } });
    expect(entered.reason).toBeUndefined();
    expect(entered.links?.map((item) => `${item.number} ${item.kind} ${item.state}`)).toEqual([
      "1 code passed", "2 check passed", "3 review open",
    ]);
    expect(linkProblem(entered)).toBeUndefined();
    expect(reviewLinkToOpen(entered)?.id).toBe("t-3");
    expect(waitsForReview(entered, "older")).toBe(false);

    const named = attachReview(entered, "t-3", "abc");
    expect(named.links?.[2]).toMatchObject({ reviewTaskId: "t-3", commit: "abc" });
    expect(linkProblem(named)).toBeUndefined();
    expect(reviewLinkToOpen(named)).toBeUndefined();
    expect(waitsForReview(named, "t-3")).toBe(true);
    expect(waitsForReview(named, "older")).toBe(false);
    // A second review cannot take the link over.
    expect(attachReview(named, "other", "def")).toEqual(named);
  });

  test("is begun again only from a waiting chain that came to its review", () => {
    const ended = linkPassed(attachReview(linkPassed(AT_CHECK, 10), "t-3", "abc"), 12);
    expect(ended).toMatchObject({ state: "pending", chainRun: { position: 3 } });
    const again = reviewAgain(ended, 14);
    if (again === undefined) throw new Error("the chain did not go back to its review");
    expect(again).toMatchObject({ state: "working", step: "review", chainRun: { position: 2 } });
    expect(again.links?.at(-1)).toMatchObject({ id: "t-4", kind: "review", state: "open" });
    expect(linkProblem(again)).toBeUndefined();
    expect(reviewAgain(AT_CHECK, 14)).toBeUndefined();
    expect(reviewAgain({ ...AT_CHECK, state: "pending", step: undefined }, 14)).toBeUndefined();
    expect(reviewAgain({ ...ended, changed: false }, 14)).toBeUndefined();
    expect(reviewAgain({ ...ended, chainRun: undefined }, 14)).toBeUndefined();
    expect(reviewAgain({ ...ended, chain: [CODE, CHECK] }, 14)).toBeUndefined();
  });

  test("runs again when the checks change under a merge that a person started during it", () => {
    const merging: Task = {
      ...AT_CHECK,
      step: "merge",
      chain: [CODE, REVIEW],
      links: [
        link(1, "code", "passed"),
        { ...link(2, "review", "stoppedByPerson"), reviewTaskId: "t-2", commit: "abc" },
      ],
    };
    const again = withoutCheck(merging, true, 14);
    expect(again).toMatchObject({ state: "working", step: "review" });
    expect(linkProblem(again)).toBeUndefined();
  });
});

describe("the link check", () => {
  const named = attachReview(linkPassed(AT_CHECK, 10), "t-3", "abc");

  test("refuses a review link that disagrees with its review", () => {
    const review = (change: Partial<TaskLink>): string | undefined => linkProblem(numbered(named, 3, change));
    expect(review({ commit: undefined })).toContain("which commit it reads");
    expect(review({ reviewTaskId: undefined })).toContain("does not name its review task");
    expect(review({ reviewTaskId: "t-2" })).toContain("the review of another link");
    expect(review({ taskId: "t-3" })).toContain("another task");
    expect(linkProblem(numbered(linkPassed(named, 12), 3, { reviewTaskId: undefined }))).toContain(
      "passed without a review task",
    );
    expect(linkProblem(numbered(named, 2, { reviewTaskId: "x" }))).toContain("names a review but is none");
  });

  test("still needs the review of a task on the fixed steps to be named", () => {
    const unnamed = numbered(named, 3, { reviewTaskId: undefined, commit: undefined });
    expect(linkProblem(unnamed)).toBeUndefined();
    expect(linkProblem({ ...unnamed, chainRun: undefined })).toContain("does not name its review task");
  });
});
