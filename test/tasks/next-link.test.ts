import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { attachAgentLink, beginAgentLink, beginCheckLink, beginNextWorkLink, endOpenLink, finishAgentLink, nextLinkToRun, startsWithoutPlace } from "../../src/tasks/links.ts";
import { chainProgress } from "../../src/tasks/chain-progress.ts";
import { readTasks, saveTask } from "../../src/tasks/persistence.ts";
import { openStore } from "../../src/store/index.ts";
import { linkProblem } from "../../src/tasks/link-check.ts";
import type { Task } from "../../src/tasks/types.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

test("read-only links run in order and retries get new numbers before work", async () => {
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
  expect(startsWithoutPlace(task)).toBe(true);
  let movement = beginNextWorkLink(task, 1);
  expect(linkProblem(movement)).toBeUndefined();
  expect(linkProblem({ ...movement, agent: "fake" })).toContain("has an agent");
  expect(movement.links?.[0]).toMatchObject({ kind: "plan", state: "open" });
  movement = attachAgentLink(movement, "p1", "c1");
  expect(linkProblem(movement)).toBeUndefined();
  expect(movement.links?.[0]).toMatchObject({ taskId: "p1", commit: "c1" });
  movement = finishAgentLink(movement, 2, "passed", "c1");
  expect(movement.links?.[1]).toMatchObject({ kind: "design", state: "open" });
  movement = finishAgentLink(movement, 3, "failed", "c1");
  expect(movement.links?.[1]?.state).toBe("failed");
  task = beginAgentLink(task, "plan", "p1", 1, "c1");
  const store = openStore({ path: join(await tempRoot(), "store.sqlite") });
  try {
    saveTask(store, task, "test:link");
    expect(readTasks(store)[0]?.links?.[0]?.taskId).toBe("p1");
  } finally {
    store.close();
  }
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
  expect(startsWithoutPlace(task)).toBe(false);
  const code = beginNextWorkLink({ ...task, links: [] }, 7);
  const broken = { ...code, links: code.links?.map((item) => ({ ...item, kind: "code" })) };
  expect(linkProblem(broken)).toContain('before "plan" passed');
});

test("a link entered again keeps the commit it first began on", () => {
  const opened: Task = {
    id: "t", owner: { type: "project", id: "p" },
    opener: { type: "chat", id: "c" },
    rules: { after: [], queue: "q", checks: [], doneBy: "checks", openerAuthorised: false },
    state: "working", step: "work", messages: [], head: 0, checked: -1, merged: -1,
    fails: 0, waived: [], accepted: false, prepareRun: 0, createdAt: 0, updatedAt: 0,
    chain: [
      { kind: "image", doer: "agent", changes: true, reviews: false },
      { kind: "page", doer: "agent", changes: true, reviews: false },
    ],
    chainRun: { position: 1, rounds: 0, news: 0 },
  };
  const began = attachAgentLink(beginNextWorkLink(opened, 1), "t-1", "c1");
  const ended = endOpenLink(began, 2, "passed", { commit: "c2" });
  const again = beginNextWorkLink(ended, 3);
  expect(again.links).toMatchObject([{ number: 1, state: "open", reenteredAt: [3] }]);
  expect(attachAgentLink(again, "t-1", "c3").links?.[0]).toMatchObject({ commit: "c3", startCommit: "c1" });
});

test("the own link's runs after its own failure and after a return are counted apart, also from the store", async () => {
  const opened: Task = {
    id: "t", owner: { type: "project", id: "p" },
    opener: { type: "chat", id: "c" },
    rules: { after: [], queue: "q", checks: [], doneBy: "checks", openerAuthorised: false },
    state: "working", step: "work", messages: [], head: 0, checked: -1, merged: -1,
    fails: 0, waived: [], accepted: false, prepareRun: 0, createdAt: 0, updatedAt: 0,
    chain: [
      { kind: "code", doer: "agent", changes: true, reviews: false },
      { kind: "check", doer: "exec", changes: false, reviews: false },
    ],
    chainRun: { position: 0, rounds: 0, news: 0 },
  };
  const store = openStore({ path: join(await tempRoot(), "store.sqlite") });
  try {
    /** Runs the own link to each end, a failed check after each pass, then enters it once more. */
    const after = (...ends: readonly ("passed" | "failed")[]) => {
      let task = opened;
      let at = 0;
      for (const end of ends) {
        task = endOpenLink(beginNextWorkLink(task, (at += 1)), (at += 1), end);
        if (end === "passed") {
          task = endOpenLink(beginCheckLink(task, (at += 1)), (at += 1), "returned", { returnedTo: 1, returnedBy: "failure" });
        }
      }
      saveTask(store, beginNextWorkLink(task, (at += 1)), "test:link");
      const [read] = readTasks(store);
      const code = read === undefined ? undefined : chainProgress(read)?.[0];
      return { runs: code?.runs, failures: code?.failures, sentBack: code?.sentBack };
    };
    expect(after("failed", "failed")).toEqual({ runs: 3, failures: 2, sentBack: 0 });
    expect(after("passed", "passed")).toEqual({ runs: 3, failures: 0, sentBack: 2 });
    expect(after("failed", "passed")).toEqual({ runs: 3, failures: 1, sentBack: 1 });
    expect(after("passed", "failed")).toEqual({ runs: 3, failures: 1, sentBack: 1 });
  } finally {
    store.close();
  }
});

test("a check the person stopped carries the commit of the nearest work link, whatever its kind", () => {
  const link = (number: number, kind: string, state: "passed" | "open", commit?: string) => ({
    id: `t-${number}`, number, kind, state, startedAt: number, ...(commit === undefined ? {} : { commit }),
  });
  const task: Task = {
    id: "t", owner: { type: "project", id: "p" },
    opener: { type: "chat", id: "c" },
    rules: { after: [], queue: "q", checks: [], doneBy: "accept", openerAuthorised: false },
    state: "working", step: "check", messages: [], head: 2, checked: -1, merged: -1,
    fails: 0, waived: [], accepted: false, prepareRun: 0, createdAt: 0, updatedAt: 0,
    chain: [
      { kind: "code", doer: "agent", changes: true, reviews: false },
      { kind: "check", doer: "exec", changes: false, reviews: false },
      { kind: "fix", doer: "agent", changes: true, reviews: false },
      { kind: "recheck", doer: "exec", changes: false, reviews: false },
    ],
    links: [
      link(1, "code", "passed", "c1"),
      link(2, "check", "passed", "c1"),
      link(3, "fix", "passed", "c2"),
      link(4, "recheck", "open"),
    ],
  };
  expect(endOpenLink(task, 9, "stoppedByPerson").links?.[3]?.commit).toBe("c2");
  expect(endOpenLink(task, 9, "stoppedByRestart").links?.[3]?.commit).toBe("c2");
});
