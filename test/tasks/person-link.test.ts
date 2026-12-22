/** What a person link of a chain does to its task's record, and what the record must agree with. */

import { describe, expect, test } from "bun:test";
import { linkProblem, type ChainLink, type Task, type TaskLink } from "../../src/index.ts";
import { approvalIsStale, approvalWentStale, personApproved, previousApproval, resultToApprove } from "../../src/tasks/approval.ts";
import { atCheckAgain, linkPassed, replyReturn, withoutCheck } from "../../src/tasks/chain-run.ts";
import { approvesNextLink, onlyPersonEnds, openPersonLink } from "../../src/tasks/person-link.ts";
import { waitingForApproval } from "../../src/tasks/waiting.ts";

const code: ChainLink = { kind: "code", doer: "agent", changes: true, reviews: false, queue: "q", brief: "code.md" };
const check: ChainLink = { kind: "check", doer: "exec", changes: false, reviews: false, commands: ["true"], queue: "checks" };
const look: ChainLink = { kind: "look", doer: "person", changes: false, reviews: false };
const approve: ChainLink = { ...look, kind: "approve" };

const link = (number: number, kind: string, state: TaskLink["state"], commit?: string): TaskLink => ({
  id: `t-${number}`,
  number,
  kind,
  state,
  startedAt: number,
  ...(state === "open" ? {} : { endedAt: number }),
  ...(commit === undefined ? {} : { commit }),
});

function standing(chain: readonly ChainLink[], position: number, links: readonly TaskLink[], more: Partial<Task> = {}): Task {
  return {
    id: "t",
    owner: { type: "project", id: "p" },
    opener: { type: "session", id: "lead" },
    messages: [{ text: "do it", time: 1 }],
    rules: { after: [], queue: "q", checks: ["true"], doneBy: "accept", openerAuthorised: true },
    state: "pending",
    reason: "waiting for you to approve the look link",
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
    chain,
    links,
    chainRun: { position, rounds: 0, news: 1 },
    ...more,
  };
}

const CHAIN = [code, look, check, approve];
const AT_LOOK = standing(CHAIN, 1, [link(1, "code", "passed", "c1"), link(2, "look", "open")]);
const AT_END = standing([code, look], 1, [link(1, "code", "passed", "c1"), link(2, "look", "open")]);
const states = (task: Task) => task.links?.map((item) => `${item.number} ${item.kind} ${item.state}`);

describe("a person link", () => {
  test("is reached pending, with its record open and no agent", () => {
    const working = standing(CHAIN, 0, [link(1, "code", "open")], { state: "working", step: "work", reason: undefined, agent: "fake" });
    const asked = linkPassed(working, 5, "c1");
    expect(linkProblem(asked)).toBeUndefined();
    expect(asked).toMatchObject({ state: "pending", reason: "waiting for you to approve the look link", chainRun: { position: 1 } });
    expect(asked.agent).toBeUndefined();
    expect(states(asked)).toEqual(["1 code passed", "2 look open"]);
  });

  test("whose kind is a built-in id is named by its name, not its id", () => {
    expect(["code", "check", "review", "merge"].map(waitingForApproval)).toEqual([
      "waiting for you to approve the Code link",
      "waiting for you to approve the Checks link",
      "waiting for you to approve the Review link",
      "waiting for you to approve the Merge link",
    ]);
    const checkPerson: ChainLink = { kind: "check", doer: "person", changes: false, reviews: false };
    const working = standing([code, checkPerson], 0, [link(1, "code", "open")], { state: "working", step: "work", reason: undefined, agent: "fake" });
    const asked = linkPassed(working, 5, "c1");
    expect(asked).toMatchObject({ state: "pending", reason: "waiting for you to approve the Checks link", chainRun: { position: 1 } });
  });

  test("that the person approves names the commit and begins the next link in the same record", () => {
    const next = personApproved(AT_LOOK, 5, "c1");
    expect(linkProblem(next)).toBeUndefined();
    expect(next).toMatchObject({ state: "working", step: "check", head: 1, chainRun: { position: 2 } });
    expect(next.links?.[1]).toMatchObject({ state: "passed", commit: "c1", endedAt: 5 });
    expect(states(next)).toEqual(["1 code passed", "2 look passed", "3 check open"]);
  });

  test("approved on a commit no link made is a new revision, which no check has passed", () => {
    expect(personApproved({ ...AT_LOOK, checked: 1 }, 5, "c2")).toMatchObject({ head: 2, checked: 1 });
  });

  test("approves the next link, and the merge only at the end", () => {
    expect(approvesNextLink(AT_LOOK)).toBe(true);
    expect(approvesNextLink(AT_END)).toBe(false);
  });

  test("leaves the end of its chain to the person while it is to come, and when it is the last", () => {
    expect(onlyPersonEnds(AT_LOOK)).toBe(true);
    expect(onlyPersonEnds(standing([code, look, check], 3, []))).toBe(false);
    expect(onlyPersonEnds(standing([code, look], 2, []))).toBe(true);
  });

  test("is reached again when the checks are run again before it", () => {
    const asked = standing([code, check, look], 2, [link(1, "code", "passed"), link(2, "check", "passed"), link(3, "look", "open")]);
    expect(states(atCheckAgain(asked) ?? asked)?.at(-1)).toBe("3 look stoppedByPerson");
  });

  test("with no agent link before it goes on asking after a reply", () => {
    const first = standing([look, code], 0, [link(1, "look", "open")]);
    const after = replyReturn(first, { ...first, messages: [...first.messages, { text: "b too", time: 2 }], reason: undefined }, 5);
    expect(after).toMatchObject({ state: "pending", reason: "waiting for you to approve the look link" });
    expect(after?.chainRun).toEqual({ position: 0, rounds: 0, news: 1 });
    expect(after === undefined ? undefined : openPersonLink(after)?.number).toBe(1);
  });
});

