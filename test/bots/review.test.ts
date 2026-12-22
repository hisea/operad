/** The rules of a bot's review: when an automatic one is due, which messages it reads, the lines that end on a day, and the changes the person rejected. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  answerProposalWith,
  automaticReviewDue,
  changeFingerprint,
  saveBot,
  lineExpired,
  listMemoryBackups,
  newestForReview,
  openStore,
  proposeMemoryChange,
  readReviewState,
  rejectedRecently,
  recordRejectedChange,
  removeExpiredLines,
  REJECTED_MOST,
  REVIEW_EVERY_MS,
  REVIEW_PERSON_WAITS_MS,
  reviewStarted,
  writeReviewState,
  type Bot,
  type ReviewedMessage,
  type ReviewState,
  type Store,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOON = new Date(2026, 11, 21, 12, 0, 0).getTime();
const NONE: ReviewState = { automatic: [], marks: {} };

async function rig(): Promise<{ readonly home: string; readonly store: Store; readonly bot: Bot }> {
  const root = await tempRoot();
  const home = join(root, "home");
  const store = openStore({ path: join(root, "store.sqlite") });
  const bot = saveBot({ store, home }, { name: "ada", agent: "fake" });
  return { home, store, bot };
}

describe("an automatic review is due", () => {
  test("at 10 new messages with 4 of the person's own; 9, or 3 of the person's, is not enough", () => {
    expect(automaticReviewDue(NONE, { count: 10, person: 4 }, NOON)).toBe(true);
    expect(automaticReviewDue(NONE, { count: 9, person: 4 }, NOON)).toBe(false);
    expect(automaticReviewDue(NONE, { count: 12, person: 3 }, NOON)).toBe(false);
  });

  test("when a message of the person has waited 3 days, however few came", () => {
    expect(automaticReviewDue(NONE, { count: 1, person: 1, oldestPerson: NOON - REVIEW_PERSON_WAITS_MS }, NOON)).toBe(true);
    expect(automaticReviewDue(NONE, { count: 1, person: 1, oldestPerson: NOON - REVIEW_PERSON_WAITS_MS + 1 }, NOON)).toBe(false);
  });

  test("at most every 6 hours after the last review of any kind", () => {
    const enough = { count: 20, person: 10 };
    const reviewed = reviewStarted(NONE, NOON, false);
    expect(automaticReviewDue(reviewed, enough, NOON + REVIEW_EVERY_MS - 1)).toBe(false);
    expect(automaticReviewDue(reviewed, enough, NOON + REVIEW_EVERY_MS)).toBe(true);
  });

  test("at most 4 automatic reviews in a day", () => {
    const enough = { count: 20, person: 10 };
    let state = NONE;
    for (let at = 0; at < 4; at += 1) state = reviewStarted(state, NOON + at * 5 * HOUR, true);
    expect(state.automatic).toHaveLength(4);
    // 6 hours after the fourth, but the first is less than a day old.
    expect(automaticReviewDue(state, enough, NOON + 21 * HOUR)).toBe(false);
    expect(automaticReviewDue(state, enough, NOON + DAY)).toBe(true);
    // A day later the old ones are no longer counted.
    expect(reviewStarted(state, NOON + 2 * DAY, true).automatic).toEqual([NOON + 2 * DAY]);
  });

  test("the state is kept in the store", async () => {
    const r = await rig();
    writeReviewState(r.store, "ada", { lastAt: NOON, automatic: [NOON], marks: { "bot-ada": 7 } });
    expect(readReviewState(r.store, "ada")).toEqual({ lastAt: NOON, automatic: [NOON], marks: { "bot-ada": 7 } });
    expect(readReviewState(r.store, "bob")).toEqual(NONE);
    r.store.close();
  });
});

describe("what a review reads", () => {
  test("the newest 80 messages of all the bot's chats, in time order", () => {
    const messages: ReviewedMessage[] = [];
    for (let at = 0; at < 100; at += 1) messages.push({ chat: at % 2 === 0 ? "bot-ada" : "bot-ada.topic-1", seq: at, time: 1_000 + at, from: "person", text: `m${at}` });
    const read = newestForReview([...messages].reverse());
    expect(read).toHaveLength(80);
    expect(read[0]?.text).toBe("m20");
    expect(read.at(-1)?.text).toBe("m99");
  });
});

describe("a line that ends on a day", () => {
  test("is expired after that day, also before a person's mark; not on the day itself", () => {
    expect(lineExpired("- in Berlin · until 2026-12-20", "2026-12-21")).toBe(true);
    expect(lineExpired("- in Berlin · until 2026-12-21", "2026-12-21")).toBe(false);
    expect(lineExpired("- in Berlin · until 2026-12-20 _(person, 2026-12-01, via chat)_", "2026-12-21")).toBe(true);
    expect(lineExpired("- until 2026-12-20 the shop is shut", "2026-12-21")).toBe(false);
  });

  test("is removed from the main memory and the topics, each file backed up first; the rest stays", async () => {
    const r = await rig();
    const memory = join(r.bot.ownFolder, "memory");
    writeFileSync(join(memory, "index.md"), "# Memory\n\n- likes oolong\n- in Berlin · until 2026-12-20\n- trip · until 2026-12-24\n");
    mkdirSync(join(memory, "topics"), { recursive: true });
    writeFileSync(join(memory, "topics", "trip.md"), "- hotel · until 2026-12-19\n");
    writeFileSync(join(memory, "instructions.md"), "- be brief · until 2026-01-01\n");
    const removed = removeExpiredLines(r.home, r.bot, { clock: () => NOON });
    expect(removed).toEqual([
      { path: "index.md", lines: ["- in Berlin · until 2026-12-20"] },
      { path: "topics/trip.md", lines: ["- hotel · until 2026-12-19"] },
    ]);
    expect(readFileSync(join(memory, "index.md"), "utf8")).toBe("# Memory\n\n- likes oolong\n- trip · until 2026-12-24\n");
    // A topic left with nothing is removed; the bot's own text is never touched.
    expect(existsSync(join(memory, "topics", "trip.md"))).toBe(false);
    expect(readFileSync(join(memory, "instructions.md"), "utf8")).toBe("- be brief · until 2026-01-01\n");
    expect(listMemoryBackups(r.home, "ada", "index.md")).toHaveLength(1);
    expect(listMemoryBackups(r.home, "ada", "topics/trip.md")).toHaveLength(1);
    // Nothing left to remove changes nothing.
    expect(removeExpiredLines(r.home, r.bot, { clock: () => NOON })).toEqual([]);
    expect(listMemoryBackups(r.home, "ada", "index.md")).toHaveLength(1);
    r.store.close();
  });

  test("is removed from a topic in a subfolder, a .markdown topic and a dormant topic, each backed up", async () => {
    const r = await rig();
    const memory = join(r.bot.ownFolder, "memory");
    mkdirSync(join(memory, "topics", "travel"), { recursive: true });
    mkdirSync(join(memory, ".dormant", "old"), { recursive: true });
    writeFileSync(join(memory, "topics", "travel", "berlin.md"), "- flat · until 2026-12-19\n- likes the U-Bahn\n");
    writeFileSync(join(memory, "topics", "work.markdown"), "- deadline · until 2026-12-18\n- uses Bun\n");
    writeFileSync(join(memory, ".dormant", "old", "move.md"), "- movers · until 2026-12-17\n- kept\n");
    const removed = removeExpiredLines(r.home, r.bot, { clock: () => NOON });
    expect(removed).toEqual([
      { path: "topics/travel/berlin.md", lines: ["- flat · until 2026-12-19"] },
      { path: "topics/work.markdown", lines: ["- deadline · until 2026-12-18"] },
      { path: ".dormant/old/move.md", lines: ["- movers · until 2026-12-17"] },
    ]);
    expect(readFileSync(join(memory, "topics", "travel", "berlin.md"), "utf8")).toBe("- likes the U-Bahn\n");
    expect(readFileSync(join(memory, "topics", "work.markdown"), "utf8")).toBe("- uses Bun\n");
    expect(readFileSync(join(memory, ".dormant", "old", "move.md"), "utf8")).toBe("- kept\n");
    for (const path of ["topics/travel/berlin.md", "topics/work.markdown", ".dormant/old/move.md"]) {
      expect(listMemoryBackups(r.home, "ada", path)).toHaveLength(1);
    }
    r.store.close();
  });
});

describe("a change the person rejected", () => {
  test("has the same fingerprint when proposed again over a file that changed elsewhere", () => {
    const first = changeFingerprint([{ path: "index.md", before: "- a\n", after: "- a\n- likes tea\n" }]);
    expect(changeFingerprint([{ path: "index.md", before: "- a\n- b\n", after: "- a\n- b\n-  likes tea\n" }])).toBe(first);
    expect(changeFingerprint([{ path: "index.md", before: "- a\n", after: "- a\n- likes coffee\n" }])).not.toBe(first);
    expect(changeFingerprint([{ path: "topics/x.md", before: "- a\n", after: "- a\n- likes tea\n" }])).not.toBe(first);
  });

  test("is not proposed again for 30 days, then it may be", async () => {
    const r = await rig();
    const proposal = proposeMemoryChange(r.store, "ada", [{ path: "topics/tea.md", content: "- likes tea\n" }], { clock: () => NOON });
    expect(answerProposalWith(r.store, proposal, false, [], () => NOON)).toBe(true);
    expect(rejectedRecently(r.store, "ada", proposal.changes, NOON + DAY)).toBe(NOON);
    expect(() => proposeMemoryChange(r.store, "ada", [{ path: "topics/tea.md", content: "- likes tea\n" }], { clock: () => NOON + 29 * DAY })).toThrow(
      "the person rejected this change on 2026-12-21",
    );
    // Another change is not held back.
    expect(() => proposeMemoryChange(r.store, "ada", [{ path: "topics/tea.md", content: "- likes green tea\n" }], { clock: () => NOON + DAY })).not.toThrow();
    expect(() => proposeMemoryChange(r.store, "ada", [{ path: "topics/tea.md", content: "- likes tea\n" }], { clock: () => NOON + 30 * DAY })).not.toThrow();
    r.store.close();
  });

  test("an accepted change is not held back", async () => {
    const r = await rig();
    const proposal = proposeMemoryChange(r.store, "ada", [{ path: "topics/tea.md", content: "- likes tea\n" }], { clock: () => NOON });
    expect(answerProposalWith(r.store, proposal, true, [], () => NOON)).toBe(true);
    expect(rejectedRecently(r.store, "ada", proposal.changes, NOON)).toBeUndefined();
    r.store.close();
  });

  test("at most the newest 500 are kept", async () => {
    const r = await rig();
    for (let at = 0; at < REJECTED_MOST + 3; at += 1) {
      recordRejectedChange(r.store, "ada", [{ path: "index.md", before: null, after: `- line ${at}\n` }], NOON + at);
    }
    expect(rejectedRecently(r.store, "ada", [{ path: "index.md", before: null, after: "- line 2\n" }], NOON + 600)).toBeUndefined();
    expect(rejectedRecently(r.store, "ada", [{ path: "index.md", before: null, after: "- line 0\n" }], NOON + 600)).toBeUndefined();
    expect(rejectedRecently(r.store, "ada", [{ path: "index.md", before: null, after: "- line 3\n" }], NOON + 600)).toBe(NOON + 3);
    r.store.close();
  });
});
