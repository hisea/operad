/** A bot's direct writes to its own memory, their backups, the daily snapshot and the repair of a damaged file, on real files with a clock the test moves. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore, type Store } from "../../src/store/index.ts";
import {
  answerProposalWith,
  BACKUPS_IN_ALL,
  BACKUPS_PER_FILE,
  backUpMemoryFile,
  createBot,
  finishProposal,
  isDamaged,
  keepDailySnapshot,
  keepMemorySafe,
  listMemoryBackups,
  memoryBackupRoot,
  memoryVersion,
  MemoryWriteRefused,
  personMark,
  proposeMemoryChange,
  readMemoryFile,
  repairMemory,
  writeOwnMemory,
  type Bot,
  type MemoryEdit,
} from "../../src/bots/index.ts";
import { cleanupTempRoots, tempRootSync } from "../support.ts";

const stores: Store[] = [];

afterAll(async () => {
  for (const store of stores.splice(0)) store.close();
  await cleanupTempRoots();
});

/** Noon, local time, so the date of a mark is the same in every time zone. */
const NOON = new Date(2026, 11, 21, 12, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

function rig() {
  const root = tempRootSync("memory-write-");
  const home = join(root, "home");
  const store = openStore({ path: join(root, "store.sqlite") });
  stores.push(store);
  const ada = createBot({ store, home }, { name: "ada", agent: "pi" });
  let now = NOON;
  const clock = (): number => now;
  const logged: string[] = [];
  return {
    home,
    store,
    ada,
    clock,
    logged,
    advance(ms: number): void {
      now += ms;
    },
  };
}

type Rig = ReturnType<typeof rig>;

function file(bot: Bot, path: string): string {
  return join(bot.ownFolder, "memory", path);
}

function put(bot: Bot, path: string, text: string | Uint8Array): void {
  mkdirSync(join(file(bot, path), ".."), { recursive: true });
  writeFileSync(file(bot, path), text);
}

function text(bot: Bot, path: string): string {
  return readFileSync(file(bot, path), "utf8");
}

/** One edit against the file as it is now. */
function write(r: Rig, edit: MemoryEdit, caps?: { mainMemory?: number; topic?: number }) {
  const version = memoryVersion(existsSync(file(r.ada, edit.path)) ? text(r.ada, edit.path) : undefined);
  return writeOwnMemory(r.home, r.ada, edit, { version, clock: r.clock, log: (line) => r.logged.push(line), ...(caps === undefined ? {} : { caps }) });
}

const mark = personMark(NOON);

describe("one edit to a bot's own memory", () => {
  test("add puts lines at the end of the main memory, each marked as the person's with the date", () => {
    const r = rig();
    put(r.ada, "index.md", "# Memory index\n\n- likes tea\n");
    const result = write(r, { op: "add", path: "index.md", text: "- lives in Lyon" });
    expect(mark).toBe("_(person, 2026-12-21, via chat)_");
    expect(text(r.ada, "index.md")).toBe(`# Memory index\n\n- likes tea\n- lives in Lyon ${mark}\n`);
    expect(result).toMatchObject({ path: "index.md", written: true, version: memoryVersion(text(r.ada, "index.md")) });
  });

  test("a line exactly equal to one already there, its mark aside, is skipped, and nothing is written when all are", () => {
    const r = rig();
    put(r.ada, "index.md", `- likes tea _(person, 2026-12-01, via chat)_\n`);
    const before = text(r.ada, "index.md");
    const result = write(r, { op: "add", path: "index.md", text: "- likes tea" });
    expect(result).toMatchObject({ written: false, skipped: ["- likes tea"] });
    expect(text(r.ada, "index.md")).toBe(before);
    const mixed = write(r, { op: "add", path: "index.md", text: "- likes tea\n- reads at night" });
    expect(mixed.skipped).toEqual(["- likes tea"]);
    expect(text(r.ada, "index.md")).toBe(`${before}- reads at night ${mark}\n`);
  });

  test("add makes a new topic, with its heading and frontmatter left unmarked", () => {
    const r = rig();
    write(r, { op: "add", path: "topics/tea.md", text: "---\nname: tea\n---\n# Tea\n\nOolong, not too hot." });
    expect(text(r.ada, "topics/tea.md")).toBe(`---\nname: tea\n---\n# Tea\n\nOolong, not too hot. ${mark}\n`);
  });

  test("replace changes the one place the text is, and the changed line carries today's mark in place of an older one", () => {
    const r = rig();
    put(r.ada, "index.md", "- likes green tea _(person, 2026-12-01, via chat)_\n- walks\n");
    write(r, { op: "replace", path: "index.md", old: "green tea", new: "oolong" });
    expect(text(r.ada, "index.md")).toBe(`- likes oolong ${mark}\n- walks\n`);
  });

  test("replace and remove refuse text found twice or not at all, and write nothing", () => {
    const r = rig();
    put(r.ada, "index.md", "- tea\n- tea time\n");
    expect(() => write(r, { op: "replace", path: "index.md", old: "tea", new: "x" })).toThrow("2 times");
    expect(() => write(r, { op: "remove", path: "index.md", old: "coffee" })).toThrow("is not in memory/index.md");
    expect(text(r.ada, "index.md")).toBe("- tea\n- tea time\n");
  });

  test("remove takes one piece out, its line with it, or the whole file", () => {
    const r = rig();
    put(r.ada, "index.md", "- a\n- b\n- c\n");
    write(r, { op: "remove", path: "index.md", old: "- b" });
    expect(text(r.ada, "index.md")).toBe("- a\n- c\n");
    put(r.ada, "topics/old.md", "old\n");
    const gone = write(r, { op: "remove", path: "topics/old.md" });
    expect(existsSync(file(r.ada, "topics/old.md"))).toBe(false);
    expect(gone.version).toBe(memoryVersion(undefined));
  });

  test("a stale version is refused and nothing is merged", () => {
    const r = rig();
    put(r.ada, "index.md", "- a\n");
    const old = memoryVersion("- a\n");
    put(r.ada, "index.md", "- a\n- b\n");
    expect(() =>
      writeOwnMemory(r.home, r.ada, { op: "add", path: "index.md", text: "- c" }, { version: old, clock: r.clock }),
    ).toThrow(MemoryWriteRefused);
    expect(text(r.ada, "index.md")).toBe("- a\n- b\n");
  });

  test("a write over the layer's cap is refused with the entries and the overage; one that makes the file smaller is not", () => {
    const r = rig();
    put(r.ada, "index.md", "- one\n- two\n");
    let message = "";
    try {
      write(r, { op: "add", path: "index.md", text: "- three" }, { mainMemory: 20 });
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    const size = new TextEncoder().encode(`- one\n- two\n- three ${mark}\n`).byteLength;
    expect(message).toContain(`memory/index.md would be ${size} bytes, ${size - 20} over its cap of 20`);
    expect(message).toContain("Its entries now (2):\n- one\n- two");
    expect(text(r.ada, "index.md")).toBe("- one\n- two\n");
    write(r, { op: "remove", path: "index.md", old: "- two" }, { mainMemory: 4 });
    expect(text(r.ada, "index.md")).toBe("- one\n");
  });

  test("only the main memory and topics are written; the bot's own text, the profile and a path out are refused", () => {
    const r = rig();
    for (const path of ["instructions.md", "profile.md", "log/today.md", "../skills/x/SKILL.md", "topics/.hidden.md"]) {
      expect(() => readMemoryFile(r.home, r.ada, path)).toThrow(MemoryWriteRefused);
    }
    expect(readMemoryFile(r.home, r.ada, "memory/topics/tea.md")).toMatchObject({ path: "topics/tea.md", exists: false, version: memoryVersion("") });
  });
});

describe("backups", () => {
  test("a non-empty file is backed up before it changes, in folders of mode 700 and files of mode 600; an empty or new one is not", () => {
    const r = rig();
    write(r, { op: "add", path: "topics/tea.md", text: "oolong" });
    expect(listMemoryBackups(r.home, "ada", "topics/tea.md")).toHaveLength(0);
    const before = text(r.ada, "topics/tea.md");
    r.advance(1000);
    const result = write(r, { op: "add", path: "topics/tea.md", text: "sencha" });
    const backups = listMemoryBackups(r.home, "ada", "topics/tea.md");
    expect(backups).toHaveLength(1);
    expect(result.backup?.id).toBe(backups[0]?.id);
    expect(readFileSync(backups[0]?.file ?? "", "utf8")).toBe(before);
    expect(backups[0]?.at).toBe(NOON + 1000);
    expect(statSync(backups[0]?.file ?? "").mode & 0o777).toBe(0o600);
    for (const folder of [memoryBackupRoot(r.home), join(memoryBackupRoot(r.home), "ada"), join(backups[0]?.file ?? "", "..")]) {
      expect(statSync(folder).mode & 0o777).toBe(0o700);
    }
  });

  test("at most 10 per file and 100 in all are kept, the oldest dropped", () => {
    const r = rig();
    for (let index = 0; index < BACKUPS_PER_FILE + 3; index += 1) {
      put(r.ada, "index.md", `- version ${index}\n`);
      r.advance(1000);
      backUpMemoryFile(r.home, r.ada, "index.md", { clock: r.clock });
    }
    const kept = listMemoryBackups(r.home, "ada", "index.md");
    expect(kept).toHaveLength(BACKUPS_PER_FILE);
    expect(readFileSync(kept[0]?.file ?? "", "utf8")).toBe(`- version ${BACKUPS_PER_FILE + 2}\n`);
    expect(readFileSync(kept.at(-1)?.file ?? "", "utf8")).toBe("- version 3\n");
    for (let topic = 0; topic < 11; topic += 1) {
      for (let index = 0; index < BACKUPS_PER_FILE; index += 1) {
        put(r.ada, `topics/t${topic}.md`, `${topic}.${index}\n`);
        r.advance(1000);
        backUpMemoryFile(r.home, r.ada, `topics/t${topic}.md`, { clock: r.clock });
      }
    }
    const all = [listMemoryBackups(r.home, "ada", "index.md"), ...Array.from({ length: 11 }, (_, topic) => listMemoryBackups(r.home, "ada", `topics/t${topic}.md`))];
    expect(all.reduce((sum, list) => sum + list.length, 0)).toBe(BACKUPS_IN_ALL);
    // The oldest went first: the main memory's backups, then the first topic's.
    expect(all[0]).toHaveLength(0);
    expect(all[1]).toHaveLength(0);
    expect(all[11]).toHaveLength(BACKUPS_PER_FILE);
  });

  test("a restore puts a backup back after a hash check, and keeps the file as it is first", () => {
    const r = rig();
    put(r.ada, "index.md", "- first\n");
    write(r, { op: "replace", path: "index.md", old: "- first", new: "- second" });
    const [backup] = listMemoryBackups(r.home, "ada", "index.md");
    const now = text(r.ada, "index.md");
    expect(() =>
      writeOwnMemory(r.home, r.ada, { op: "restore", path: "index.md", backup: backup?.id ?? "" }, { version: memoryVersion("- first\n"), clock: r.clock }),
    ).toThrow("not at the version");
    r.advance(1000);
    const restored = writeOwnMemory(r.home, r.ada, { op: "restore", path: "index.md", backup: backup?.id ?? "" }, { version: memoryVersion(now), clock: r.clock, mark: false });
    expect(text(r.ada, "index.md")).toBe("- first\n");
    expect(readFileSync(restored.backup?.file ?? "", "utf8")).toBe(now);
    expect(() => write(r, { op: "restore", path: "index.md", backup: "2020-01-01T00-00-00-000Z" })).toThrow("has no backup");
  });

  test("an accepted proposal backs up the memory file it replaces", () => {
    const r = rig();
    put(r.ada, "topics/tea.md", "green\n");
    const proposal = proposeMemoryChange(r.store, "ada", [{ path: "topics/tea.md", content: "oolong\n" }]);
    answerProposalWith(r.store, proposal, true, [], r.clock);
    finishProposal(r.store, proposal.id, { clock: r.clock, home: r.home });
    expect(text(r.ada, "topics/tea.md")).toBe("oolong\n");
    const backups = listMemoryBackups(r.home, "ada", "topics/tea.md");
    expect(backups.map((backup) => readFileSync(backup.file, "utf8"))).toEqual(["green\n"]);
  });

  test("an accepted proposal puts damaged memory back first and says which files", () => {
    const r = rig();
    put(r.ada, "index.md", "- likes oolong\n");
    backUpMemoryFile(r.home, r.ada, "index.md");
    put(r.ada, "index.md", new Uint8Array(100));
    const proposal = proposeMemoryChange(r.store, "ada", [{ path: "topics/tea.md", content: "oolong\n" }]);
    answerProposalWith(r.store, proposal, true, [], r.clock);
    const repaired: (readonly string[])[] = [];
    finishProposal(r.store, proposal.id, { clock: r.clock, home: r.home, repaired: (_bot, paths) => repaired.push(paths) });
    expect(text(r.ada, "index.md")).toBe("- likes oolong\n");
    expect(repaired).toEqual([["index.md"]]);
  });
});

describe("the daily snapshot", () => {
  test("one per day of the whole memory, kept 14 days", () => {
    const r = rig();
    put(r.ada, "index.md", "- day one\n");
    put(r.ada, "topics/tea.md", "oolong\n");
    expect(keepDailySnapshot(r.home, r.ada, { clock: r.clock })).toBe(true);
    put(r.ada, "index.md", "- later the same day\n");
    expect(keepDailySnapshot(r.home, r.ada, { clock: r.clock })).toBe(false);
    const days = join(memoryBackupRoot(r.home), "ada", "days");
    expect(readFileSync(join(days, "2026-12-21", "index.md"), "utf8")).toBe("- day one\n");
    expect(readFileSync(join(days, "2026-12-21", "topics", "tea.md"), "utf8")).toBe("oolong\n");
    // A day left half made, without its marker, is no snapshot: it is made again.
    r.advance(DAY);
    mkdirSync(join(days, "2026-12-22"), { recursive: true });
    writeFileSync(join(days, "2026-12-22", "index.md"), "- half\n");
    expect(keepDailySnapshot(r.home, r.ada, { clock: r.clock })).toBe(true);
    expect(readFileSync(join(days, "2026-12-22", "index.md"), "utf8")).toBe("- later the same day\n");
    for (let day = 2; day <= 15; day += 1) {
      r.advance(DAY);
      keepDailySnapshot(r.home, r.ada, { clock: r.clock });
    }
    const kept = readdirSync(days).sort();
    expect(kept).toHaveLength(14);
    expect(kept[0]).toBe("2026-12-23");
    expect(kept.at(-1)).toBe("2027-01-05");
  });
});

describe("a damaged memory file", () => {
  test("is a run of 64 NUL bytes, or nothing but NUL bytes", () => {
    expect(isDamaged(new Uint8Array(0))).toBe(false);
    expect(isDamaged(new Uint8Array(3))).toBe(true);
    const text = new TextEncoder().encode("a".repeat(100));
    const run = new Uint8Array([...text, ...new Uint8Array(63), ...text]);
    expect(isDamaged(run)).toBe(false);
    expect(isDamaged(new Uint8Array([...text, ...new Uint8Array(64), ...text]))).toBe(true);
  });

  test("is put back from the newest good backup, with a line in the log", () => {
    const r = rig();
    put(r.ada, "index.md", "- good\n");
    backUpMemoryFile(r.home, r.ada, "index.md", { clock: r.clock });
    r.advance(1000);
    put(r.ada, "index.md", new Uint8Array(4));
    // A damaged backup, newer, is passed over.
    backUpMemoryFile(r.home, r.ada, "index.md", { clock: r.clock });
    put(r.ada, "index.md", new Uint8Array([...new TextEncoder().encode("- half\n"), ...new Uint8Array(80)]));
    expect(repairMemory(r.home, r.ada, (line) => r.logged.push(line))).toEqual(["index.md"]);
    expect(text(r.ada, "index.md")).toBe("- good\n");
    expect(r.logged).toEqual([`bot ada: memory/index.md was damaged and is put back from the backup of ${new Date(NOON).toISOString()}`]);
  });

  test("is put back from a daily snapshot when it has no backup, before a write; one with no good copy is logged and left", () => {
    const r = rig();
    put(r.ada, "topics/tea.md", "oolong\n");
    keepDailySnapshot(r.home, r.ada, { clock: r.clock });
    put(r.ada, "topics/tea.md", new Uint8Array(70));
    put(r.ada, "topics/new.md", new Uint8Array(70));
    keepMemorySafe(r.home, r.ada, (line) => r.logged.push(line), { clock: r.clock });
    expect(text(r.ada, "topics/tea.md")).toBe("oolong\n");
    expect(r.logged).toContain("bot ada: memory/topics/tea.md was damaged and is put back from the daily snapshot of 2026-12-21");
    expect(r.logged).toContain("bot ada: memory/topics/new.md is damaged and has no good backup, so it is left as it is");
  });
});
