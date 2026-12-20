/** How each link of a chain stands, as a list of tasks shows it. */

import { describe, expect, test } from "bun:test";
import type { ChainLink, Task, TaskLink } from "../../src/index.ts";
import { chainProgress, type LinkProgressState } from "../../src/tasks/chain-progress.ts";

const code: ChainLink = { kind: "code", doer: "agent", changes: true, reviews: false, queue: "q" };
const check: ChainLink = { kind: "check", doer: "exec", changes: false, reviews: false, commands: ["true"] };
const look: ChainLink = { kind: "look", doer: "person", changes: false, reviews: false };
const CHAIN = [code, check, look];

const link = (number: number, kind: string, state: TaskLink["state"], more: Partial<TaskLink> = {}): TaskLink => ({
  id: `t-${number}`,
  number,
  kind,
  state,
  startedAt: number * 10,
  ...(state === "open" ? {} : { endedAt: number * 10 + 5 }),
  ...more,
});

function task(more: Partial<Task>, links: readonly TaskLink[], position?: number): Task {
  return {
    id: "t",
    owner: { type: "project", id: "p" },
    opener: { type: "session", id: "lead" },
    messages: [{ text: "do it", time: 1 }],
    rules: { after: [], queue: "q", checks: ["true"], doneBy: "accept", openerAuthorised: true },
    state: "working",
    fails: 0,
    head: 1,
    checked: -1,
    merged: -1,
    accepted: false,
    waived: [],
    changed: true,
    prepareRun: 0,
    createdAt: 1,
    updatedAt: 1,
    chain: CHAIN,
    links,
    ...(position === undefined ? {} : { chainRun: { position, rounds: 0, news: 1 } }),
    ...more,
  };
}

const states = (given: Task) => chainProgress(given)?.map((item) => item.state);
const failed: Partial<TaskLink> = { returnedTo: 1, returnedBy: "failure" };

describe("the progress of a chain", () => {
  test("says which links passed, which one runs and which are later", () => {
    const given = task({ step: "check" }, [link(1, "code", "passed"), link(2, "check", "open")], 1);
    expect(chainProgress(given)).toEqual([
      { kind: "code", doer: "agent", state: "passed", runs: 1, failures: 0, sentBack: 0, startedAt: 10, endedAt: 15 },
      { kind: "check", doer: "exec", state: "running", runs: 1, failures: 0, sentBack: 0, startedAt: 20 },
      { kind: "look", doer: "person", state: "later", runs: 0, failures: 0, sentBack: 0 },
    ]);
  });

  test("counts an agent link entered again and each record of the others", () => {
    const given = task({ step: "check" }, [
      link(1, "code", "passed", { reenteredAt: [30] }),
      link(2, "check", "returned", failed),
      link(3, "check", "stoppedByRestart"),
      link(4, "check", "open"),
    ], 1);
    expect(chainProgress(given)?.slice(0, 2)).toEqual([
      { kind: "code", doer: "agent", state: "passed", runs: 2, failures: 0, sentBack: 1, startedAt: 30, endedAt: 15 },
      { kind: "check", doer: "exec", state: "running", runs: 2, failures: 1, sentBack: 0, startedAt: 40 },
    ]);
  });

  test("waits for the person at a person link, and says which link failed for good", () => {
    const at = [link(1, "code", "passed"), link(2, "check", "passed"), link(3, "look", "open")];
    expect(states(task({ state: "pending" }, at, 2))).toEqual(["passed", "passed", "waiting"]);
    const used = [link(1, "code", "passed"), link(2, "check", "returned", failed), link(3, "check", "failed")];
    const given = task({ state: "pending" }, used, 1);
    expect(states(given)).toEqual(["passed", "failed", "later"]);
    expect(chainProgress(given)?.[1]?.failures).toBe(2);
  });

  test("has no running link in a queue, and none left when the chain merges or is done", () => {
    const passed = [link(1, "code", "passed"), link(2, "check", "passed"), link(3, "look", "passed")];
    expect(states(task({ state: "queued" }, [link(1, "code", "passed")], 0))).toEqual(["later", "later", "later"]);
    expect(states(task({ step: "merge" }, passed, 3))).toEqual(["passed", "passed", "passed"]);
    expect(states(task({ state: "done" }, passed, 3))).toEqual(["passed", "passed", "passed"]);
  });

  test("keeps how each link ended when the person ends the chain early, and what never ran is later", () => {
    const ended: readonly Partial<Task>[] = [{ step: "merge" }, { state: "done" }, { state: "closed" }];
    const after = (...records: readonly TaskLink[]) => ended.map((more) => states(task(more, records, 1)));
    const all = (...given: LinkProgressState[]) => ended.map(() => given);
    const passed = link(1, "code", "passed");
    expect(after(passed, link(2, "check", "failed"))).toEqual(all("passed", "failed", "later"));
    expect(after(passed, link(2, "check", "returned", failed))).toEqual(all("passed", "failed", "later"));
    expect(after(passed, link(2, "check", "stoppedByPerson"))).toEqual(all("passed", "stopped", "later"));
    expect(after(passed, link(2, "check", "stoppedByRestart"))).toEqual(all("passed", "stopped", "later"));
    // Only the last run of a link counts.
    expect(after(passed, link(2, "check", "failed"), link(3, "check", "passed"))).toEqual(all("passed", "passed", "later"));
    const back = link(3, "look", "returned", { returnedTo: 1, returnedBy: "person" });
    expect(after(passed, link(2, "check", "passed"), back)).toEqual(all("passed", "passed", "stopped"));
  });

  test("is read from the records of a task that keeps the fixed steps", () => {
    const two = { chain: [code, check] };
    expect(states(task({ ...two, state: "queued" }, []))).toEqual(["later", "later"]);
    expect(states(task({ ...two, step: "prepare" }, []))).toEqual(["running", "later"]);
    expect(states(task({ ...two, step: "check" }, [link(1, "code", "passed"), link(2, "check", "open")]))).toEqual(["passed", "running"]);
    const failedLast = [link(1, "code", "passed"), link(2, "check", "failed")];
    expect(states(task({ ...two, state: "pending" }, failedLast))).toEqual(["passed", "failed"]);
    const allPassed = [link(1, "code", "passed"), link(2, "check", "passed")];
    expect(states(task({ ...two, state: "pending" }, allPassed))).toEqual(["passed", "passed"]);
  });

  test("is absent for a task with no chain and for the task of a link", () => {
    expect(chainProgress({ ...task({}, []), chain: undefined })).toBeUndefined();
    expect(chainProgress(task({ treeOf: "other" }, []))).toBeUndefined();
  });
});
