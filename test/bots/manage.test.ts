import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { entryOf, START_PROJECT_SKILL } from "../../src/bots/manage.ts";
import { botSkillList } from "../../src/bots/chat.ts";
import { listedSkills, MAX_PROMPT_DESCRIPTION_CHARS, readGivenSkills, skillDescription } from "../../src/agents/worker/skills.ts";
import { homePaths } from "../../src/platform/home-paths.ts";
import { DEFAULT_MEMORY_CAPS } from "../../src/bots/memory.ts";
import {
  botOptions,
  botsSettingsPath,
  botsSignature,
  changeBotInHome,
  createBotInHome,
  idFromName,
  openBots,
  openStore,
  readHomeBots,
  removeBotFromHome,
  type BotEffects,
  type BotManageContext,
  type Bot,
} from "../../src/index.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

interface World {
  readonly root: string;
  readonly home: string;
  readonly userHome: string;
  readonly ctx: BotManageContext;
  readonly applied: { readonly bot: Bot; readonly before: Bot | undefined }[];
  readonly removed: string[];
  readonly unended: Map<string, number>;
  readonly file: () => unknown;
  readonly close: () => void;
}

const AGENTS = ["claude", "codex", "grok", "pi", "fake"];

async function world(text?: string): Promise<World> {
  const root = await tempRoot();
  const home = join(root, "home");
  const userHome = join(root, "user");
  mkdirSync(home, { recursive: true });
  mkdirSync(userHome, { recursive: true });
  if (text !== undefined) writeFileSync(botsSettingsPath(home), text);
  const store = openStore({ path: join(root, "store.sqlite") });
  const clock = manualClock();
  const bots = openBots({ store, home, clock: () => clock.now() });
  const applied: World["applied"] = [];
  const removed: string[] = [];
  const unended = new Map<string, number>();
  const effects: BotEffects = {
    applied: (bot, before) => void applied.push({ bot, before }),
    removed: (id) => {
      removed.push(id);
      return Promise.resolve();
    },
    unended: (id) => unended.get(id) ?? 0,
  };
  let counter = 0;
  const ctx: BotManageContext = {
    home,
    bots,
    agentNames: AGENTS,
    effects,
    userHome,
    random: () => `r${(counter += 1)}`,
  };
  // The lists start from what the file says, as the server does at its start.
  const read = await readHomeBots(home);
  if (!read.ok) throw new Error(read.message);
  for (const bot of read.bots) bots.apply({ ...bot });
  return {
    root,
    home,
    userHome,
    ctx,
    applied,
    removed,
    unended,
    file: () => JSON.parse(readFileSync(botsSettingsPath(home), "utf8")),
    close: () => store.close(),
  };
}

describe("a bot's kept days", () => {
  test("a change from the app leaves keepRunsDays in the file", async () => {
    const w = await world(JSON.stringify({ bots: { ada: { agent: "fake", keepRunsDays: 9 } } }));
    try {
      const changed = await changeBotInHome(w.ctx, "ada", { name: "Ada" });
      expect(changed.keepRunsDays).toBe(9);
      expect(w.file()).toMatchObject({ bots: { ada: { keepRunsDays: 9 } } });
    } finally {
      w.close();
    }
  });
});

describe("a bot's automatic review", () => {
  test("off by default; turned on and off from the app, written in the file and read back, kept when another field changes", async () => {
    const w = await world(JSON.stringify({ bots: { ada: { agent: "fake" } } }));
    try {
      expect(w.ctx.bots.find("ada")?.autoReview).toBeUndefined();
      const on = await changeBotInHome(w.ctx, "ada", { autoReview: true });
      expect(on.autoReview).toBe(true);
      expect(w.file()).toMatchObject({ bots: { ada: { autoReview: true } } });
      const renamed = await changeBotInHome(w.ctx, "ada", { name: "Ada" });
      expect(renamed.autoReview).toBe(true);
      const read = await readHomeBots(w.home);
      expect(read.ok && read.bots.find((bot) => bot.id === "ada")?.autoReview).toBe(true);
      const off = await changeBotInHome(w.ctx, "ada", { autoReview: false });
      expect(off.autoReview).toBeUndefined();
      expect(JSON.stringify(w.file())).not.toContain("autoReview");
    } finally {
      w.close();
    }
  });

  test("a value that is not true or false is refused in the file", async () => {
    const root = await tempRoot();
    writeFileSync(botsSettingsPath(root), JSON.stringify({ bots: { ada: { agent: "fake", autoReview: "yes" } } }));
    const read = await readHomeBots(root);
    expect(read.ok).toBe(false);
    expect(read.ok ? "" : read.message).toContain("bots.ada.autoReview");
  });
});

