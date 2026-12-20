/** What an agent can never propose loosening: one entry, one fixture that loosens it and one that tightens it. */

import { describe, expect, test } from "bun:test";
import {
  looseningRefusal,
  NEVER_LOOSENED,
  validateProjectSettings,
  type ResolvedProjectSettings,
} from "../../src/index.ts";

type Raw = Record<string, unknown>;

const QUEUES = {
  pi: { agents: ["fake"], places: 1 },
  review: { agents: ["fake"], places: 1 },
  checks: { places: 1 },
};

const BASE: Raw = { remote: null, defaultQueue: "pi", queues: QUEUES };

const KINDS = {
  plan: { queue: "pi", brief: "plan.md", changes: false, then: "approve" },
  approve: { person: true, then: "code" },
  code: { queue: "pi", brief: "work.md", then: "check" },
  check: { run: ["true"], queue: "checks", then: "review" },
  review: { queue: "review", brief: "review.md", reviews: true },
};

const CHAINED: Raw = { ...BASE, kinds: KINDS, defaultKind: "plan" };

function settings(raw: Raw): ResolvedProjectSettings {
  return validateProjectSettings({ ...BASE, ...raw });
}

interface Case {
  /** The settings now. */
  readonly before: Raw;
  /** A change that loosens what the entry guards. */
  readonly loosens: Raw;
  /** A change that tightens it or leaves it alone. */
  readonly tightens: Raw;
}

const CASES: Record<string, Case> = {
  acceptByPerson: {
    before: { acceptByPerson: ["docs/**", "src/a.ts"] },
    loosens: { acceptByPerson: ["docs/**"] },
    tightens: { acceptByPerson: ["docs/**", "src/a.ts", "ios/**"] },
  },
  openerMayAccept: {
    before: {},
    loosens: { openerMayAccept: true },
    tightens: { name: "renamed" },
  },
  "access-limits": {
    before: { access: { denyPaths: ["secrets/**"], askCommands: ["rm *"] } },
    loosens: { access: { denyPaths: [], askCommands: ["rm *"] } },
    tightens: { access: { denyPaths: ["secrets/**", "keys/**"], askCommands: ["rm *"] } },
  },
  "access-grants": {
    before: { access: { readPaths: ["/a"], allowMcp: ["x"] } },
    loosens: { access: { readPaths: ["/a", "/b"], allowMcp: ["x"] } },
    tightens: { access: { readPaths: [], allowMcp: ["x"] } },
  },
  checks: {
    before: { checks: ["bun test"] },
    loosens: { checks: ["bun test --bail"] },
    tightens: { checks: ["bun test", "bun run lint"] },
  },
  mergedCheck: {
    before: { mergedCheck: { commands: ["bun test"], batch: 1 } },
    loosens: { mergedCheck: { commands: [], batch: 1 } },
    tightens: { mergedCheck: { commands: ["bun test", "bun run lint"], batch: 1 } },
  },
  "check-rerun": {
    before: { check: { rerun: 1 } },
    loosens: { check: { rerun: 3 } },
    tightens: { check: { rerun: 0 } },
  },
  doneBy: {
    before: { doneBy: "accept" },
    loosens: { doneBy: "checks" },
    tightens: { doneBy: "accept", name: "x" },
  },
  "review-removed": {
    before: { review: { queue: "review", rounds: 2 } },
    loosens: {},
    tightens: { review: { queue: "review", rounds: 1 } },
  },
  "review-rounds": {
    before: { review: { queue: "review", rounds: 2 } },
    loosens: { review: { queue: "review", rounds: 5 } },
    tightens: { review: { queue: "review", rounds: 1 } },
  },
  "review-added": {
    before: { doneBy: "accept" },
    loosens: { doneBy: "accept", review: { queue: "review", rounds: 2 } },
    tightens: { doneBy: "accept", name: "x" },
  },
  "chain-person-and-review-links": {
    before: CHAINED,
    // plan no longer goes through approve, and review is dropped from the end of check.
    loosens: {
      ...CHAINED,
      kinds: { ...KINDS, plan: { ...KINDS.plan, then: "code" } },
    },
    tightens: {
      ...CHAINED,
      kinds: {
        ...KINDS,
        approve2: { person: true, then: "review" },
        check: { ...KINDS.check, then: "approve2" },
      },
    },
  },
  checkQueue: {
    before: { checks: [{ run: "bun test", queue: "checks" }, "echo b"] },
    loosens: { checks: [{ run: "bun test" }, "echo b"] },
    tightens: { checks: [{ run: "bun test", queue: "checks" }, "echo b", "echo c"] },
  },
  workerNode: {
    before: {},
    loosens: { queues: { ...QUEUES, checks: { places: 1, workerNode: "box" } } },
    tightens: { queues: { ...QUEUES, pi: { agents: ["fake"], places: 2 } } },
  },
};

