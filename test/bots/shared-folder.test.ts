/**
 * Bots share one working folder (owner, 2026-12-20; ADR 0002 D12): by default
 * every bot's agent works in `<home>/bots`, and each keeps its memory and
 * skills in its own subfolder `<home>/bots/<id>`. A bot that names a folder
 * works and keeps its memory there, as before.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  botAccessProfile,
  botChatInput,
  botOptions,
  botSkills,
  botsSettingsPath,
  changeBotInHome,
  createBot,
  createBotInHome,
  match,
  openBots,
  openStore,
  readHomeBots,
  sessionMemoryFor,
  type Bot,
  type BotManageContext,
  type Bots,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

interface Home {
  readonly home: string;
  readonly bots: Bots;
  readonly close: () => void;
}

/** A home whose bots are read from its `bots.json` and applied, as the server does at its start. */
async function started(home: string, root: string): Promise<Home> {
  const store = openStore({ path: join(root, "store.sqlite") });
  const bots = openBots({ store, home, clock: () => 1000 });
  const read = await readHomeBots(home);
  if (!read.ok) throw new Error(read.message);
  for (const bot of read.bots) bots.apply({ ...bot });
  return { home, bots, close: () => store.close() };
}

async function freshHome(text: string): Promise<{ root: string; home: string }> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(botsSettingsPath(home), text);
  return { root, home };
}

function write(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

/** Every file and folder under a folder, with each file's text, by relative path. */
function tree(folder: string): Record<string, string> {
  const found: Record<string, string> = {};
  const visit = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const key = relative(folder, path);
      if (lstatSync(path).isDirectory()) {
        found[`${key}/`] = "";
        visit(path);
      } else found[key] = readFileSync(path, "utf8");
    }
  };
  visit(folder);
  return found;
}

describe("a bot that names no folder", () => {
  test("works in the shared folder, and its memory and skills are in its own subfolder", async () => {
    const { root, home } = await freshHome(JSON.stringify({ bots: { ada: { agent: "fake" }, bob: { agent: "fake" } } }));
    const h = await started(home, root);
    const ada = h.bots.get("ada");
    const bob = h.bots.get("bob");
    expect(ada.folder).toBe(join(home, "bots"));
    expect(bob.folder).toBe(join(home, "bots"));
    expect(ada.ownFolder).toBe(join(home, "bots", "ada"));
    expect(bob.ownFolder).toBe(join(home, "bots", "bob"));
    // The agent's working directory is the shared folder.
    expect(botChatInput(ada, home).folder).toBe(join(home, "bots"));
    // The memory layout is made in the subfolder, never in the shared folder itself.
    expect(readdirSync(join(home, "bots")).sort()).toEqual(["ada", "bob"]);
    expect(readdirSync(join(home, "bots", "ada")).sort()).toEqual(["memory", "skills"]);
    h.close();
  });

  test("loads its memory and skills from its own subfolder, not another bot's", async () => {
    const { root, home } = await freshHome(JSON.stringify({ bots: { ada: { agent: "fake" }, bob: { agent: "fake" } } }));
    const h = await started(home, root);
    write(join(home, "bots", "ada", "memory", "index.md"), "ADA_MEMORY\n");
    write(join(home, "bots", "bob", "memory", "index.md"), "BOB_MEMORY\n");
    write(join(home, "bots", "ada", "skills", "pdf", "SKILL.md"), "---\nname: pdf\n---\n");
    // A file of the shared folder is a note every bot sees, not anyone's memory.
    write(join(home, "bots", "memory", "index.md"), "SHARED_NOTE\n");
    const memory = sessionMemoryFor(h.bots.get("ada"));
    expect(memory.folder).toBe(join(home, "bots", "ada"));
    expect(memory.prompt).toContain("ADA_MEMORY");
    expect(memory.prompt).not.toContain("BOB_MEMORY");
    expect(memory.prompt).not.toContain("SHARED_NOTE");
    expect(botSkills(h.bots.get("ada"))).toEqual([join(home, "bots", "ada", "skills", "pdf")]);
    expect(botSkills(h.bots.get("bob"))).toEqual([]);
    h.close();
  });

  test("reads another bot's memory, and every write there is refused, as for its own", async () => {
    // Every bot of the list counts, wherever its own folder is: one nested deeper in the shared folder, one in a
    // folder whose name is not a bot's name, one outside the shared folder.
    const { root, home } = await freshHome(
      JSON.stringify({
        bots: {
          ada: { agent: "fake" },
          bob: { agent: "fake" },
          cyd: { agent: "fake", folder: "bots/team/cyd" },
          dee: { agent: "fake", folder: "bots/Team Notes" },
          eve: { agent: "fake", folder: "elsewhere" },
        },
      }),
    );
    const h = await started(home, root);
    const others = [
      join(home, "bots", "bob"),
      join(home, "bots", "team", "cyd"),
      join(home, "bots", "Team Notes"),
      join(home, "elsewhere"),
    ];
    expect(h.bots.list().map((bot) => bot.ownFolder).sort()).toEqual([join(home, "bots", "ada"), ...others].sort());
    for (const background of [false, true]) {
      const profile = botAccessProfile(h.bots.get("ada"), background, home, h.bots.list());
      const verdict = (tool: string, input: Record<string, unknown>): string => {
        const found = match(profile, { tool, input, cwd: join(home, "bots") });
        return found.allow ? "allow" : found.ask === true ? "ask" : "deny";
      };
      const folders = [join(home, "bots", "ada", "memory"), ...others.flatMap((own) => [join(own, "memory"), join(own, "skills")])];
      for (const folder of folders) {
        expect(verdict("read", { path: join(folder, "index.md") })).toBe("allow");
        expect(verdict("write", { path: join(folder, "index.md") })).toBe("deny");
        expect(verdict("bash", { command: `echo x > '${join(folder, "new.md")}'` })).toBe("deny");
      }
      // The rest of the shared folder is written as the bot's level says.
      expect(verdict("write", { path: join(home, "bots", "notes.md") })).not.toBe("deny");
      expect(verdict("write", { path: join(home, "bots", "team", "notes.md") })).not.toBe("deny");
    }
    // A chat opened for the bot carries the same profile.
    expect(botChatInput(h.bots.get("ada"), home, h.bots.list()).access?.denyPaths).toEqual(
      expect.arrayContaining([join(home, "bots", "team", "cyd", "memory"), join(home, "bots", "Team Notes", "skills")]),
    );
    h.close();
  });
});

