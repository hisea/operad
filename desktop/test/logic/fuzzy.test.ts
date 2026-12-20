// The fuzzy search copied from the old terminal app's command palette, with its tests, over model names.
import { describe, expect, test } from "bun:test";
import { entryScore, fuzzyScore, matchPositions, type FuzzyEntry } from "../../src/logic/fuzzy";

const entry = (name: string, group = "", title = ""): FuzzyEntry => ({ name, group, title });

const NAMES = ["dev:concurrency", "dev:rework", "dev:merge", "dev:mergeback", "dev:forecast", "ops:reconcile", "ops:cancel"];

/** The first name of the list `query` finds, best first; equal scores keep the order they were listed in. */
function first(query: string, names: readonly string[] = NAMES): string | undefined {
  const scored = names
    .map((name, order) => ({ name, order, score: fuzzyScore(query, name) }))
    .filter((one) => one.score >= 0)
    .sort((a, b) => a.score - b.score || a.order - b.order);
  return scored[0]?.name;
}

describe("fuzzyScore: query to first name", () => {
  const table: readonly [string, string | undefined][] = [
    ["conc dev", "dev:concurrency"],
    ["dev conc", "dev:concurrency"],
    ["CONC", "dev:concurrency"],
    // A word start beats a match in the middle of a word.
    ["rec", "ops:reconcile"],
    ["can", "ops:cancel"],
    ["merge", "dev:merge"],
    ["mb", "dev:mergeback"],
    // After the colon counts as a word start.
    ["rew", "dev:rework"],
    ["zzz", undefined],
  ];
  for (const [query, found] of table) {
    test(`${JSON.stringify(query)} finds ${found ?? "nothing"} first`, () => {
      expect(first(query)).toBe(found);
    });
  }

  test("an empty query matches every name alike, and no match is -1", () => {
    expect(fuzzyScore("", "anything")).toBe(0);
    expect(fuzzyScore("   ", "anything")).toBe(0);
    expect(fuzzyScore("zzz", "deepseek-v4.1-flash")).toBe(-1);
    expect(fuzzyScore("dsf", "deepseek-v4.1-flash")).toBeGreaterThan(0);
  });

  test("a word the name lacks, in any word of the query, is no match", () => {
    expect(fuzzyScore("dev zzz", "dev:merge")).toBe(-1);
    expect(fuzzyScore("merge dev", "dev:merge")).toBeGreaterThan(0);
  });

  test("dsf finds deepseek-v4.1-flash", () => {
    const names = ["deepseek-v4.1-pro", "deepseek-v4.1-flash", "gpt-5"];
    expect(first("dsf", names)).toBe("deepseek-v4.1-flash");
  });

  test("equal scores keep the order the names were listed in", () => {
    expect(first("x", ["a-x", "b-x"])).toBe("a-x");
    expect(first("x", ["b-x", "a-x"])).toBe("b-x");
  });
});

describe("matchPositions", () => {
  test("the matched characters of the name, over all words", () => {
    expect(matchPositions("conc dev", entry("dev:concurrency"))).toEqual([0, 1, 2, 4, 5, 6, 7]);
    expect(matchPositions("rec", entry("ops:reconcile"))).toEqual([4, 5, 6]);
    expect(matchPositions("mb", entry("dev:mergeback"))).toEqual([4, 9]);
    expect(matchPositions("dsf", entry("deepseek-v4.1-flash"))).toEqual([0, 4, 14]);
    expect(matchPositions("", entry("dev:merge"))).toEqual([]);
  });

  test("a word matched only in the group or the title marks nothing in the name", () => {
    expect(matchPositions("anth", entry("sonnet", "anthropic", "anthropic/sonnet"))).toEqual([]);
    expect(matchPositions("c/s", entry("sonnet", "anthropic", "anthropic/sonnet"))).toEqual([]);
  });
});

describe("entryScore: name, group and title", () => {
  const sonnet = entry("sonnet", "anthropic", "anthropic/sonnet");

  test("a word that none of the three has is no match; any of them is a match", () => {
    expect(entryScore("zzz", sonnet)).toBeUndefined();
    expect(entryScore("son", sonnet)).toBeDefined();
    expect(entryScore("anthr", sonnet)).toBeDefined();
    expect(entryScore("c/s", sonnet)).toBeDefined();
  });

  test("the name ranks above the group, which ranks above the title", () => {
    const byName = entryScore("alp", entry("alpha", "beta", "gamma"));
    const byGroup = entryScore("alp", entry("beta", "alpha", "gamma"));
    const byTitle = entryScore("alp", entry("beta", "gamma", "alpha"));
    expect(byName).toBeGreaterThan(byGroup ?? 0);
    expect(byGroup).toBeGreaterThan(byTitle ?? 0);
  });

  test("an empty query scores every entry alike", () => {
    expect(entryScore("", sonnet)).toBe(entryScore("", entry("other")));
  });
});