describe("the list of what cannot be loosened", () => {
  test("every entry has a fixture and every fixture an entry", () => {
    expect(Object.keys(CASES).sort()).toEqual(NEVER_LOOSENED.map((entry) => entry.id).sort());
  });

  test("every entry says what it guards in words", () => {
    for (const entry of NEVER_LOOSENED) {
      expect(entry.setting.length).toBeGreaterThan(0);
      expect(entry.rule.length).toBeGreaterThan(0);
    }
  });

  for (const entry of NEVER_LOOSENED) {
    const found = CASES[entry.id];
    if (found === undefined) continue;
    test(`${entry.id}: a loosening is refused with one line, a tightening is not`, () => {
      const before = settings(found.before);
      const refused = looseningRefusal(before, settings(found.loosens));
      expect(refused).toBe(`${entry.setting}: only the person changes that, by editing .operad/project.json`);
      expect(refused?.includes("\n")).toBe(false);
      expect(entry.loosens(before, settings(found.loosens))).toBe(true);
      expect(entry.loosens(before, settings(found.tightens))).toBe(false);
      expect(looseningRefusal(before, settings(found.tightens))).toBeUndefined();
    });
  }

  test("a project with no kinds that is given kinds without its review loosens", () => {
    const before = settings({ review: { queue: "review", rounds: 2 } });
    const after = settings({
      review: { queue: "review", rounds: 2 },
      kinds: { code: { queue: "pi", brief: "work.md", then: "check" }, check: { run: ["true"], queue: "checks" } },
      defaultKind: "code",
    });
    expect(looseningRefusal(before, after)).toBe(
      "kinds: only the person changes that, by editing .operad/project.json",
    );
  });

  test("changing the default kind to a chain with no person link loosens", () => {
    const before = settings(CHAINED);
    const after = settings({ ...CHAINED, defaultKind: "code" });
    expect(looseningRefusal(before, after)).toBeDefined();
  });

  test("the queue of a check is compared in each list on its own, repeated commands kept", () => {
    const refused = "checks: only the person changes that, by editing .operad/project.json";
    const merged = (commands: unknown[]) => ({ mergedCheck: { commands, batch: 1 } });
    // The same command in both lists: dropping the queue in one list is seen.
    const both = settings({
      checks: [{ run: "bun test", queue: "checks" }],
      ...merged(["bun test"]),
    });
    expect(
      looseningRefusal(both, settings({ checks: ["bun test"], ...merged(["bun test"]) })),
    ).toBe(refused);
    // A queue moved onto the other list's entry of the same command is seen.
    expect(
      looseningRefusal(
        both,
        settings({ checks: [{ run: "bun test", queue: "checks" }], ...merged([{ run: "bun test", queue: "checks" }]) }),
      ),
    ).toBe(refused);
    // The same command twice in one list: the second entry's queue is guarded too.
    const twice = settings({ checks: ["bun test", { run: "bun test", queue: "checks" }] });
    expect(looseningRefusal(twice, settings({ checks: ["bun test", "bun test"] }))).toBe(refused);
    expect(
      looseningRefusal(twice, settings({ checks: [{ run: "bun test", queue: "checks" }, "bun test"] })),
    ).toBe(refused);
    expect(looseningRefusal(twice, settings({ checks: ["bun test", { run: "bun test", queue: "checks" }] }))).toBeUndefined();
  });

  test("nothing changed is never a loosening", () => {
    for (const found of Object.values(CASES)) {
      const same = settings(found.before);
      expect(looseningRefusal(same, settings(found.before))).toBeUndefined();
    }
  });

  test("a check command's failed-test limit may be lowered or kept, and not raised", () => {
    const failed = (max: number) => ({
      match: "FAIL (.+)",
      rerun: "bun test {name}",
      max,
    });
    for (const [field, wrap] of [
      ["checks", (max: number) => ({ checks: [{ run: "bun test", failed: failed(max) }] })],
      [
        "mergedCheck",
        (max: number) => ({
          mergedCheck: { commands: [{ run: "bun test", failed: failed(max) }], batch: 1 },
        }),
      ],
    ] as const) {
      const before = settings(wrap(5));
      expect(looseningRefusal(before, settings(wrap(3)))).toBeUndefined();
      expect(looseningRefusal(before, settings(wrap(5)))).toBeUndefined();
      expect(looseningRefusal(before, settings(wrap(6)))).toBe(
        `${field}: only the person changes that, by editing .operad/project.json`,
      );
    }
  });

  test("an existing check whose command is not changed is tightened by a lower limit", () => {
    const before = settings({ checks: [{ run: "bun test", failed: { match: "FAIL (.+)", rerun: "bun test {name}", max: 5 } }] });
    const after = settings({ checks: [{ run: "bun test", failed: { match: "FAIL (.+)", rerun: "bun test {name}", max: 2 } }] });
    expect(before.checks).toEqual([{ run: "bun test", failed: { match: "FAIL (.+)", rerun: "bun test {name}", max: 5 } }]);
    expect(looseningRefusal(before, after)).toBeUndefined();
  });

  test("a check field whose tighter direction is unclear is refused naming the field", () => {
    const failed = {
      match: "FAIL (.+)",
      rerun: "bun test {name}",
      max: 5,
      stress: "bun test {name} --repeat",
      rule: "docs/flaky.md",
    };
    const base = (value: Record<string, unknown>) => settings({ checks: [{ run: "bun test", failed: value }] });
    const before = base(failed);
    for (const [key, value] of [
      ["match", "FAILED (.+)"],
      ["rerun", "bun test --filter {name}"],
      ["stress", "bun test {name} --times 5"],
      ["rule", "docs/other.md"],
    ] as const) {
      const after = base({ ...failed, [key]: value });
      expect(looseningRefusal(before, after)).toBe(
        `checks.failed.${key}: only the person changes that, by editing .operad/project.json`,
      );
    }
    expect(looseningRefusal(before, settings({ checks: [{ run: "bun test" }] }))).toBe(
      "checks.failed: only the person changes that, by editing .operad/project.json",
    );
  });
});
