import { expect, test } from "bun:test";
import { beginAgentLink, endOpenLink, nextLinkToRun } from "../../src/tasks/links.ts";
import type { Task } from "../../src/tasks/types.ts";

test("read-only links run in order and retries get new numbers before work", () => {
  let task: Task = {
    id: "t", owner: { type: "project", id: "p" },
    opener: { type: "chat", id: "c" },
    rules: { after: [], queue: "q", checks: [], doneBy: "checks", openerAuthorised: false },
    state: "working", step: "work", messages: [], head: 0, checked: -1, merged: -1,
    fails: 0, waived: [], accepted: false, prepareRun: 0, createdAt: 0, updatedAt: 0,
    chain: [
      { kind: "plan", doer: "agent", changes: false, reviews: false },
      { kind: "design", doer: "agent", changes: false, reviews: false },
      { kind: "code", doer: "agent", changes: true, reviews: false },
      { kind: "check", doer: "exec", changes: false, reviews: false },
    ],
  };
  expect(nextLinkToRun(task)).toMatchObject({ link: { kind: "plan" }, ownTask: true });
  task = beginAgentLink(task, "plan", "p1", 1, "c1");
  task = endOpenLink(task, 2, "failed");
  expect(nextLinkToRun(task)?.link.kind).toBe("plan");
  task = beginAgentLink(task, "plan", "p2", 3, "c1");
  task = endOpenLink(task, 4, "passed", { commit: "c1" });
  expect(nextLinkToRun(task)?.link.kind).toBe("design");
  task = beginAgentLink(task, "design", "d1", 5, "c1");
  task = endOpenLink(task, 6, "passed", { commit: "c1" });
  expect(task.links?.map((link) => [link.number, link.taskId, link.state])).toEqual([
    [1, "p1", "failed"], [2, "p2", "passed"], [3, "d1", "passed"],
  ]);
  expect(nextLinkToRun(task)).toMatchObject({ link: { kind: "code" }, ownTask: false });
});
