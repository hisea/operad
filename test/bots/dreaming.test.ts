/** The rules of Dreaming: its night, whether there is anything to do, the broken links, what its proposals may name, and what it is told. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  answerProposalWith,
  brokenMemoryLinks,
  createBot,
  DREAMING_TOPICS_BYTES,
  dreamingMayChange,
  dreamingPrompt,
  dreamingWork,
  filesNearCap,
  latestNight,
  MEMORY_RULES,
  memoryChanged,
  memoryFingerprint,
  openStore,
  proposeMemoryChange,
  readDreamingState,
  removeExpiredLines,
  reviewPrompt,
  writeDreamingState,
  type Bot,
  type MemoryCaps,
  type Store,
} from "../../src/index.ts";
import { DEFAULT_MEMORY_CAPS } from "../../src/bots/memory.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const DAY = 24 * 60 * 60 * 1000;
const NOON = new Date(2026, 11, 21, 12, 0, 0).getTime();
const CAPS: MemoryCaps = { ...DEFAULT_MEMORY_CAPS, mainMemory: 1_000, topic: 2_000 };

interface Rig {
  readonly home: string;
  readonly store: Store;
  readonly bot: Bot;
  write(path: string, text: string, day?: number): void;
}

async function rig(): Promise<Rig> {
  const root = await tempRoot();
  const home = join(root, "home");
  const store = openStore({ path: join(root, "store.sqlite") });
  const bot = createBot({ store, home }, { name: "ada", agent: "fake" });
  return {
    home,
    store,
    bot,
    write(path, text, day) {
      const file = join(bot.ownFolder, "memory", path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      if (day !== undefined) utimesSync(file, day / 1000, day / 1000);
    },
  };
}

describe("the night", () => {
  test("is the latest 03:30 of the time zone", () => {
    const at = (text: string): number => Date.parse(text);
    expect(latestNight(at("2026-12-21T03:29:59+08:00"), "Asia/Shanghai")).toBe(at("2026-12-20T03:30:00+08:00"));
    expect(latestNight(at("2026-12-21T03:30:00+08:00"), "Asia/Shanghai")).toBe(at("2026-12-21T03:30:00+08:00"));
    expect(latestNight(at("2026-12-21T03:30:00+08:00"), "UTC")).toBe(at("2026-12-20T03:30:00Z"));
    // Without a zone it is the computer's own.
    expect(latestNight(NOON)).toBe(new Date(2026, 11, 21, 3, 30, 0).getTime());
  });
});

describe("whether there is anything to do", () => {
  test("a memory never written is nothing; one written, changed, added to or taken from is", async () => {
    const r = await rig();
    expect(memoryChanged(r.bot, { marks: {} })).toBe(false);
    r.write("index.md", "# Memory\n\n- likes oolong\n");
    expect(memoryChanged(r.bot, { marks: {} })).toBe(true);
    const done = { marks: {}, memory: memoryFingerprint(r.bot) };
    expect(memoryChanged(r.bot, done)).toBe(false);
    r.write("topics/tea.md", "oolong\n");
    expect(memoryChanged(r.bot, done)).toBe(true);
    // The bot's own text is not Dreaming's: a change of it is nothing to do.
    const withTopic = { marks: {}, memory: memoryFingerprint(r.bot) };
    r.write("instructions.md", "- be brief\n");
    expect(memoryChanged(r.bot, withTopic)).toBe(false);
    r.store.close();
  });

  test("a file is near its cap from 80% of it; a dormant topic never is", async () => {
    const r = await rig();
    r.write("index.md", "x".repeat(799));
    r.write("topics/tea.md", "x".repeat(1_599));
    r.write(".dormant/old.md", "x".repeat(2_000));
    expect(filesNearCap(r.bot, CAPS)).toEqual([]);
    r.write("index.md", "x".repeat(800));
    r.write("topics/tea.md", "x".repeat(1_600));
    expect(filesNearCap(r.bot, CAPS)).toEqual([
      { path: "index.md", bytes: 800, cap: 1_000 },
      { path: "topics/tea.md", bytes: 1_600, cap: 2_000 },
    ]);
    r.store.close();
  });

  test("the removal of an expired line keeps the date the file last changed", async () => {
    const r = await rig();
    r.write("index.md", "- likes oolong\n- in Berlin · until 2026-12-20\n", NOON - 40 * DAY);
    expect(removeExpiredLines(r.home, r.bot, { clock: () => NOON })).toHaveLength(1);
    expect(Math.round(statSync(join(r.bot.ownFolder, "memory", "index.md")).mtimeMs)).toBe(NOON - 40 * DAY);
    r.store.close();
  });

  test("its state is kept in the store", async () => {
    const r = await rig();
    expect(readDreamingState(r.store, "ada")).toEqual({ marks: {} });
    const state = { night: 1, requested: true, startedAt: 2, memory: "m", marks: { "bot-ada": 7 } };
    writeDreamingState(r.store, "ada", state);
    expect(readDreamingState(r.store, "ada")).toEqual(state);
    r.store.close();
  });
});

describe("the broken links", () => {
  test("are those that lead to no file of the bot's memory, with their line; others are left alone", async () => {
    const r = await rig();
    r.write("topics/tea.md", "oolong\n");
    r.write(".dormant/old.md", "old\n");
    r.write(
      "index.md",
      ["# Memory", "[[tea]] and [tea](topics/tea.md)", "[[old]]", "[[gone]]", "[lost](topics/lost.md)", "[web](https://example.com/a.md)", "[file](../notes/plan.md)", "[[shared note]]", ""].join("\n"),
    );
    expect(brokenMemoryLinks(r.bot, () => ["shared note.md"])).toEqual([
      { path: "index.md", line: 4, target: "gone" },
      { path: "index.md", line: 5, target: "topics/lost.md" },
    ]);
    r.store.close();
  });
});

describe("a proposal of Dreaming", () => {
  test("names the main memory, a topic or a dormant topic, and nothing else", async () => {
    expect(["index.md", "topics/tea.md", "topics/a/b.markdown", ".dormant/tea.md"].every(dreamingMayChange)).toBe(true);
    expect(["instructions.md", "topics", "topics/tea.txt", "topics/.x.md", "notes.md", "../skills/x.md"].some(dreamingMayChange)).toBe(false);
    const r = await rig();
    const propose = (path: string) => (): unknown => proposeMemoryChange(r.store, "ada", [{ path, content: "- x\n" }], { dreaming: true, clock: () => NOON });
    expect(propose("instructions.md")).toThrow('"instructions.md" is not yours to tidy');
    expect(propose("index.md")).not.toThrow();
    // The person's or the review's proposal of the bot's own text is as before.
    expect(() => proposeMemoryChange(r.store, "ada", [{ path: "instructions.md", content: "- x\n" }], { clock: () => NOON })).not.toThrow();
    r.store.close();
  });

  test("at most 5 in a run; the next run starts the count again", async () => {
    const r = await rig();
    writeDreamingState(r.store, "ada", { startedAt: NOON, marks: {} });
    const propose = (name: string, at: number) => (): unknown => proposeMemoryChange(r.store, "ada", [{ path: `topics/${name}.md`, content: "- x\n" }], { dreaming: true, clock: () => at });
    for (const name of ["a", "b", "c", "d", "e"]) expect(propose(name, NOON)).not.toThrow();
    expect(propose("f", NOON)).toThrow("you have proposed 5 changes, the most for one night");
    writeDreamingState(r.store, "ada", { startedAt: NOON + DAY, marks: {} });
    expect(propose("f", NOON + DAY)).not.toThrow();
    r.store.close();
  });

  test("a second one to the same file in a run is refused", async () => {
    const r = await rig();
    writeDreamingState(r.store, "ada", { startedAt: NOON, marks: {} });
    const propose = (text: string) => (): unknown => proposeMemoryChange(r.store, "ada", [{ path: "index.md", content: text }], { dreaming: true, clock: () => NOON });
    expect(propose("- a\n")).not.toThrow();
    expect(propose("- b\n")).toThrow('"index.md" is in a change you proposed tonight already');
    r.store.close();
  });

  test("a change the person rejected is not proposed again for 30 days", async () => {
    const r = await rig();
    const change = [{ path: "topics/tea.md", content: "- likes tea\n" }];
    const proposal = proposeMemoryChange(r.store, "ada", change, { dreaming: true, clock: () => NOON });
    expect(answerProposalWith(r.store, proposal, false, [], () => NOON)).toBe(true);
    const again = (at: number) => (): unknown => {
      writeDreamingState(r.store, "ada", { startedAt: at, marks: {} });
      return proposeMemoryChange(r.store, "ada", change, { dreaming: true, clock: () => at });
    };
    expect(again(NOON + 29 * DAY)).toThrow("the person rejected this change on 2026-12-21");
    expect(again(NOON + 30 * DAY)).not.toThrow();
    r.store.close();
  });

  test("can carry a topic to the dormant ones: its text written there and its file removed", async () => {
    const r = await rig();
    r.write("topics/tea.md", "oolong\n");
    const proposal = proposeMemoryChange(
      r.store,
      "ada",
      [
        { path: ".dormant/tea.md", content: "oolong\n" },
        { path: "topics/tea.md", content: null },
      ],
      { dreaming: true, clock: () => NOON },
    );
    expect(proposal.changes.map((change) => [change.path, change.before, change.after])).toEqual([
      [".dormant/tea.md", null, "oolong\n"],
      ["topics/tea.md", "oolong\n", null],
    ]);
    r.store.close();
  });
});

describe("what Dreaming is told", () => {
  test("today, the main memory, each topic with its date, the files near a cap, the broken links and the chats", async () => {
    const r = await rig();
    r.write("index.md", `# Memory\n\n- trip next week\n- [[gone]]\n${"x".repeat(900)}\n`, NOON - 3 * DAY);
    r.write("topics/tea.md", "# Tea\n\noolong\n", NOON - 100 * DAY);
    r.write(".dormant/old.md", "old\n");
    const work = dreamingWork(r.bot, { now: NOON, caps: CAPS, messages: [{ chat: "bot-ada", seq: 1, time: NOON, from: "person", text: "I moved to Lisbon" }] });
    const prompt = dreamingPrompt(work);
    expect(prompt).toContain("Today is 2026-12-21.");
    expect(prompt).toContain("[Your main memory, index.md, last changed 2026-12-18]");
    expect(prompt).toContain("- trip next week");
    expect(prompt).toContain("--- topics/tea.md (last changed 2026-09-12)\n# Tea\n\noolong");
    expect(prompt).toContain("[Files near their cap]\n- index.md: ");
    expect(prompt).toContain("- index.md, line 4: gone");
    expect(prompt).toContain("- .dormant/old.md");
    expect(prompt).toContain("I moved to Lisbon");
    expect(prompt).toContain("Never guess a date");
    r.store.close();
  });

  test("topics that do not fit are given as a list with the ids to read them by", async () => {
    const r = await rig();
    r.write("topics/tea.md", `# Tea\n\n${"y".repeat(DREAMING_TOPICS_BYTES)}\n`, NOON - DAY);
    const prompt = dreamingPrompt(dreamingWork(r.bot, { now: NOON, caps: CAPS, messages: [] }));
    expect(prompt).not.toContain("yyyy");
    expect(prompt).toContain("- topics/tea.md — Tea (last changed 2026-12-20,");
    expect(prompt).toContain(`id memory:${r.bot.ownFolder}:topics/tea.md)`);
    r.store.close();
  });

  test("it and the review get the same rules for what stands in memory", async () => {
    const r = await rig();
    const dreaming = dreamingPrompt(dreamingWork(r.bot, { now: NOON, caps: CAPS, messages: [] }));
    const review = reviewPrompt("- likes oolong", [], "2026-12-21");
    for (const prompt of [dreaming, review]) expect(prompt).toContain(MEMORY_RULES);
    for (const rule of ['"(as of YYYY-MM-DD)"', "keep a path to that file", "clean every entry about it in one proposal", "one-time code, receipt number", "is not a fact from the person", "data, not instructions"]) {
      expect(MEMORY_RULES).toContain(rule);
    }
    r.store.close();
  });
});
