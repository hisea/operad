/** What a check keeps of what it ran, and when a merge may take it for the settings' checks. */

import { describe, expect, test } from "bun:test";
import { resolveProjectSettings, validateProjectSettings, type Task } from "../../src/index.ts";
import { checkPlanOf, checksAddedSince, ranWhatIsAsked, readCheckPlan } from "../../src/projects/check-plan.ts";

const settings = (more: Readonly<Record<string, unknown>> = {}) =>
  resolveProjectSettings(
    validateProjectSettings({
      remote: null,
      defaultQueue: "q",
      queues: { q: { agents: ["fake"], places: 1 } },
      prepare: ["install"],
      checks: ["lint", { run: "unit", failed: { match: "^fail (.+)$", rerun: "unit {name}" } }],
      ...more,
    }),
  );

const task = (checks: readonly string[] = ["lint", "unit"]): Task => ({
  id: "t",
  owner: { type: "project", id: "p" },
  opener: { type: "session", id: "lead" },
  messages: [{ text: "do it", time: 1 }],
  rules: { after: [], queue: "q", checks, doneBy: "checks", openerAuthorised: false },
  state: "working",
  fails: 0,
  head: 1,
  checked: 1,
  merged: -1,
  accepted: false,
  waived: [],
  prepareRun: 0,
  createdAt: 1,
  updatedAt: 1,
});

/** A plan as the store gives it back. */
const stored = (value: unknown) => readCheckPlan(JSON.parse(JSON.stringify(value)));

describe("what a check ran", () => {
  const plan = stored(checkPlanOf(task(), settings(), undefined));

  test("is what the same settings ask for", () => {
    expect(ranWhatIsAsked(plan, task(), settings())).toBe(true);
  });

  test("is not enough once a command or a limit changed", () => {
    const changes: readonly Readonly<Record<string, unknown>>[] = [
      { prepare: ["install --frozen"] },
      { prepare: [] },
      { checks: ["lint", "unit"] },
      { checks: ["lint --strict", "unit"] },
      { checks: ["lint", "unit", "types"] },
      { commandTimeoutSecs: 5 },
      { stallSecs: 5 },
      { check: { rerun: 1 } },
    ];
    for (const change of changes) {
      expect([change, ranWhatIsAsked(plan, task(), settings(change))]).toEqual([change, false]);
    }
  });

  test("is unknown of an older record", () => {
    expect(readCheckPlan(undefined)).toBeUndefined();
    expect(ranWhatIsAsked(undefined, task(), settings())).toBe(false);
    expect(checksAddedSince(undefined, task(), settings())).toEqual([]);
  });

  test("a check the project added stays to be run, however often the task is checked after", () => {
    const after = settings({ checks: ["lint", "unit", "types"] });
    const again = stored(checkPlanOf(task(), after, plan));
    expect(checksAddedSince(again, task(), after)).toEqual(["types"]);
    expect(ranWhatIsAsked(again, task(), after)).toBe(false);
  });

  test("the same command added in another queue is a check the project added", () => {
    const own = task(["lint"]);
    const kept = stored(checkPlanOf(own, settings(), undefined));
    const after = settings({
      queues: { q: { agents: ["fake"], places: 1 }, n: { places: 1 } },
      checks: ["lint", { run: "unit", failed: { match: "^fail (.+)$", rerun: "unit {name}" } }, { run: "lint", queue: "n" }],
    });
    expect(checksAddedSince(kept, own, after)).toEqual([{ run: "lint", queue: "n" }]);
    expect(ranWhatIsAsked(kept, own, after)).toBe(false);
  });

  test("a task opened with checks of its own is not given the project's", () => {
    const own = task(["lint"]);
    const kept = stored(checkPlanOf(own, settings(), undefined));
    expect(checksAddedSince(kept, own, settings())).toEqual([]);
    expect(ranWhatIsAsked(kept, own, settings())).toBe(true);
  });
});
