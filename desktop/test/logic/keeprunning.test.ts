import { describe, expect, test } from "bun:test";
import { FIRST_PAGE_LIMIT_MS, KeepRunningDialog, type KeepRunningState } from "../../src/logic/keeprunning";
import { setupKnown, type SetupFacts } from "../../src/logic/setup";

/** A dialog, the states it went through, and the limits it set, each ended by calling it. */
function dialog() {
  const states: KeepRunningState[] = [];
  const limits: (() => Promise<void>)[] = [];
  const question = new KeepRunningDialog(
    (state) => states.push(state),
    (ms) => {
      expect(ms).toBe(FIRST_PAGE_LIMIT_MS);
      return new Promise((done) =>
        limits.push(async () => {
          done();
          await Promise.resolve();
        }),
      );
    },
  );
  return { question, states, limits };
}

describe("KeepRunningDialog", () => {
  test("a yes keeps it open and busy, and a second press does nothing", async () => {
    const d = dialog();
    const answer = d.question.ask();
    d.question.answer(true);
    d.question.answer(true);
    d.question.answer(false);
    expect(await answer).toBe(true);
    expect(d.states).toEqual(["asking", "busy"]);
  });

  test("a no closes it", async () => {
    const d = dialog();
    const answer = d.question.ask();
    d.question.answer(false);
    expect(await answer).toBe(false);
    expect(d.states).toEqual(["asking", "closed"]);
  });

  test("asked again while it is open, it is the same question", () => {
    const d = dialog();
    expect(d.question.ask()).toBe(d.question.ask());
    expect(d.states).toEqual(["asking"]);
  });

  test("a start that did not reach the server closes it at once", () => {
    const d = dialog();
    void d.question.ask();
    d.question.answer(true);
    d.question.connected(false);
    expect(d.states).toEqual(["asking", "busy", "closed"]);
    expect(d.limits).toHaveLength(0);
  });

  test("connected, it stays until the page is known", () => {
    const d = dialog();
    void d.question.ask();
    d.question.answer(true);
    d.question.connected(true);
    expect(d.states.at(-1)).toBe("busy");
    d.question.pageKnown();
    expect(d.states).toEqual(["asking", "busy", "closed"]);
  });

  test("a page that is never known closes it at the limit", async () => {
    const d = dialog();
    void d.question.ask();
    d.question.answer(true);
    d.question.connected(true);
    await d.limits[0]?.();
    expect(d.states).toEqual(["asking", "busy", "closed"]);
  });

  test("the limit of one question never closes the next", async () => {
    const d = dialog();
    void d.question.ask();
    d.question.answer(true);
    d.question.connected(true);
    d.question.pageKnown();
    void d.question.ask();
    d.question.answer(true);
    await d.limits[0]?.();
    expect(d.states.at(-1)).toBe("busy");
  });

  test("a connection or a page changes nothing while it asks or is closed", () => {
    const d = dialog();
    d.question.connected(false);
    d.question.pageKnown();
    void d.question.ask();
    d.question.connected(false);
    d.question.pageKnown();
    expect(d.states).toEqual(["asking"]);
  });
});

describe("setupKnown", () => {
  const rows: SetupFacts["rows"] = [];
  const cases: readonly (readonly [string, SetupFacts, boolean])[] = [
    ["nothing read", { done: undefined, bots: undefined, projects: undefined, rows: undefined }, false],
    ["the page ended before", { done: true, bots: undefined, projects: undefined, rows: undefined }, true],
    ["the bots not read", { done: false, bots: undefined, projects: 0, rows }, false],
    ["the projects not read", { done: false, bots: 0, projects: undefined, rows }, false],
    ["a first run, the agents not read", { done: false, bots: 0, projects: 0, rows: undefined }, false],
    ["a first run, the agents read", { done: false, bots: 0, projects: 0, rows }, true],
    ["a home with a bot", { done: false, bots: 1, projects: 0, rows: undefined }, true],
  ];
  for (const [name, facts, known] of cases) {
    test(name, () => expect(setupKnown(facts)).toBe(known));
  }
});