describe("the text the person reads", () => {
  const review: ChainLink = { ...code, kind: "review", changes: false, reviews: true };
  const read: TaskLink = { ...link(2, "review", "passed"), reviewTaskId: "r" };
  const resultOf = (id: string) => (id === "r" ? "No findings." : undefined);

  test("is the agent's, past commands that leave none, and before any work there is none", () => {
    const after = standing([code, check, look], 2, [link(1, "code", "passed"), link(2, "check", "passed"), link(3, "look", "open")], { result: "Written." });
    expect(resultToApprove(after, resultOf)).toBe("Written.");
    expect(resultToApprove(standing([look, code], 0, [link(1, "look", "open")]), resultOf)).toBeUndefined();
  });

  test("is the review's when the review is nearest", () => {
    const after = standing([code, review, look], 2, [link(1, "code", "passed"), read, link(3, "look", "open")], { result: "Written." });
    expect(resultToApprove(after, resultOf)).toBe("No findings.");
  });
});

describe("the approval to merge", () => {
  const approved: Task = {
    ...personApproved(AT_END, 5, "c1"),
    accepted: true,
    acceptedBy: "person",
    state: "working",
    step: "merge",
    reason: undefined,
    mergingRevision: 1,
  };

  test("holds for its own commit, and for no other", () => {
    expect(linkProblem(approved)).toBeUndefined();
    expect(approvalIsStale(approved, "c1")).toBe(false);
    expect(approvalIsStale(approved, "c2")).toBe(true);
    expect(previousApproval(approved)?.commit).toBe("c1");
  });

  test("is no base for the next one once a return went to a link before it, and one after the return is", () => {
    const first: TaskLink = { ...link(1, "code", "passed", "c2"), reenteredAt: [4] };
    const links = [first, link(2, "look", "passed", "c1"), link(3, "check", "returned"), link(4, "look", "open")];
    expect(previousApproval(standing(CHAIN, 1, links))).toBeUndefined();
    const after = [...links.slice(0, 3), link(4, "look", "passed", "c2"), link(5, "check", "passed"), link(6, "approve", "open")];
    const again = [{ ...first, reenteredAt: [3] }, ...after.slice(1)];
    expect(previousApproval(standing(CHAIN, 3, again))?.number).toBe(4);
    // A later person link's approval is cleared too, before that link is reached again.
    const past = [first, link(2, "look", "passed", "c1"), link(3, "approve", "passed", "c1"), link(4, "look", "open")];
    expect(previousApproval(standing([code, look, approve], 1, past))).toBeUndefined();
    // A return to a link after the approval leaves it as it was.
    const polish: ChainLink = { ...code, kind: "polish" };
    const later = [link(1, "code", "passed", "c1"), link(2, "look", "passed", "c1"), { ...link(3, "polish", "passed", "c2"), reenteredAt: [9] }, link(4, "approve", "open")];
    expect(previousApproval(standing([code, look, polish, approve], 3, later))?.number).toBe(2);
  });

  test("for another commit is asked again, with no round and no return", () => {
    const again = approvalWentStale(approved, 7, "c2");
    expect(linkProblem(again)).toBeUndefined();
    expect(again).toMatchObject({ state: "pending", accepted: false, head: 2, chainRun: { position: 1, rounds: 0 } });
    expect(again.acceptedBy).toBeUndefined();
    expect(states(again)).toEqual(["1 code passed", "2 look passed", "3 look open"]);
    expect(previousApproval(again)).toBeUndefined();
  });

  test("is asked again when the checks it had in view changed and the chain has none", () => {
    expect(states(withoutCheck(approved, true, 7))?.at(-1)).toBe("3 look open");
  });
});

describe("the checking function", () => {
  const passed = link(1, "code", "passed");
  const cases: readonly (readonly [string, Task, string])[] = [
    ["a chain that waits at a person link that is not open", { ...AT_LOOK, links: [passed] }, "waits at a person link that is not open"],
    ["a chain that works at a person link", { ...AT_LOOK, state: "working", step: "prepare", links: [passed] }, "works at a person link"],
    ["an agent at a person link", { ...AT_LOOK, agent: "fake" }, "has an agent while it waits for the person"],
    ["a person link that failed", { ...AT_LOOK, links: [passed, link(2, "look", "failed"), link(3, "look", "open")] }, "but it runs nothing"],
    ["a person link with a task", { ...AT_LOOK, links: [passed, { ...link(2, "look", "open"), taskId: "x" }] }, "but a person does it"],
    ["a session's acceptance of a chain that asks the person", standing([code, look], 2, [passed, link(2, "look", "passed")], { accepted: true, acceptedBy: "opener", state: "working", step: "merge", reason: undefined, mergingRevision: 1 }), "not by the person its chain asks"],
  ];
  for (const [name, task, problem] of cases) {
    test(`refuses ${name}`, () => expect(linkProblem(task)).toContain(problem));
  }

  test("takes a person link that waits", () => expect(linkProblem(AT_LOOK)).toBeUndefined());
});
