import { describe, expect, test } from "bun:test";
import { KINDS_BEYOND_DEFAULT, openingChain } from "../../src/tasks/chain.ts";
import type { ProjectKind, ProjectSettings } from "../../src/tasks/project-settings.ts";

const plan: ProjectKind = { doer: "agent", queue: "plan", brief: "plan.md", changes: false, reviews: false, then: "code" };
const code: ProjectKind = { doer: "agent", queue: "q", brief: "work.md", changes: true, reviews: false, then: "check" };
const check: ProjectKind = { doer: "exec", queue: "checks", run: ["check"], then: "review" };
const review: ProjectKind = { doer: "agent", queue: "review", brief: "review.md", changes: false, reviews: true };
const base: ProjectSettings = {
  defaultQueue: "q", queues: {}, checks: ["check"], checksQueue: "checks",
  review: { queue: "review", rounds: 1 },
  defaultKind: "plan", kinds: { plan, code, check, review },
};

describe("opening chains", () => {
  test("accepts the generated default and one or more read-only agents before work", () => {
    expect(openingChain({ ...base, kinds: undefined }, undefined, "q").map((link) => link.kind)).toEqual(["code", "check", "review"]);
    expect(openingChain(base, undefined, "q").map((link) => link.kind)).toEqual(["plan", "code", "check", "review"]);
    const second: ProjectKind = { ...plan, then: "plan" };
    expect(openingChain({ ...base, defaultKind: "second", kinds: { ...base.kinds, second } }, undefined, "q").map((link) => link.kind)).toEqual(["second", "plan", "code", "check", "review"]);
  });

  test("accepts agent links in any order, and a chain without the check or the review", () => {
    const kindsOf = (kinds: Readonly<Record<string, ProjectKind>>, then?: readonly string[]) =>
      openingChain({ ...base, kinds }, undefined, "q", then).map((link) => link.kind);
    const later: ProjectKind = { ...plan, then: "check" };
    expect(kindsOf({ plan: { ...plan, changes: true }, code, check, review })).toEqual(["plan", "code", "check", "review"]);
    expect(kindsOf({ plan, code: { ...code, then: "later" }, later, check, review })).toEqual(["plan", "code", "later", "check", "review"]);
    expect(kindsOf({ plan, code: { ...code, then: undefined }, check, review })).toEqual(["plan", "code"]);
    expect(kindsOf({ plan, code, check: { ...check, then: undefined }, review })).toEqual(["plan", "code", "check"]);
    expect(kindsOf({ plan: { ...plan, then: undefined }, code, check, review })).toEqual(["plan"]);
    expect(kindsOf({ plan, code, check, review }, ["code"])).toEqual(["plan", "code"]);
    expect(openingChain({ ...base, kinds: undefined }, undefined, "q", ["check"]).map((link) => link.kind)).toEqual(["code", "check"]);
  });

  test("refuses a link that changes files after the review, which would not have read it", () => {
    const image: ProjectKind = { ...code, then: undefined };
    const kinds = { plan, code: { ...code, then: "review" }, check, review: { ...review, then: "image" }, image };
    const late = [undefined, ["code", "review", "image"], ["code", "check", "review", "image"]];
    for (const then of late) {
      expect(() => openingChain({ ...base, kinds }, undefined, "q", then)).toThrow(KINDS_BEYOND_DEFAULT);
    }
    const kindsOf = (then: readonly string[], kind?: string) =>
      openingChain({ ...base, kinds }, kind, "q", then).map((link) => link.kind);
    expect(kindsOf(["code", "image", "review"])).toEqual(["plan", "code", "image", "review"]);
    expect(kindsOf(["review", "plan"], "code")).toEqual(["code", "review", "plan"]);
  });

  test("accepts a person link anywhere, but not a chain of person links alone", () => {
    const look: ProjectKind = { doer: "person", person: true };
    const kinds = { plan, code: { ...code, then: undefined }, check: { ...check, then: undefined }, review, look, first: look, last: look };
    const kindsOf = (kind: string, then: readonly string[]) =>
      openingChain({ ...base, kinds }, kind, "q", then).map((link) => link.kind);
    expect(kindsOf("plan", ["look", "code", "check"])).toEqual(["plan", "look", "code", "check"]);
    expect(kindsOf("first", ["code", "look", "check", "last"])).toEqual(["first", "code", "look", "check", "last"]);
    expect(() => kindsOf("look", ["last"])).toThrow(KINDS_BEYOND_DEFAULT);
    expect(() => kindsOf("look", ["check"])).toThrow(KINDS_BEYOND_DEFAULT);
  });

  test("accepts a link that changes files and whose work the server commits", () => {
    const kinds = { plan, code: { ...code, commit: "server" as const }, check, review };
    const opened = openingChain({ ...base, kinds }, undefined, "q");
    expect(opened.map((link) => link.commit)).toEqual([undefined, "server", undefined, undefined]);
  });

  test("refuses links that cannot run yet and other checks or reviews", () => {
    const variants: readonly Readonly<Record<string, ProjectKind>>[] = [
      { plan: { doer: "exec", queue: "checks", run: ["other"], then: "code" }, code, check, review },
      { plan: { ...plan, commit: "server" }, code, check, review },
      { plan: { ...plan, reviews: true }, code, check, review },
      { plan, code, check: { ...check, run: ["other"] }, review },
    ];
    for (const kinds of variants) expect(() => openingChain({ ...base, kinds }, undefined, "q")).toThrow(KINDS_BEYOND_DEFAULT);
  });
});