describe("a bot that names its own folder", () => {
  test("works there and keeps its memory and skills there, as before", async () => {
    const { root, home } = await freshHome("{}");
    const outside = join(root, "elsewhere", "notes");
    writeFileSync(botsSettingsPath(home), JSON.stringify({ bots: { ada: { agent: "fake", folder: outside } } }));
    write(join(outside, "memory", "index.md"), "OWN_FOLDER_MEMORY\n");
    const h = await started(home, root);
    const ada = h.bots.get("ada");
    expect(ada.folder).toBe(outside);
    expect(ada.ownFolder).toBe(outside);
    expect(botChatInput(ada, home).folder).toBe(outside);
    expect(sessionMemoryFor(ada).prompt).toContain("OWN_FOLDER_MEMORY");
    // Nothing of its is made in the shared folder, which no bot uses here.
    expect(existsSync(join(home, "bots"))).toBe(false);
    h.close();
  });

  test("naming the shared folder itself is the same as naming none", async () => {
    const { root, home } = await freshHome(JSON.stringify({ bots: { ada: { agent: "fake", folder: "bots" } } }));
    const h = await started(home, root);
    expect(h.bots.get("ada")).toMatchObject({ folder: join(home, "bots"), ownFolder: join(home, "bots", "ada") });
    h.close();
  });
});

describe("the home as it is laid out before the folder was shared", () => {
  test("the tech-lead bot keeps its memory and skills where they are; only its working folder becomes the shared one", async () => {
    // As the owner's home is today: one bot, no folder in bots.json, its folder <home>/bots/tech-lead.
    const { root, home } = await freshHome(JSON.stringify({ bots: { "tech-lead": { name: "Tech Lead", agent: "claude", model: "opus" } } }, null, 2));
    const own = join(home, "bots", "tech-lead");
    write(join(own, "memory", "profile.md"), "# Profile\n\nThe person.\n");
    write(join(own, "memory", "instructions.md"), "# Instructions\n\nLEAD_INSTRUCTIONS\n");
    write(join(own, "memory", "index.md"), "# Memory index\n\nLEAD_MEMORY\n");
    write(join(own, "memory", "topics", "release.md"), "# Release\n\nLEAD_TOPIC\n");
    mkdirSync(join(own, "memory", "log"), { recursive: true });
    write(join(own, "skills", "review", "SKILL.md"), "---\nname: review\n---\n");
    write(join(own, "scratch", "draft.md"), "a draft the agent wrote in its folder\n");
    mkdirSync(join(home, "wiki"), { recursive: true });
    const fileBefore = readFileSync(botsSettingsPath(home), "utf8");
    const before = tree(home);

    const h = await started(home, root);
    const lead: Bot = h.bots.get("tech-lead");
    expect(lead.folder).toBe(join(home, "bots"));
    expect(lead.ownFolder).toBe(own);
    const memory = sessionMemoryFor(lead);
    expect(memory.prompt).toContain("LEAD_INSTRUCTIONS");
    expect(memory.prompt).toContain("LEAD_MEMORY");
    expect(memory.prompt).toContain("release");
    expect(botSkills(lead)).toEqual([join(own, "skills", "review")]);
    // Nothing on disk moved or was changed; bots.json is as it was. The person's profile is now shared:
    // the bot's own is copied to the home once, and stays where it was.
    expect(tree(home)).toEqual({ ...before, "profile.md": "# Profile\n\nThe person.\n" });
    expect(readFileSync(botsSettingsPath(home), "utf8")).toBe(fileBefore);
    h.close();
  });
});

