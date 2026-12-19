import { describe, expect, test } from "bun:test";
import { KINDS_BEYOND_DEFAULT, openingChain } from "../../src/tasks/chain.ts";
import type { ProjectKind, ProjectSettings } from "../../src/tasks/project-settings.ts";

const plan: ProjectKind = { doer: "agent", queue: "plan", brief: "plan.md", changes: false, reviews: false, then: "code" };
const code: ProjectKind = { doer: "agent", queue: "q", brief: "work.md", changes: true, reviews: false, then: "check" };
const check: ProjectKind = { doer: "exec", queue: "checks", run: ["check"], then: "review" };
const review: ProjectKind = { doer: "agent", queue: "review", brief: "review.md", changes: false, reviews: true };
const base: ProjectSettings = {
  defaultQueue: "q", queues: {}, checks: ["check"], checksQueue: "checks",
  review: { queue: "review", rounds: 1, acceptWhenClean: false },
  defaultKind: "plan", kinds: { plan, code, check, review },
};

describe("opening chains", () => {
  test("accepts the generated default and one or more read-only agents before work", () => {
    expect(openingChain({ ...base, kinds: undefined }, undefined, "q").map((link) => link.kind)).toEqual(["code", "check", "review"]);
    expect(openingChain(base, undefined, "q").map((link) => link.kind)).toEqual(["plan", "code", "check", "review"]);
    const second: ProjectKind = { ...plan, then: "plan" };
    expect(openingChain({ ...base, defaultKind: "second", kinds: { ...base.kinds, second } }, undefined, "q").map((link) => link.kind)).toEqual(["second", "plan", "code", "check", "review"]);
  });

  test("refuses unsupported links, commits, order and tails", () => {
    const variants: readonly Readonly<Record<string, ProjectKind>>[] = [
      { plan: { doer: "person", person: true, then: "code" }, code, check, review },
      { plan: { doer: "exec", queue: "checks", run: ["other"], then: "code" }, code, check, review },
      { plan: { ...plan, commit: "server" }, code, check, review },
      { plan, code: { ...code, commit: "server" }, check, review },
      { plan: { ...plan, changes: true }, code, check, review },
      { plan: { ...plan, reviews: true }, code, check, review },
      { plan, code: { ...code, then: "later" }, later: { ...plan, then: "check" }, check, review },
      { plan, code: { ...code, then: undefined }, check, review },
      { plan, code, check: { ...check, run: ["other"] }, review },
      { plan, code, check: { ...check, then: undefined }, review },
    ];
    for (const kinds of variants) expect(() => openingChain({ ...base, kinds }, undefined, "q")).toThrow(KINDS_BEYOND_DEFAULT);
  });
});
