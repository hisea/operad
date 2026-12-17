/** Going past a failed check (ADR 0002 D5) and the commit a review reads (D6). */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  TaskAuthorisationError,
  TaskStateError,
  openStore,
  openTasks,
  type Tasks,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function failed(authorised: boolean): Promise<{ tasks: Tasks; id: string }> {
  const root = await tempRoot();
  const tasks = openTasks({
    store: openStore({ path: join(root, "store.sqlite") }),
    maxCheckFailures: 1,
  });
  const task = tasks.open({
    owner: { type: "project", id: "p" },
    opener: { type: "session", id: "lead" },
    message: "change",
    rules: { checks: ["false"], openerAuthorised: authorised },
  });
  tasks.start(task.id);
  tasks.finishWork(task.id);
  tasks.checkFailed(task.id, "exit 1");
  expect(tasks.get(task.id)?.state).toBe("pending");
  return { tasks, id: task.id };
}

describe("a task whose checks failed", () => {
  test("no agent accepts it, an authorised opener included", async () => {
    const { tasks, id } = await failed(true);
    expect(() => tasks.accept(id, "opener")).toThrow(TaskAuthorisationError);
    expect(() => tasks.accept(id, "opener", { pastFailedChecks: true })).toThrow(
      TaskAuthorisationError,
    );
    expect(tasks.get(id)?.state).toBe("pending");
  });

  test("a person goes past it only by confirming", async () => {
    const { tasks, id } = await failed(false);
    expect(() => tasks.accept(id, "person")).toThrow(TaskStateError);
    expect(tasks.accept(id, "person", { pastFailedChecks: true })).toMatchObject({
      state: "working",
      step: "merge",
      unchecked: 1,
    });
    expect(tasks.completeMerge(id).state).toBe("done");
  });

  test("a reply withdraws the confirmation", async () => {
    const { tasks, id } = await failed(false);
    tasks.accept(id, "person", { pastFailedChecks: true });
    expect(tasks.reply(id, "fix it instead").unchecked).toBeUndefined();
  });
});

describe("a reply no round has worked on", () => {
  async function replied(): Promise<{ tasks: Tasks; id: string }> {
    const root = await tempRoot();
    const tasks = openTasks({ store: openStore({ path: join(root, "store.sqlite") }) });
    const { id } = tasks.open({
      owner: { type: "project", id: "p" },
      opener: { type: "session", id: "lead" },
      message: "change",
      rules: { checks: ["true"], openerAuthorised: true, doneBy: "accept" },
    });
    tasks.start(id);
    tasks.finishWork(id);
    tasks.checkPassed(id);
    tasks.reply(id, "rewrite it");
    tasks.start(id);
    tasks.stepFailed(id, "the agent stopped");
    return { tasks, id };
  }

  test("keeps the old work from being accepted or checked again", async () => {
    const { tasks, id } = await replied();
    expect(() => tasks.accept(id, "person")).toThrow(TaskStateError);
    expect(() => tasks.accept(id, "opener")).toThrow(TaskStateError);
    expect(() => tasks.recheck(id)).toThrow(TaskStateError);
    expect(tasks.updateRules(id, { checks: ["other"], doneBy: "checks" }).state).toBe("pending");
  });

  test("is worked on by the next finished round", async () => {
    const { tasks, id } = await replied();
    tasks.reply(id, "try again");
    tasks.start(id);
    tasks.finishWork(id);
    tasks.checkPassed(id);
    expect(tasks.accept(id, "person").step).toBe("merge");
  });
});

test("a review records the commit it read", async () => {
  const root = await tempRoot();
  const tasks = openTasks({ store: openStore({ path: join(root, "store.sqlite") }) });
  const review = tasks.open({
    owner: { type: "project", id: "p" },
    opener: { type: "session", id: "lead" },
    message: "review",
    review: { of: "t1", commit: "aaa" },
    rules: {},
  });
  expect(tasks.reviewRead(review.id, "bbb").review).toEqual({ of: "t1", commit: "bbb" });
  expect(tasks.get(review.id)?.review?.commit).toBe("bbb");
});
