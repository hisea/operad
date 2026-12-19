/** What an exec link of a chain does to its task's record, and what the record must agree with. */

import { describe, expect, test } from "bun:test";
import { linkProblem, type ChainLink, type Task, type TaskLink } from "../../src/index.ts";
import { atCheckAgain } from "../../src/tasks/chain-run.ts";
import { execLinkEnded, execRuns, execStartCommit, workTreeLink } from "../../src/tasks/exec-link.ts";

const code: ChainLink = { kind: "code", doer: "agent", changes: true, reviews: false, queue: "q", brief: "code.md" };
const pack: ChainLink = { kind: "package", doer: "exec", changes: false, reviews: false, commands: ["pack"], queue: "build", inWorkTree: true };
const check: ChainLink = { kind: "check", doer: "exec", changes: false, reviews: false, commands: ["true"], queue: "checks" };

const link = (number: number, kind: string, state: TaskLink["state"], more: Partial<TaskLink> = {}): TaskLink => ({
  id: `t-${number}`,
  number,
  kind,
  state,
  startedAt: number,
  ...(state === "open" ? {} : { endedAt: number }),
  ...more,
});

function standing(position: number, links: readonly TaskLink[], more: Partial<Task> = {}): Task {
  return {
    id: "t",
    owner: { type: "project", id: "p" },
    opener: { type: "session", id: "lead" },
    messages: [{ text: "do it", time: 1 }],
    rules: { after: [], queue: "q", checks: ["true"], doneBy: "accept", openerAuthorised: false },
    state: "working",
    step: "check",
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
    chain: [code, pack, check],
    links,
    chainRun: { position, rounds: 0, news: 1 },
    ...more,
  };
}

const AT_PACKAGE = standing(1, [link(1, "code", "passed", { commit: "c1" }), link(2, "package", "open")]);
const AT_CHECK = standing(2, [link(1, "code", "passed"), link(2, "package", "passed"), link(3, "check", "open")]);

describe("an exec link", () => {
  test("that passed begins the next link in the same record, and proves nothing about the checks", () => {
    const next = execLinkEnded(AT_PACKAGE, { passed: true, commit: "c1" }, 5, 3);
    expect(linkProblem(next)).toBeUndefined();
    expect(next).toMatchObject({ state: "working", step: "check", checked: -1, chainRun: { position: 2 } });
    expect(next.links?.map((item) => `${item.number} ${item.kind} ${item.state}`)).toEqual([
      "1 code passed", "2 package passed", "3 check open",
    ]);
  });

  test("starts on the commit the link before it ended on", () => {
    expect(execStartCommit(AT_PACKAGE)).toBe("c1");
  });

  test("is told from the project's check, which checks run again from", () => {
    expect(workTreeLink(AT_PACKAGE)?.record.number).toBe(2);
    expect(workTreeLink(AT_CHECK)).toBeUndefined();
    expect(atCheckAgain(AT_PACKAGE)).toBeUndefined();
    const after = standing(2, [link(1, "code", "passed"), link(2, "check", "passed"), link(3, "package", "open")], { chain: [code, check, pack] });
    expect(atCheckAgain(after)?.chainRun?.position).toBe(1);
  });

  test("is where the person may end a chain, and a task on the fixed steps is not", () => {
    expect(execRuns(AT_PACKAGE)).toBe(true);
    expect(execRuns(AT_CHECK)).toBe(true);
    expect(execRuns({ ...AT_CHECK, chainRun: undefined })).toBe(false);
    expect(execRuns({ ...AT_PACKAGE, step: "merge" })).toBe(false);
    expect(execRuns({ ...AT_PACKAGE, state: "queued", step: undefined })).toBe(false);
  });

  test("has no task of its own, is not entered again and passes no checks", () => {
    const open = (more: Partial<TaskLink>): Task =>
      standing(1, [link(1, "code", "passed"), link(2, "package", "open", more)]);
    expect(linkProblem(open({}))).toBeUndefined();
    const named = standing(2, [link(1, "code", "passed"), link(2, "package", "passed", { taskId: "t-2" }), link(3, "check", "open")]);
    expect(linkProblem(named)).toContain("names a task, but the server runs it");
    expect(linkProblem(open({ reenteredAt: [3] }))).toContain("was entered again");
    expect(linkProblem({ ...open({}), checked: 1 })).toContain("with no passed check link");
  });
});
