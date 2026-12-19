/** What a person link of a chain does to its task's record, and what the record must agree with. */

import { describe, expect, test } from "bun:test";
import { linkProblem, type ChainLink, type Task, type TaskLink } from "../../src/index.ts";
import { atCheckAgain, linkPassed } from "../../src/tasks/chain-run.ts";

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
    reason: "waiting for acceptance",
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
const states = (task: Task) => task.links?.map((item) => `${item.number} ${item.kind} ${item.state}`);

describe("a person link", () => {
  test("is reached pending, with its record open and no agent", () => {
    const working = standing(CHAIN, 0, [link(1, "code", "open")], { state: "working", step: "work", reason: undefined, agent: "fake" });
    const asked = linkPassed(working, 5, "c1");
    expect(linkProblem(asked)).toBeUndefined();
    expect(asked).toMatchObject({ state: "pending", reason: "waiting for acceptance", chainRun: { position: 1 } });
    expect(asked.agent).toBeUndefined();
    expect(states(asked)).toEqual(["1 code passed", "2 look open"]);
  });

  test("is reached again when the checks are run again before it", () => {
    const asked = standing([code, check, look], 2, [link(1, "code", "passed"), link(2, "check", "passed"), link(3, "look", "open")]);
    expect(states(atCheckAgain(asked) ?? asked)?.at(-1)).toBe("3 look stoppedByPerson");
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
  ];
  for (const [name, task, problem] of cases) {
    test(`refuses ${name}`, () => expect(linkProblem(task)).toContain(problem));
  }

  test("takes a person link that waits", () => expect(linkProblem(AT_LOOK)).toBeUndefined());
});