describe("a bot's Dreaming", () => {
  test("off by default; turned on and off from the app, written in the file and read back, kept when another field changes", async () => {
    const w = await world(JSON.stringify({ bots: { ada: { agent: "fake" } } }));
    try {
      expect(w.ctx.bots.find("ada")?.dreaming).toBeUndefined();
      expect((await changeBotInHome(w.ctx, "ada", { dreaming: true })).dreaming).toBe(true);
      expect(w.file()).toMatchObject({ bots: { ada: { dreaming: true } } });
      const renamed = await changeBotInHome(w.ctx, "ada", { name: "Ada" });
      expect([renamed.dreaming, renamed.autoReview]).toEqual([true, undefined]);
      const read = await readHomeBots(w.home);
      expect(read.ok && read.bots.find((bot) => bot.id === "ada")?.dreaming).toBe(true);
      expect((await changeBotInHome(w.ctx, "ada", { dreaming: false })).dreaming).toBeUndefined();
      expect(JSON.stringify(w.file())).not.toContain("dreaming");
    } finally {
      w.close();
    }
  });

  test("a value that is not true or false is refused in the file", async () => {
    const root = await tempRoot();
    writeFileSync(botsSettingsPath(root), JSON.stringify({ bots: { ada: { agent: "fake", dreaming: "yes" } } }));
    const read = await readHomeBots(root);
    expect(read.ok ? "" : read.message).toContain("bots.ada.dreaming");
  });
});

async function refusal(work: Promise<unknown>): Promise<{ field: unknown; message: string }> {
  try {
    await work;
  } catch (error) {
    if (error instanceof Error) return { field: Reflect.get(error, "field"), message: error.message };
    throw error;
  }
  throw new Error("the request was not refused");
}

function skill(root: string, name: string, text: string): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), text);
  return folder;
}

describe("the file, as before and with the new fields", () => {
  test("a file written before reads as before: the name is the key, the access is absent", async () => {
    const w = await world(JSON.stringify({ bots: { old: { harness: "claude", cwd: "f", skills: ["s"] } } }));
    const read = await readHomeBots(w.home);
    expect(read).toEqual({
      ok: true,
      bots: [{ id: "old", name: "old", folder: join(w.home, "f"), ownFolder: join(w.home, "f"), agent: "claude", skillPaths: ["s"] }],
      memoryCaps: DEFAULT_MEMORY_CAPS,
    });
    w.close();
  });

  test("name and access are read; a name of one line of 1 to 60 characters, Chinese too, and four access levels", async () => {
    const w = await world(
      JSON.stringify({ bots: { zh: { agent: "claude", name: "写作助手", access: "full" } } }),
    );
    const read = await readHomeBots(w.home);
    expect(read.ok && read.bots[0]).toMatchObject({ id: "zh", name: "写作助手", access: "full" });
    const bad = async (entry: Record<string, unknown>): Promise<string> => {
      writeFileSync(botsSettingsPath(w.home), JSON.stringify({ bots: { b: { agent: "claude", ...entry } } }));
      const again = await readHomeBots(w.home);
      return again.ok ? "read" : again.message;
    };
    expect(await bad({ name: "" })).toContain("bots.b.name");
    expect(await bad({ name: "   " })).toContain("bots.b.name");
    expect(await bad({ name: "a\nb" })).toContain("bots.b.name");
    expect(await bad({ name: "x".repeat(61) })).toContain("bots.b.name");
    expect(await bad({ name: "字".repeat(60) })).toBe("read");
    expect(await bad({ access: "root" })).toContain("bots.b.access");
    // `ask` is a chat's level, not a bot's: the file does not read, and the line names the levels that are.
    expect(await bad({ access: "ask" })).toContain("must be one of plan, edits, full");
    w.close();
  });
});

