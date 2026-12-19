/** How a chain moves, on records alone, and what its stored place must agree with. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  linkProblem,
  openStore,
  type ChainLink,
  type Task,
  type TaskLink,
} from "../../src/index.ts";
import {
  agentLinkPassed,
  chainFailed,
  mergeCheckDecides,
  replyChanges,
  replyReturn,
} from "../../src/tasks/chain-run.ts";
import { beginNextWorkLink } from "../../src/tasks/links.ts";
import { readTask, saveTask } from "../../src/tasks/persistence.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const agent = (kind: string, changes: boolean, reviews = false): ChainLink => ({
  kind,
  doer: "agent",
  changes,
  reviews,
  queue: "q",
  brief: `${kind}.md`,
});
const CHECK: ChainLink = {
  kind: "check",
  doer: "exec",
  changes: false,
  reviews: false,
  commands: [{ run: "true" }],
  queue: "q",
};
const CHAIN = [agent("image", true), agent("code", true), CHECK, agent("review", false, true)];

const open = (number: number, kind: string, at: number): TaskLink => ({
  id: `t-${number}`,
  number,
  kind,
  state: "open",
  startedAt: at,
});
const passed = (number: number, kind: string, at: number): TaskLink => ({
  ...open(number, kind, at),
  state: "passed",
  endedAt: at + 1,
});

function standing(
  position: number,
  links: readonly TaskLink[],
  more: Partial<Task> = {},
): Task {
  return {
    id: "t",
    owner: { type: "project", id: "p" },
    opener: { type: "session", id: "lead" },
    messages: [{ text: "do it", time: 1 }],
    rules: { after: [], queue: "q", checks: ["true"], doneBy: "accept", openerAuthorised: false },
    state: "working",
    step: "check",
    fails: 0,
    head: 2,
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
    chainRun: { position, rounds: 0, news: 1 },
    ...more,
  };
}

const AT_CHECK = [passed(1, "image", 1), passed(2, "code", 3), open(3, "check", 5)];

describe("a chain's moves", () => {
  test("a failure returns to the nearest changing link, which keeps its number", () => {
    const back = chainFailed(standing(2, AT_CHECK), { reason: "r" }, 10, 2);
    expect(back).toMatchObject({
      state: "queued",
      chainRun: { position: 1, rounds: 1 },
    });
    expect(linkProblem(back)).toBeUndefined();
    const begun = beginNextWorkLink({ ...back, state: "working", step: "work" }, 11);
    expect(begun.links?.map((link) => `${link.number} ${link.state}`)).toEqual([
      "1 passed",
      "2 open",
      "3 returned",
    ]);
    expect(linkProblem(begun)).toBeUndefined();
    const on = agentLinkPassed(begun, 12, {});
    expect(on.links?.at(-1)).toMatchObject({ number: 4, kind: "check", state: "open" });
    expect(on.chainRun?.rounds).toBe(1);
  });

  test("the last failure the limit allows waits with its reason", () => {
    const waits = chainFailed(standing(2, AT_CHECK), { reason: "the reason" }, 10, 1);
    expect(waits).toMatchObject({
      state: "pending",
      reason: "the reason",
      chainRun: { position: 2, rounds: 1 },
    });
    expect(waits.links?.at(-1)?.state).toBe("failed");
    expect(linkProblem(waits)).toBeUndefined();
  });

  test("a reply returns from a check and sets the count to zero", () => {
    const task = standing(2, AT_CHECK, { chainRun: { position: 2, rounds: 1, news: 1 } });
    const told = { ...task, ...replyChanges(task, true) };
    expect(replyReturn(task, told, 10)).toMatchObject({
      state: "queued",
      accepted: false,
      unworked: true,
      chainRun: { position: 1, rounds: 0 },
    });
    expect(replyChanges(task, false).chainRun).toBeUndefined();
    expect(replyReturn({ ...task, step: "work" }, told, 10)).toBeUndefined();
  });

  test("the merge's check decides only for commits no check has judged", () => {
    const end = standing(4, [], { state: "pending", step: undefined });
    expect(mergeCheckDecides(end)).toBe(true);
    expect(mergeCheckDecides({ ...end, checked: 2 })).toBe(false);
    expect(mergeCheckDecides({ ...end, failedRevision: 2 })).toBe(false);
    expect(mergeCheckDecides({ ...end, chainRun: undefined })).toBe(false);
  });
});

describe("a chain's stored place", () => {
  test("is read back as it was stored", async () => {
    const store = openStore({ path: join(await tempRoot(), "store.sqlite"), follow: false });
    try {
      const chainRun = { position: 2, rounds: 1, news: 1 };
      saveTask(store, standing(2, AT_CHECK, { chainRun }), "test:saved");
      expect(readTask(store, "t")?.chainRun).toEqual(chainRun);
    } finally {
      store.close();
    }
  });

  test("must agree with the links, the state and the approvals", () => {
    const good = standing(2, AT_CHECK);
    expect(linkProblem(good)).toBeUndefined();
    const place = (change: { position?: number; rounds?: number; news?: number }): Task => ({
      ...good,
      chainRun: { position: 2, rounds: 0, news: 1, ...change },
    });
    expect(linkProblem(place({ position: 5 }))).toContain("stands at 5 of a chain of 4 links");
    expect(linkProblem(place({ rounds: -1 }))).toContain("counts -1 returns");
    expect(linkProblem(place({ news: 2 }))).toContain("no message 2");
    expect(linkProblem(place({ position: 1 }))).toContain("not where the chain stands");
    expect(linkProblem({ ...good, accepted: true })).toContain("accepted while link");
    expect(linkProblem({ ...good, agent: "fake" })).toContain("an agent while its check runs");
    const stale: TaskLink[] = [
      { ...passed(1, "image", 1), reenteredAt: [4] },
      passed(2, "code", 3),
      open(3, "check", 5),
    ];
    expect(linkProblem(standing(2, stale))).toContain("from before an earlier link ran again");
    const ended = [
      passed(1, "image", 1),
      passed(2, "code", 3),
      passed(3, "check", 5),
      passed(4, "review", 7),
    ];
    expect(
      linkProblem(standing(4, ended, { state: "done", step: undefined, merged: 1 })),
    ).toContain("done but not merged");
  });
});
