import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botFolder, botsFolder, listedBotFolder } from "../../src/bots/bots.ts";
import { validateBotsSettings } from "../../src/bots/settings.ts";
import { botMemoryDirectories, botWorkingDirectories } from "../../src/bots/search/sources.ts";
import { MemorySearch, searchDatabasePath } from "../../src/bots/search/service.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function home(): string {
  const root = mkdtempSync(join(tmpdir(), "bots-folder-"));
  roots.push(root);
  return root;
}

function folderOf(h: string, entry: Record<string, unknown>): string | undefined {
  return validateBotsSettings(h, { bots: { ada: { agent: "fake", ...entry } } })[0]?.ownFolder;
}

function workFolderOf(h: string, entry: Record<string, unknown>): string | undefined {
  return validateBotsSettings(h, { bots: { ada: { agent: "fake", ...entry } } })[0]?.folder;
}

describe("the folder that holds the bots", () => {
  test("is <home>/bots, and a bot's default folder is inside it", () => {
    const h = home();
    expect(botsFolder(h)).toBe(join(h, "bots"));
    expect(botFolder(h, "ada")).toBe(join(h, "bots", "ada"));
  });

  test("a bots.json entry with no folder gets the new place when no old folder exists", () => {
    const h = home();
    expect(workFolderOf(h, {})).toBe(join(h, "bots"));
    expect(folderOf(h, {})).toBe(join(h, "bots", "ada"));
    expect(listedBotFolder(h, "ada")).toBe(join(h, "bots", "ada"));
  });

  test("an entry with no folder keeps <home>/bot/<id> when it exists and the new one does not; nothing is moved", () => {
    const h = home();
    mkdirSync(join(h, "bot", "ada"), { recursive: true });
    writeFileSync(join(h, "bot", "ada", "note.md"), "x");
    expect(folderOf(h, {})).toBe(join(h, "bot", "ada"));
    expect(readdirSync(h)).toEqual(["bot"]);
    expect(readdirSync(join(h, "bot", "ada"))).toEqual(["note.md"]);
  });

  test("an entry with no folder takes the new place when both exist", () => {
    const h = home();
    mkdirSync(join(h, "bot", "ada"), { recursive: true });
    mkdirSync(join(h, "bots", "ada"), { recursive: true });
    expect(folderOf(h, {})).toBe(join(h, "bots", "ada"));
  });

  test("an entry that names its folder keeps it, whatever it is", () => {
    const h = home();
    mkdirSync(join(h, "bot", "ada"), { recursive: true });
    expect(folderOf(h, { folder: join(h, "bots", "ada") })).toBe(join(h, "bots", "ada"));
    expect(folderOf(h, { folder: join(h, "bot", "ada") })).toBe(join(h, "bot", "ada"));
    expect(folderOf(h, { folder: "elsewhere" })).toBe(join(h, "elsewhere"));
    expect(workFolderOf(h, { folder: "elsewhere" })).toBe(join(h, "elsewhere"));
  });
});

describe("the search of memories reads the old and the new place", () => {
  test("memory directories of both places are found, once each when a folder is named twice", () => {
    const h = home();
    mkdirSync(join(h, "bot", "old", "memory"), { recursive: true });
    mkdirSync(join(h, "bots", "new", "memory"), { recursive: true });
    const expected = [join(h, "bot", "old", "memory"), join(h, "bots", "new", "memory")].sort();
    expect(botMemoryDirectories(h)).toEqual(expected);
    expect(botMemoryDirectories(h, [join(h, "bots", "new"), join(h, "bot", "old")])).toEqual(expected);
    expect(botWorkingDirectories(h, [join(h, "bots", "new")])).toEqual([join(h, "bot", "old"), join(h, "bots", "new")].sort());
  });

  test("a bot named memory has its memory at bots/memory/memory; the old default bot/memory is still a memory folder", async () => {
    const h = home();
    mkdirSync(join(h, "bots", "memory", "memory"), { recursive: true });
    writeFileSync(join(h, "bots", "memory", "memory", "in.md"), "quokkaword inside its memory\n");
    writeFileSync(join(h, "bots", "memory", "outside.md"), "quokkaword outside its memory\n");
    mkdirSync(join(h, "bot", "memory"), { recursive: true });
    writeFileSync(join(h, "bot", "memory", "old.md"), "quokkaword in the old default\n");
    expect(botMemoryDirectories(h)).toEqual([join(h, "bot", "memory"), join(h, "bots", "memory", "memory")].sort());
    const search = new MemorySearch(h, { file: searchDatabasePath(h) });
    await search.refresh();
    const hits = search.search({ text: "quokkaword", scopes: ["memory"] }).hits.map((hit) => hit.id).sort();
    search.close();
    expect(hits).toEqual([`memory:${join(h, "bot")}:old.md`, `memory:${join(h, "bots", "memory")}:in.md`].sort());
  });

  test("two names for one folder give one memory directory", () => {
    const h = home();
    mkdirSync(join(h, "bot", "same", "memory"), { recursive: true });
    mkdirSync(join(h, "bots"), { recursive: true });
    symlinkSync(join(h, "bot", "same"), join(h, "bots", "same"));
    const named = [join(h, "bots", "same")];
    expect(botMemoryDirectories(h, named)).toHaveLength(1);
    expect(botWorkingDirectories(h, named)).toHaveLength(1);
  });

  test("of two names for one folder, the one the caller gives for its bot is kept", () => {
    const h = home();
    mkdirSync(join(h, "bots", "same", "memory"), { recursive: true });
    symlinkSync(join(h, "bots", "same"), join(h, "linked"));
    expect(botMemoryDirectories(h, [join(h, "linked")])).toEqual([join(h, "linked", "memory")]);
  });

  test("a hit in each place is found, and a bot folder named twice gives no double hit", async () => {
    const h = home();
    mkdirSync(join(h, "bot", "old", "memory"), { recursive: true });
    mkdirSync(join(h, "bots", "new", "memory"), { recursive: true });
    writeFileSync(join(h, "bot", "old", "memory", "a.md"), "zebrafinch lives in the old place\n");
    writeFileSync(join(h, "bots", "new", "memory", "b.md"), "zebrafinch lives in the new place\n");
    const search = new MemorySearch(h, { file: searchDatabasePath(h), botFolders: [join(h, "bots", "new"), join(h, "bot", "old")] });
    await search.refresh();
    const hits = search.search({ text: "zebrafinch", scopes: ["memory"] }).hits.map((hit) => hit.id).sort();
    search.close();
    expect(hits).toEqual([`memory:${join(h, "bot", "old")}:a.md`, `memory:${join(h, "bots", "new")}:b.md`].sort());
  });
});