describe("making a bot", () => {
  test("the id comes from the name: ASCII letters and digits kept (lower case), each run of the rest one dash", async () => {
    expect(idFromName("My Helper #1")).toBe("my-helper-1");
    expect(idFromName("  --\u00dcn\u00ef code--")).toBe("n-code");
    expect(idFromName("写作助手")).toBe("");
    const w = await world();
    const first = await createBotInHome(w.ctx, { name: "Writer", agent: "claude" });
    // Another name of the same id: the id is made unique.
    const second = await createBotInHome(w.ctx, { name: "Writer!", agent: "claude" });
    const third = await createBotInHome(w.ctx, { name: "writer?", agent: "claude" });
    expect([first.id, second.id, third.id]).toEqual(["writer", "writer-2", "writer-3"]);
    w.close();
  });

  test("an id taken by another name gets a number, and nothing left of the name gives bot- and a random part", async () => {
    const w = await world(JSON.stringify({ bots: { notes: { agent: "claude", name: "Daily log" } } }));
    const made = await createBotInHome(w.ctx, { name: "Notes!", agent: "claude" });
    expect(made.id).toBe("notes-2");
    const zh = await createBotInHome(w.ctx, { name: "写作助手", agent: "claude" });
    expect(zh).toMatchObject({ id: "bot-r1", name: "写作助手" });
    const zh2 = await createBotInHome(w.ctx, { name: "读书", agent: "claude" });
    expect(zh2.id).toBe("bot-r2");
    // The first run's bot in Chinese: its own folder is named after the random id.
    const assistant = await createBotInHome(w.ctx, { name: "助手", agent: "claude" });
    expect(assistant).toMatchObject({ id: "bot-r3", name: "助手", folder: join(w.home, "bots"), ownFolder: join(w.home, "bots", "bot-r3") });
    // `options` is the path of the options, so no bot has it as its id.
    const options = await createBotInHome(w.ctx, { name: "Options", agent: "claude" });
    expect(options.id).toBe("options-2");
    w.close();
  });

  test("it is written whole into bots.json, the other bots' entries as they were, and the lists agree with the file", async () => {
    const before = {
      $schema: "https://operad.io/schemas/bots.schema.json",
      bots: {
        old: { harness: "claude", cwd: "elsewhere", skills: [] },
        other: { agent: "pi", model: "m", name: "Other one" },
      },
    };
    const w = await world(JSON.stringify(before, null, 4));
    const made = await createBotInHome(w.ctx, {
      name: "写作助手",
      agent: "claude",
      model: "opus",
      effort: "high",
      access: "plan",
      skillPaths: [],
    });
    const file = w.file();
    expect(file).toEqual({
      ...before,
      bots: {
        ...before.bots,
        [made.id]: { name: "写作助手", agent: "claude", model: "opus", effort: "high", access: "plan" },
      },
    });
    expect(made).toMatchObject({ folder: join(w.home, "bots"), ownFolder: join(w.home, "bots", made.id), access: "plan", effort: "high" });
    expect(existsSync(join(w.home, "bots", made.id, "memory"))).toBe(true);
    expect(readdirSync(w.home).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    // What the watch reads is what the lists hold: the watch changes nothing.
    const read = await readHomeBots(w.home);
    expect(read.ok && botsSignature(read.bots)).toBe(botsSignature(w.ctx.bots.list()));
    expect(w.applied).toEqual([{ bot: made, before: undefined }]);
    w.close();
  });

  test("an access of nothing is edits, and a folder named is used as it is", async () => {
    const w = await world();
    const folder = join(w.root, "mine");
    const made = await createBotInHome(w.ctx, { name: "Mine", agent: "claude", folder, skillPaths: [] });
    expect(made).toMatchObject({ folder });
    expect((made.access ?? "edits")).toBe("edits");
    expect(existsSync(join(folder, "memory"))).toBe(true);
    expect(w.file()).toEqual({ bots: { mine: { name: "Mine", agent: "claude", access: "edits", folder } } });
    w.close();
  });

  test("the file is replaced by a rename, so a second name of the old file keeps the old text", async () => {
    const w = await world(JSON.stringify({ bots: { a: { agent: "claude" } } }));
    const old = readFileSync(botsSettingsPath(w.home), "utf8");
    linkSync(botsSettingsPath(w.home), join(w.home, "second-name.json"));
    await createBotInHome(w.ctx, { name: "B", agent: "claude" });
    expect(readFileSync(join(w.home, "second-name.json"), "utf8")).toBe(old);
    expect(Object.keys((w.file() as { bots: object }).bots)).toEqual(["a", "b"]);
    w.close();
  });

  test("two requests at once are made one after the other, and both are in the file", async () => {
    const w = await world();
    const [one, two] = await Promise.all([
      createBotInHome(w.ctx, { name: "One", agent: "claude" }),
      createBotInHome(w.ctx, { name: "Two", agent: "claude" }),
    ]);
    expect(Object.keys((w.file() as { bots: object }).bots)).toEqual([one.id, two.id]);
    w.close();
  });
});

describe("refusals, each with the field it is about", () => {
  test("a name that is not one line of 1 to 60 characters", async () => {
    const w = await world();
    for (const name of ["", "  ", "two\nlines", "x".repeat(61)]) {
      expect(await refusal(createBotInHome(w.ctx, { name, agent: "claude" }))).toEqual({
        field: "name",
        message: "a name is 1 to 60 characters on one line",
      });
    }
    w.close();
  });

  test("a name with a control character; the spaces around a name are dropped before it is measured", async () => {
    const w = await world();
    for (const name of ["a\tb", "a\u0000b", "a\u007fb", "a\u0085b"]) {
      expect(await refusal(createBotInHome(w.ctx, { name, agent: "claude" }))).toMatchObject({ field: "name" });
    }
    const made = await createBotInHome(w.ctx, { name: `  ${"字".repeat(60)}\n`, agent: "claude" });
    expect(made.name).toBe("字".repeat(60));
    expect(await refusal(changeBotInHome(w.ctx, made.id, { name: "a\tb" }))).toMatchObject({ field: "name" });
    const renamed = await changeBotInHome(w.ctx, made.id, { name: " 小助手 " });
    expect([renamed.id, renamed.name]).toEqual([made.id, "小助手"]);
    w.close();
  });

  test("the file's names are read trimmed, and one with a control character does not read", async () => {
    const w = await world(JSON.stringify({ bots: { b: { agent: "claude", name: "  写作助手 " } } }));
    const read = await readHomeBots(w.home);
    expect(read.ok && read.bots[0]?.name).toBe("写作助手");
    writeFileSync(botsSettingsPath(w.home), JSON.stringify({ bots: { b: { agent: "claude", name: "a\tb" } } }));
    const again = await readHomeBots(w.home);
    expect(again.ok ? "read" : again.message).toContain("bots.b.name");
    w.close();
  });

  test("a name that is only another bot's key is free, and the new bot gets a key of its own", async () => {
    const w = await world(JSON.stringify({ bots: { writer: { agent: "claude", name: "Poet" } } }));
    const made = await createBotInHome(w.ctx, { name: "writer", agent: "claude" });
    expect([made.id, made.name]).toEqual(["writer-2", "writer"]);
    const file = await readHomeBots(w.home);
    expect(file.ok && file.bots.map((bot) => [bot.id, bot.name]).sort()).toEqual([
      ["writer", "Poet"],
      ["writer-2", "writer"],
    ]);
    w.close();
  });

  test("a name already used, compared without case", async () => {
    const w = await world(JSON.stringify({ bots: { helper: { agent: "claude" }, w2: { agent: "pi", name: "Writer" } } }));
    for (const name of ["HELPER", "helper ", "wRiTeR"]) {
      expect(await refusal(createBotInHome(w.ctx, { name, agent: "claude" }))).toMatchObject({ field: "name" });
    }
    expect((await refusal(createBotInHome(w.ctx, { name: "writer", agent: "claude" }))).message).toBe(
      'there is already a bot named "Writer"',
    );
    // A bot's own name is not another's: a rename to the same name in other case is fine.
    expect((await changeBotInHome(w.ctx, "w2", { name: "WRITER" })).name).toBe("WRITER");
    expect(await refusal(changeBotInHome(w.ctx, "w2", { name: "Helper" }))).toMatchObject({ field: "name" });
    w.close();
  });

  test("a folder another bot uses, or inside one", async () => {
    const w = await world();
    const shared = join(w.root, "shared");
    await createBotInHome(w.ctx, { name: "Owner", agent: "claude", folder: shared });
    expect(await refusal(createBotInHome(w.ctx, { name: "Same", agent: "claude", folder: shared }))).toEqual({
      field: "folder",
      message: 'bot "Owner" uses this folder',
    });
    expect(
      await refusal(createBotInHome(w.ctx, { name: "Below", agent: "claude", folder: join(shared, "deeper", "still") })),
    ).toEqual({ field: "folder", message: 'this folder is inside the folder of bot "Owner"' });
    // A name that starts with two dots is a folder inside like any other.
    expect(
      await refusal(createBotInHome(w.ctx, { name: "Dots", agent: "claude", folder: join(shared, "..notes") })),
    ).toEqual({ field: "folder", message: 'this folder is inside the folder of bot "Owner"' });
    // The same folder given with a `..` and a trailing slash is still the same folder.
    expect(
      await refusal(createBotInHome(w.ctx, { name: "Dots", agent: "claude", folder: `${w.root}/x/../shared/` })),
    ).toMatchObject({ field: "folder" });
    await createBotInHome(w.ctx, { name: "Beside", agent: "claude", folder: join(w.root, "shared-two") });
    expect(await refusal(changeBotInHome(w.ctx, "beside", { folder: shared }))).toMatchObject({ field: "folder" });
    w.close();
  });

  test("an agent the server does not know", async () => {
    const w = await world();
    expect(await refusal(createBotInHome(w.ctx, { name: "X", agent: "nope" }))).toEqual({
      field: "agent",
      message: 'this server does not run an agent named "nope"',
    });
    w.close();
  });

  test("an access level the agent cannot carry: codex and grok only full, the others all four", async () => {
    const w = await world();
    expect(await refusal(createBotInHome(w.ctx, { name: "C", agent: "codex", access: "edits" }))).toEqual({
      field: "access",
      message: 'codex cannot carry the access level "edits"; it carries full',
    });
    // No access is edits, and codex cannot carry it.
    expect(await refusal(createBotInHome(w.ctx, { name: "C", agent: "codex" }))).toMatchObject({ field: "access" });
    expect(await refusal(createBotInHome(w.ctx, { name: "G", agent: "grok", access: "plan" }))).toMatchObject({ field: "access" });
    expect((await createBotInHome(w.ctx, { name: "C", agent: "codex", access: "full" })).access).toBe("full");
    expect((await createBotInHome(w.ctx, { name: "G", agent: "grok", access: "full" })).access).toBe("full");
    for (const access of ["plan", "edits", "full"] as const) {
      expect((await createBotInHome(w.ctx, { name: `Cl ${access}`, agent: "claude", access })).access).toBe(access);
    }
    // Changing the agent under a bot asks again what it already has.
    expect(await refusal(changeBotInHome(w.ctx, "cl-plan", { agent: "codex" }))).toMatchObject({ field: "access" });
    expect((await changeBotInHome(w.ctx, "cl-plan", { agent: "codex", access: "full" })).agent).toBe("codex");
    w.close();
  });

  test("ask is not a bot's access level: refused with the levels that are allowed", async () => {
    const w = await world();
    expect(await refusal(createBotInHome(w.ctx, { name: "A", agent: "claude", access: "ask" }))).toEqual({
      field: "access",
      message: "access is one of plan, edits, full",
    });
    await createBotInHome(w.ctx, { name: "B", agent: "claude" });
    expect(await refusal(changeBotInHome(w.ctx, "b", { access: "ask" }))).toMatchObject({ field: "access" });
    expect(botOptions({ home: w.home, agentNames: ["claude"], settings: { agents: {} }, userHome: w.userHome }).agents[0]?.access).toEqual(["plan", "edits", "full"]);
    w.close();
  });

  test("an effort the agent does not know, and any effort for an agent that has none", async () => {
    const w = await world();
    expect(await refusal(createBotInHome(w.ctx, { name: "E", agent: "claude", effort: "huge" }))).toEqual({
      field: "effort",
      message: 'claude has no effort "huge"; it knows low, medium, high, xhigh, max',
    });
    expect(await refusal(createBotInHome(w.ctx, { name: "E", agent: "fake", effort: "low" }))).toEqual({
      field: "effort",
      message: "fake has no effort levels",
    });
    expect((await createBotInHome(w.ctx, { name: "E", agent: "codex", effort: "minimal", access: "full" })).effort).toBe("minimal");
    expect(await refusal(createBotInHome(w.ctx, { name: "F", agent: "claude", effort: "minimal" }))).toMatchObject({ field: "effort" });
    w.close();
  });

  test("a skill folder without SKILL.md, and one whose SKILL.md is a link out of it", async () => {
    const w = await world();
    const skills = join(w.root, "skills");
    const good = skill(skills, "good", "---\nname: good\n---\n");
    const empty = join(skills, "empty");
    mkdirSync(empty, { recursive: true });
    const outside = join(w.root, "outside.md");
    writeFileSync(outside, "text");
    const linked = join(skills, "linked");
    mkdirSync(linked);
    symlinkSync(outside, join(linked, "SKILL.md"));
    expect(await refusal(createBotInHome(w.ctx, { name: "S", agent: "claude", skillPaths: [good, empty] }))).toEqual({
      field: "skillPaths",
      message: `"${empty}" has no SKILL.md`,
    });
    expect(await refusal(createBotInHome(w.ctx, { name: "S", agent: "claude", skillPaths: [linked] }))).toMatchObject({
      field: "skillPaths",
    });
    expect(await refusal(createBotInHome(w.ctx, { name: "S", agent: "claude", skillPaths: [join(skills, "missing")] }))).toMatchObject({
      field: "skillPaths",
    });
    const made = await createBotInHome(w.ctx, { name: "S", agent: "claude", skillPaths: [good, "~/../skills/good"] });
    expect(made.skillPaths).toEqual([good]);
    w.close();
  });

  test("a folder that cannot be made", async () => {
    const w = await world();
    const file = join(w.root, "a-file");
    writeFileSync(file, "x");
    const refused = await refusal(createBotInHome(w.ctx, { name: "No", agent: "claude", folder: join(file, "inside") }));
    expect(refused.field).toBe("folder");
    expect(refused.message).toStartWith(`the folder "${join(file, "inside")}" cannot be made: `);
    expect(w.ctx.bots.list()).toEqual([]);
    expect(existsSync(botsSettingsPath(w.home))).toBe(false);
    w.close();
  });

  test("a model that is empty", async () => {
    const w = await world();
    expect(await refusal(createBotInHome(w.ctx, { name: "M", agent: "claude", model: " " }))).toEqual({
      field: "model",
      message: "a model is not empty",
    });
    w.close();
  });

  test("a file that does not read is not written over, and the refusal says why", async () => {
    for (const text of ["{ nope", JSON.stringify({ bots: { b: { folder: "f" } } }), "[]", JSON.stringify({ bots: { b: { agent: "claude", name: "" } } })]) {
      const w = await world();
      writeFileSync(botsSettingsPath(w.home), text);
      const refused = await refusal(createBotInHome(w.ctx, { name: "New", agent: "claude" }));
      expect(refused.field).toBeUndefined();
      expect(refused.message).toStartWith(`${botsSettingsPath(w.home)} `);
      expect(refused.message).toEndWith(", so nothing was changed");
      expect(readFileSync(botsSettingsPath(w.home), "utf8")).toBe(text);
      expect(w.ctx.bots.list()).toEqual([]);
      w.close();
    }
  });
});

describe("changing a bot", () => {
  test("any of the fields; null clears a model and an effort; a rename keeps the id and the folder", async () => {
    const w = await world();
    const made = await createBotInHome(w.ctx, { name: "Writer", agent: "claude", model: "opus", effort: "high", skillPaths: [] });
    const renamed = await changeBotInHome(w.ctx, made.id, { name: "写作助手" });
    expect(renamed).toMatchObject({ id: "writer", name: "写作助手", folder: made.folder });
    const cleared = await changeBotInHome(w.ctx, made.id, { model: null, effort: null, access: "plan" });
    expect(cleared.model).toBeUndefined();
    expect(cleared.effort).toBeUndefined();
    expect(cleared.access).toBe("plan");
    expect((w.file() as { bots: Record<string, unknown> }).bots["writer"]).toEqual({
      name: "写作助手",
      agent: "claude",
      access: "plan",
    });
    const moved = await changeBotInHome(w.ctx, made.id, { folder: join(w.root, "moved"), agent: "pi", access: "full" });
    expect(moved).toMatchObject({ agent: "pi", folder: join(w.root, "moved") });
    expect(existsSync(join(w.root, "moved", "memory"))).toBe(true);
    // The folder the bot had stays on the disk.
    expect(existsSync(join(w.home, "bots", "writer", "memory"))).toBe(true);
    expect(w.applied.map((item) => item.before?.agent)).toEqual([undefined, "claude", "claude", "claude"]);
    expect(await refusal(changeBotInHome(w.ctx, "nobody", { name: "x" }))).toMatchObject({ message: 'there is no bot "nobody"' });
    w.close();
  });

  test("a bot whose entry names the old folder keeps naming it when another field changes, (it is not turned into an entry with no folder)", async () => {
    const w = await world(JSON.stringify({ bots: { mine: { agent: "claude", folder: "bot/mine" } } }));
    mkdirSync(join(w.home, "bot", "mine"), { recursive: true });
    await changeBotInHome(w.ctx, "mine", { model: "m" });
    expect((w.file() as { bots: Record<string, { folder?: string }> }).bots["mine"]?.folder).toBe(join("bot", "mine"));
    w.close();
  });

  test("an entry leaves the folder out only when the bot works in the shared folder", async () => {
    const w = await world();
    const shared: Bot = { id: "mine", name: "mine", agent: "claude", folder: join(w.home, "bots"), ownFolder: join(w.home, "bots", "mine"), skillPaths: [], createdAt: 0, updatedAt: 0 };
    expect(entryOf(shared, w.home)["folder"]).toBeUndefined();
    // An old own folder that exists changes nothing: reading the entry back finds it again.
    mkdirSync(join(w.home, "bot", "mine"), { recursive: true });
    expect(entryOf({ ...shared, ownFolder: join(w.home, "bot", "mine") }, w.home)["folder"]).toBeUndefined();
    // A bot that names its own folder, even the subfolder a shared bot would have, keeps it named.
    const named: Bot = { ...shared, folder: join(w.home, "bots", "mine"), ownFolder: join(w.home, "bots", "mine") };
    expect(entryOf(named, w.home)["folder"]).toBe(join("bots", "mine"));
    w.close();
  });

  test("an entry stores what is under the home relative to it, and old absolute paths follow a moved home", async () => {
    const w = await world();
    const bot: Bot = {
      id: "mine",
      name: "mine",
      agent: "claude",
      folder: join(w.home, "work"),
      ownFolder: join(w.home, "work"),
      skillPaths: [join(w.home, "kit")],
      mcpServers: [{ name: "files", command: join(w.home, "tools", "files"), args: ["--root", join(w.home, "wiki")], envNames: [] }],
      createdAt: 0,
      updatedAt: 0,
    };
    const written = entryOf(bot, w.home);
    expect(written).toMatchObject({
      folder: "work",
      skillPaths: ["$OPERAD_HOME/kit"],
      mcpServers: { files: { command: "$OPERAD_HOME/tools/files", args: ["--root", "$OPERAD_HOME/wiki"] } },
    });
    const old = join(w.root, "gone", ".operad");
    const moved = join(w.root, "now", ".operad");
    const absolute = {
      agent: "claude",
      folder: join(old, "work"),
      skillPaths: [join(old, "kit")],
      mcpServers: { files: { command: join(old, "tools", "files"), args: ["--root", join(old, "wiki")] } },
    };
    mkdirSync(moved, { recursive: true });
    for (const entry of [written, absolute]) {
      writeFileSync(botsSettingsPath(moved), JSON.stringify({ bots: { mine: entry } }));
      const read = await readHomeBots(moved);
      expect(read.bots[0]).toMatchObject({
        folder: join(moved, "work"),
        skillPaths: [join(moved, "kit")],
        mcpServers: [{ command: join(moved, "tools", "files"), args: ["--root", join(moved, "wiki")] }],
      });
    }
    w.close();
  });

  test("only that bot's entry changes; an old entry of another bot is left as it was", async () => {
    const before = { bots: { old: { harness: "claude", cwd: "f" }, mine: { agent: "claude" } } };
    const w = await world(JSON.stringify(before));
    await changeBotInHome(w.ctx, "mine", { model: "m" });
    expect(w.file()).toEqual({ bots: { old: before.bots.old, mine: { name: "mine", agent: "claude", model: "m" } } });
    w.close();
  });

  test("a bot the file does not name gets its entry on its first change", async () => {
    const w = await world();
    w.ctx.bots.apply({ name: "lone", agent: "claude" });
    await changeBotInHome(w.ctx, "lone", { model: "m" });
    expect(w.file()).toEqual({ bots: { lone: { name: "lone", agent: "claude", model: "m" } } });
    w.close();
  });
});

describe("removing a bot", () => {
  test("it leaves bots.json and the lists and its reply is stopped; the folder stays", async () => {
    const before = { bots: { keep: { agent: "claude" }, gone: { agent: "claude" } } };
    const w = await world(JSON.stringify(before));
    const gone = w.ctx.bots.find("gone");
    if (gone === undefined) throw new Error("the bot was not read");
    mkdirSync(gone.folder, { recursive: true });
    writeFileSync(join(gone.ownFolder, "note.md"), "x");
    const answer = await removeBotFromHome(w.ctx, "gone");
    expect(answer.id).toBe("gone");
    expect(w.file()).toEqual({ bots: { keep: before.bots.keep } });
    expect(w.ctx.bots.find("gone")).toBeUndefined();
    expect(w.removed).toEqual(["gone"]);
    expect(readFileSync(join(gone.ownFolder, "note.md"), "utf8")).toBe("x");
    expect(await refusal(removeBotFromHome(w.ctx, "gone"))).toMatchObject({ message: 'there is no bot "gone"' });
    w.close();
  });

  test("when the file cannot be written the bot comes back to the lists, so the two are never apart", async () => {
    const text = JSON.stringify({ bots: { stay: { agent: "claude" } } });
    const w = await world(text);
    chmodSync(w.home, 0o555);
    try {
      // A folder that cannot take a new file is not writable for the test's user only when it is not root.
      if (process.getuid?.() === 0) return;
      await expect(removeBotFromHome(w.ctx, "stay")).rejects.toThrow();
    } finally {
      chmodSync(w.home, 0o755);
    }
    expect(w.ctx.bots.find("stay")).toBeDefined();
    expect(w.removed).toEqual([]);
    expect(readFileSync(botsSettingsPath(w.home), "utf8")).toBe(text);
    w.close();
  });

  test("the refusal to remove a busy bot names it as a person sees it", async () => {
    const w = await world(JSON.stringify({ bots: { b1: { agent: "claude", name: "写作助手" } } }));
    w.unended.set("b1", 1);
    expect((await refusal(removeBotFromHome(w.ctx, "b1"))).message).toBe('bot "写作助手" has a task that has not ended, so it stays');
    w.close();
  });

  test("it is refused while the bot has a task that has not ended, and nothing changes", async () => {
    const text = JSON.stringify({ bots: { busy: { agent: "claude" } } });
    const w = await world(text);
    w.unended.set("busy", 1);
    expect(await refusal(removeBotFromHome(w.ctx, "busy"))).toEqual({
      field: undefined,
      message: 'bot "busy" has a task that has not ended, so it stays',
    });
    expect(readFileSync(botsSettingsPath(w.home), "utf8")).toBe(text);
    expect(w.ctx.bots.find("busy")).toBeDefined();
    expect(w.removed).toEqual([]);
    w.unended.set("busy", 0);
    await removeBotFromHome(w.ctx, "busy");
    expect(w.ctx.bots.find("busy")).toBeUndefined();
    w.close();
  });
});

describe("what a form needs", () => {
  test("each agent with what its adapter carries, its efforts and the models the settings name; no agent is started", async () => {
    const w = await world();
    const options = botOptions({
      home: w.home,
      agentNames: AGENTS,
      settings: { agents: { claude: { wallTimeSecs: 1, stallSecs: 1, model: "opus" } } },
      userHome: w.userHome,
    });
    expect(options.folder).toBe(join(w.home, "bots"));
    const byName = Object.fromEntries(options.agents.map((agent) => [agent.name, agent]));
    expect(byName["claude"]).toEqual({
      name: "claude",
      access: ["plan", "edits", "full"],
      efforts: ["low", "medium", "high", "xhigh", "max"],
      skills: true,
      models: ["opus"],
      modelOptions: [{ value: "opus" }],
      typed: false,
    });
    expect(byName["codex"]).toEqual({
      name: "codex",
      access: ["full"],
      efforts: ["minimal", "low", "medium", "high", "xhigh"],
      skills: true,
      models: [],
      modelOptions: [],
      typed: true,
    });
    expect(byName["grok"]).toMatchObject({ access: ["full"], efforts: ["low", "medium", "high", "xhigh"] });
    expect(byName["pi"]).toEqual({ name: "pi", access: ["plan", "edits", "full"], efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"], skills: true, models: [], modelOptions: [], typed: true });
    expect(options.agents.map((agent) => agent.name)).toEqual(AGENTS);
    w.close();
  });

  test("the skills of ~/.agents/skills: name, the first line of the description, path; never through a link out", async () => {
    const w = await world();
    const root = join(w.userHome, ".agents", "skills");
    skill(root, "plain", "---\nname: plain-skill\ndescription: First line.\n  Second line.\n---\nBody\n");
    skill(root, "folded", "---\ndescription: >\n  Folded first line\n  and more\n---\n");
    const long = `${"A long first line. ".repeat(40)}end`;
    skill(root, "long", `---\ndescription: ${long}\n---\n`);
    skill(root, "quoted", '---\ndescription: "Quoted: yes"\n---\n');
    skill(root, "bare", "no front matter\n");
    mkdirSync(join(root, "no-file"), { recursive: true });
    skill(root, ".hidden", "---\ndescription: hidden\n---\n");
    // A folder reached through a link inside the skills folder is read; one outside is not.
    const elsewhere = skill(join(w.root, "elsewhere"), "away", "---\ndescription: away\n---\n");
    symlinkSync(elsewhere, join(root, "away"));
    const inside = join(root, "real");
    skill(root, "real", "---\ndescription: real one\n---\n");
    symlinkSync(inside, join(root, "alias"));
    // A SKILL.md that is a link to a file outside its folder is not read.
    const secret = join(w.root, "secret.md");
    writeFileSync(secret, "---\ndescription: secret\n---\n");
    mkdirSync(join(root, "leak"));
    symlinkSync(secret, join(root, "leak", "SKILL.md"));
    const options = botOptions({ home: w.home, agentNames: [], settings: { agents: {} }, userHome: w.userHome });
    expect(options.skills.filter((skill) => skill.newBots !== true)).toEqual([
      { name: "alias", description: "real one", path: join(root, "alias") },
      { name: "bare", description: "", path: join(root, "bare") },
      { name: "folded", description: "Folded first line", path: join(root, "folded") },
      { name: "long", description: long, path: join(root, "long") },
      { name: "plain-skill", description: "First line.", path: join(root, "plain") },
      { name: "quoted", description: "Quoted: yes", path: join(root, "quoted") },
      { name: "real", description: "real one", path: join(root, "real") },
    ]);
    w.close();
  });

  test("no skills folder of the person's leaves only the shipped skill, ticked for a new bot", async () => {
    const w = await world();
    const skills = botOptions({ home: w.home, agentNames: [], settings: { agents: {} }, userHome: w.userHome }).skills;
    expect(skills).toEqual([{ name: "start-project", description: expect.stringContaining("make something"), path: START_PROJECT_SKILL, newBots: true }]);
    w.close();
  });
});

describe("the skill that ships for a new bot", () => {
  const STORED = "operad:skills/start-project";

  test("it reads as a skill whose description a list shows whole", () => {
    expect(readGivenSkills([START_PROJECT_SKILL])).toEqual({ skills: [{ path: START_PROJECT_SKILL, name: "start-project" }], skipped: [] });
    const text = readFileSync(join(START_PROJECT_SKILL, "SKILL.md"), "utf8");
    expect((skillDescription(text) ?? "").length).toBeLessThanOrEqual(MAX_PROMPT_DESCRIPTION_CHARS);
    expect(listedSkills([START_PROJECT_SKILL])[0]?.description).toBe(skillDescription(text));
  });

  test("a new bot that names no skills has it, stored by a name that holds no folder of this version; one that names none of them has none", async () => {
    const w = await world();
    const made = await createBotInHome(w.ctx, { name: "Ada", agent: "claude" });
    expect(made.skillPaths).toEqual([START_PROJECT_SKILL]);
    expect(botSkillList(made).map((skill) => skill.name)).toEqual(["start-project"]);
    const none = await createBotInHome(w.ctx, { name: "Bea", agent: "claude", skillPaths: [] });
    expect(none.skillPaths).toEqual([]);
    expect(w.file()).toMatchObject({ bots: { ada: { skillPaths: [STORED] } } });
    expect(w.file()).not.toHaveProperty("bots.bea.skillPaths");
    const read = await readHomeBots(w.home);
    expect(read.ok && read.bots.map((bot) => bot.skillPaths)).toEqual([[START_PROJECT_SKILL], []]);
    w.close();
  });

  test("a bot that exists is left as it is, can tick it, and can untick it", async () => {
    const w = await world(JSON.stringify({ bots: { ada: { agent: "fake" } } }));
    expect((await changeBotInHome(w.ctx, "ada", { name: "Ada" })).skillPaths).toEqual([]);
    expect((await changeBotInHome(w.ctx, "ada", { skillPaths: [START_PROJECT_SKILL] })).skillPaths).toEqual([START_PROJECT_SKILL]);
    expect(w.file()).toMatchObject({ bots: { ada: { skillPaths: [STORED] } } });
    expect((await changeBotInHome(w.ctx, "ada", { skillPaths: [] })).skillPaths).toEqual([]);
    expect(JSON.stringify(w.file())).not.toContain("start-project");
    w.close();
  });

  test("what one version stored is found in the folder of another, and a name that leads out of the skills stays text", () => {
    const before = homePaths("/h/.operad", "/app/server/1.0.0");
    const after = homePaths("/h/.operad", "/app/server/2.0.0");
    const stored = before.stored("/app/server/1.0.0/skills/start-project");
    expect(stored).toBe(STORED);
    expect(after.read(stored)).toBe("/app/server/2.0.0/skills/start-project");
    // The database's rows go the same way.
    const row = JSON.stringify(before.storedFields({ skillPaths: ["/app/server/1.0.0/skills/start-project"] }));
    expect(after.parse(row)).toEqual({ skillPaths: ["/app/server/2.0.0/skills/start-project"] });
    expect(after.read("operad:skills/../../x")).toBe("operad:skills/../../x");
  });
});