describe("the bot form", () => {
  async function manageHome(): Promise<{ ctx: BotManageContext; home: string; userHome: string; close: () => void }> {
    const { root, home } = await freshHome("{}");
    const userHome = join(root, "user");
    mkdirSync(userHome, { recursive: true });
    const h = await started(home, root);
    const ctx: BotManageContext = {
      home,
      bots: h.bots,
      agentNames: ["fake"],
      userHome,
      effects: { applied: () => undefined, removed: () => Promise.resolve(), unended: () => 0 },
    };
    return { ctx, home, userHome, close: h.close };
  }

  test("offers the shared folder, and a bot made without one works there", async () => {
    const m = await manageHome();
    const options = botOptions({ home: m.home, agentNames: ["fake"], settings: { agents: {} }, userHome: m.userHome });
    expect(options.folder).toBe(join(m.home, "bots"));
    const made = await createBotInHome(m.ctx, { name: "Ada", agent: "fake" });
    expect(made).toMatchObject({ folder: options.folder, ownFolder: join(options.folder, "ada") });
    m.close();
  });

  test("the shared folder is never another bot's folder; another bot's own folder still is", async () => {
    const m = await manageHome();
    const shared = join(m.home, "bots");
    const ada = await createBotInHome(m.ctx, { name: "Ada", agent: "fake", folder: shared });
    const bob = await createBotInHome(m.ctx, { name: "Bob", agent: "fake", folder: `${shared}/` });
    expect([ada.folder, bob.folder]).toEqual([shared, shared]);
    expect([ada.ownFolder, bob.ownFolder]).toEqual([join(shared, "ada"), join(shared, "bob")]);
    // A bot moved from a folder of its own to the shared one is accepted too.
    const cyd = await createBotInHome(m.ctx, { name: "Cyd", agent: "fake", folder: join(m.home, "cyd") });
    expect(await changeBotInHome(m.ctx, cyd.id, { folder: shared })).toMatchObject({ folder: shared, ownFolder: join(shared, "cyd") });
    // Where another bot keeps its memory is still refused.
    await expect(createBotInHome(m.ctx, { name: "Dee", agent: "fake", folder: join(shared, "ada") })).rejects.toThrow('bot "Ada" uses this folder');
    await expect(createBotInHome(m.ctx, { name: "Eve", agent: "fake", folder: join(shared, "ada", "memory") })).rejects.toThrow(
      'this folder is inside the folder of bot "Ada"',
    );
    m.close();
  });
});

describe("a bot being made, beside an earlier <home>/bot/<id>", () => {
  test("gets <home>/bots/<id>, and the earlier folder is left as it is", async () => {
    const { root, home } = await freshHome("{}");
    write(join(home, "bot", "ada", "memory", "index.md"), "EARLIER_MEMORY\n");
    const store = openStore({ path: join(root, "store.sqlite") });
    const ada = createBot({ store, home }, { name: "ada", agent: "fake" });
    expect(ada).toMatchObject({ folder: join(home, "bots"), ownFolder: join(home, "bots", "ada") });
    expect(sessionMemoryFor(ada).prompt).not.toContain("EARLIER_MEMORY");
    expect(tree(join(home, "bot"))).toEqual({ "ada/": "", "ada/memory/": "", "ada/memory/index.md": "EARLIER_MEMORY\n" });
    store.close();
  });

  test("made by the form, it gets <home>/bots/<id>, and reading bots.json back finds the same place", async () => {
    const { root, home } = await freshHome("{}");
    write(join(home, "bot", "ada", "memory", "index.md"), "EARLIER_MEMORY\n");
    const h = await started(home, root);
    const ctx: BotManageContext = {
      home,
      bots: h.bots,
      agentNames: ["fake"],
      userHome: root,
      effects: { applied: () => undefined, removed: () => Promise.resolve(), unended: () => 0 },
    };
    const made = await createBotInHome(ctx, { name: "Ada", agent: "fake" });
    expect(made).toMatchObject({ id: "ada", folder: join(home, "bots"), ownFolder: join(home, "bots", "ada") });
    const read = await readHomeBots(home);
    expect(read.ok && read.bots.map((bot) => bot.ownFolder)).toEqual([join(home, "bots", "ada")]);
    expect(readFileSync(join(home, "bot", "ada", "memory", "index.md"), "utf8")).toBe("EARLIER_MEMORY\n");
    h.close();
  });

  test("a bots.json entry read back still keeps the earlier folder it lives in", async () => {
    const { root, home } = await freshHome(JSON.stringify({ bots: { ada: { agent: "fake" } } }));
    write(join(home, "bot", "ada", "memory", "index.md"), "EARLIER_MEMORY\n");
    const h = await started(home, root);
    expect(h.bots.get("ada")).toMatchObject({ folder: join(home, "bots"), ownFolder: join(home, "bot", "ada") });
    expect(sessionMemoryFor(h.bots.get("ada")).prompt).toContain("EARLIER_MEMORY");
    h.close();
  });
});
