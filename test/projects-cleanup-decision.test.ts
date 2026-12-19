import { expect, test } from "bun:test";
import { decideCleanup, type CleanupDecision, type CleanupFacts } from "../src/projects/cleanup.ts";

const base: CleanupFacts = { ending: "merged", ownsTree: true, reviewOpen: false, inUse: false };

test.each([
  [{ ...base, ending: "merged" }, "remove-branch"],
  [{ ...base, ending: "done" }, "remove"],
  [{ ...base, ending: "closed" }, "remove"],
  [{ ...base, reviewOpen: true }, "wait"],
  [{ ...base, inUse: true }, "wait"],
  [{ ...base, ownsTree: false, reviewOpen: true, inUse: true }, "nothing"],
] satisfies readonly (readonly [CleanupFacts, CleanupDecision])[])("cleanup decision %#", (facts, result) => {
  expect(decideCleanup(facts)).toBe(result);
});
