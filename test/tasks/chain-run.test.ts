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
  linkPassed,
  mergeCheckDecides,
  replyChanges,
  replyReturn,
} from "../../src/tasks/chain-run.ts";
import { beginNextWorkLink, startOwnLink } from "../../src/tasks/links.ts";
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

const PLAN = agent("plan", false);
const READ = agent("read", false);

/** The chain, where it stands, its links, and the task as the passing link leaves it. */
const ENDS: readonly (readonly [string, readonly ChainLink[], number, Partial<Task>, Partial<Task>])[] = [
  ["a check before a review opens the review", CHAIN, 2, {}, { state: "working", step: "review" }],
  ["a review before a check goes on to it", [agent("code", true), agent("review", false, true), CHECK], 1, { step: "review" }, { state: "working", step: "check" }],
  ["the last link, with changes, waits for acceptance", [agent("code", true), CHECK], 1, {}, { state: "pending", reason: "waiting for you to accept the task" }],
  ["nothing changed and no agent left: done, with no check or review", [agent("code", true), READ, CHECK, agent("review", false, true)], 1, { changed: false, result: "Nothing to do." }, { state: "done", result: "Nothing to do.", changed: false }],
  ["nothing changed, a person still to ask: they are asked", [PLAN, { kind: "look", doer: "person", changes: false, reviews: false }], 0, { changed: false, step: "work" }, { state: "pending", reason: "waiting for you to approve the look link" }],
];

describe("where a passing link leaves the chain", () => {
  test.each([...ENDS])("%s", (_name, chain, position, more, expected) => {
    const link = chain[position]?.kind ?? "";
    const next = linkPassed(standing(position, [open(position + 1, link, 1)], { chain, ...more }), 10);
    for (const [key, value] of Object.entries(expected)) {
      expect([key, next[key as keyof Task]]).toEqual([key, value]);
    }
  });

  test("a failure with no changing link before it waits, and the reply goes to the read-only link", () => {
    const chain = [PLAN, CHECK, agent("code", true)];
    const at = standing(1, [passed(1, "plan", 1), open(2, "check", 3)], { chain });
    const waits = chainFailed(at, { reason: "the reason" }, 10, 2);
    expect(waits).toMatchObject({ state: "pending", reason: "the reason", accepted: false, chainRun: { position: 1 } });
    const told = { ...waits, ...replyChanges(waits, true) };
    expect(replyReturn(waits, told, 11)).toMatchObject({ state: "queued", chainRun: { position: 0, rounds: 0 } });
  });

  test("a reply to a waiting chain goes to the nearest agent link before, a read-only one included", () => {
    const chain = [agent("code", true), READ, CHECK];
    const waiting = standing(3, [passed(1, "code", 1), passed(2, "read", 3), passed(3, "check", 5)], {
      chain, state: "pending", step: undefined,
    });
    const told = { ...waiting, ...replyChanges(waiting, true) };
    expect(replyReturn(waiting, told, 10)).toMatchObject({ chainRun: { position: 1, rounds: 0 } });
  });

  test("a merge that failed returns to the changing link and takes the acceptance back", () => {
    const merging = standing(2, [passed(1, "code", 1), passed(2, "check", 3)], {
      chain: [agent("code", true), CHECK], step: "merge", accepted: true, acceptedBy: "person",
    });
    const back = chainFailed(merging, { text: "conflict", reason: "conflict" }, 10, 3);
    expect(back).toMatchObject({ state: "queued", accepted: false, chainRun: { position: 0, rounds: 1 } });
    expect(back.acceptedBy).toBeUndefined();
  });
});

describe("where the chain's own link begins", () => {
  test.each([
    ["not yet recorded", undefined, false, "new"],
    ["entered again with commits of its own: keeps its first", "first", false, "first"],
    ["entered again on a branch with none: where the branch is now", "first", true, "new"],
  ] as const)("%s", (_name, began, fresh, kept) => {
    const link: TaskLink = { ...open(1, "image", 1), ...(began === undefined ? {} : { startCommit: began }) };
    expect(startOwnLink(standing(0, [link], { step: "work" }), "new", fresh).links?.[0]?.startCommit).toBe(kept);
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
