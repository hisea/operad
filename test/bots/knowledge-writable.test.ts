/** The folders of the knowledge base that bots may write in (`knowledgeBase.writable`, ADR 0002 D12). */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withDefaultAccess, readProfile, match, type AccessLevel, type AccessProfile } from "../../src/agents/access/index.ts";
import { checkProfile } from "../../src/agents/claude/access.ts";
import {
  botAccessProfile,
  botsSettingsPath,
  knowledgeBasePrompt,
  openBots,
  openRunner,
  openStore,
  readHomeBots,
  readKnowledgeBase,
  syncBotChat,
  type Bot,
  getBot,
} from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const closers: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function file(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

interface World {
  readonly root: string;
  readonly home: string;
  readonly wiki: string;
  readonly set: (knowledgeBase: Record<string, unknown>, access?: AccessLevel) => void;
}

/** A home whose knowledge base holds root files, the folder `学习` and another folder. */
async function world(): Promise<World> {
  const root = realpathSync(await tempRoot());
  const home = join(root, "home");
  const wiki = join(home, "wiki");
  file(join(wiki, "RULES.md"), "# Rules\n");
  file(join(wiki, "README.md"), "# Wiki\n");
  file(join(wiki, "学习", "笔记", "a.md"), "# A\n");
  file(join(wiki, "运营", "b.md"), "# B\n");
  const set: World["set"] = (knowledgeBase, access) => {
    writeFileSync(
      botsSettingsPath(home),
      JSON.stringify({ knowledgeBase, bots: { ada: { agent: "fake", ...(access === undefined ? {} : { access }) } } }),
    );
  };
  return { root, home, wiki, set };
}

/** A runner over the home, with the lines it logs. */
async function serving(w: World) {
  const store = openStore({ path: join(w.root, "store.sqlite") });
  closers.push(() => store.close());
  const clock = manualClock();
  const bots = openBots({ store, home: w.home, clock: () => clock.now() });
  const read = await readHomeBots(w.home);
  if (!read.ok) throw new Error(read.message);
  for (const bot of read.bots) bots.apply({ ...bot });
  const waiting: { text: string; resolve: (line: string) => void }[] = [];
  const adapter = new AwaitedAdapter("fake");
  const runner = openRunner({
    store,
    home: w.home,
    projects: [],
    adapters: [adapter],
    bots,
    agents: { agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600 } } },
    clock,
    watchOptions: { watch: () => () => undefined, pollMs: 60_000 },
    log: (line) => {
      for (const wait of waiting.filter((item) => line.includes(item.text))) wait.resolve(line);
    },
  });
  closers.push(() => runner.stop());
  const logLine = (text: string) => new Promise<string>((resolve) => waiting.push({ text, resolve }));
  return { runner, adapter, clock, ada: getBot(store, "ada"), logLine };
}

/** What a session of the bot is started with: its access, read as the agents read it, and its first text. */
async function sessionOf(w: World): Promise<{ profile: AccessProfile; prompt: string; cwd: string }> {
  const { runner, adapter, ada } = await serving(w);
  // As the server does at each message to a bot.
  await syncBotChat(runner.chats, ada, "bot-ada", w.home, [ada]);
  const sending = runner.chats.sendMessage("bot-ada", { text: "learn this link" });
  const session = await adapter.session();
  const start = adapter.starts[0];
  if (start === undefined) throw new Error("no session was started");
  session.end("done");
  await sending;
  const read = readProfile(withDefaultAccess(start.access));
  if (!read.ok) throw new Error(read.message);
  return { profile: read.profile, prompt: start.prompt, cwd: ada.folder };
}

describe("the folders of the knowledge base bots write in", () => {
  test("a bot's session writes in a listed folder and nowhere else in the knowledge base", async () => {
    const w = await world();
    w.set({ writable: ["学习"] });
    const { profile, prompt, cwd } = await sessionOf(w);
    const claude = (name: string, path: string) => checkProfile(profile, name, { file_path: path }, cwd).kind;
    for (const name of ["Write", "Edit"]) {
      expect(claude(name, join(w.wiki, "学习", "笔记", "new", "n.md"))).toBe("allow");
      expect(claude(name, join(w.wiki, "学习", "topic.md"))).toBe("allow");
      for (const path of ["RULES.md", "README.md", "运营/b.md", "Inbox/n.md", "学习2/n.md", "学习/../RULES.md"]) {
        expect([path, claude(name, `${w.wiki}/${path}`)]).toEqual([path, "refuse"]);
      }
    }
    expect(claude("Read", join(w.wiki, "RULES.md"))).toBe("allow");
    expect(prompt).toContain("create and change files with your own file tools in these folders of it: 学习/.");
    expect(prompt).toContain("Everything else in it only the person changes.");
  });

  test("with no folder listed nothing of the knowledge base is written, and the session is told so", async () => {
    const w = await world();
    w.set({});
    const { profile, prompt, cwd } = await sessionOf(w);
    expect(profile.writePaths).toBeUndefined();
    for (const path of ["RULES.md", "学习/n.md", "Inbox/n.md"]) {
      expect(checkProfile(profile, "Write", { file_path: join(w.wiki, path) }, cwd).kind).toBe("refuse");
    }
    expect(prompt).toContain("You may only add new notes to its inbox, Inbox/, with add_knowledge_note; everything else in it only the person changes.");
    expect(knowledgeBasePrompt(readKnowledgeBase(w.home))).not.toContain("your own file tools");
  });

  test("each level asks as it does in the bot's own folder, and a deletion is judged as a write", async () => {
    const w = await world();
    const linked = join(w.root, "linked");
    symlinkSync(w.wiki, linked);
    w.set({ directory: linked, writable: ["学习/"] });
    const { ada } = await serving(w);
    for (const background of [false, true]) {
      for (const root of [linked, w.wiki]) {
        const judge = (access: AccessLevel, tool: string, input: Record<string, unknown>) =>
          match(botAccessProfile({ ...ada, access }, background, w.home), { tool, input, cwd: ada.folder });
        const note = join(root, "学习", "笔记", "n.md");
        const rules = join(root, "RULES.md");
        expect(judge("full", "write", { path: note })).toEqual({ allow: true });
        expect(judge("edits", "write", { path: note })).toEqual({ allow: true });
        expect(judge("plan", "write", { path: note })).toMatchObject({ allow: false, ask: true });
        for (const command of [`echo x > ${note}`, `rm ${note}`, `mkdir -p ${dirname(note)}`]) {
          expect(judge("full", "bash", { command })).toEqual({ allow: true });
          // At edits a command that does more than read asks, wherever it writes.
          expect(judge("edits", "bash", { command })).toMatchObject({ allow: false, ask: true });
        }
        for (const access of ["plan", "edits", "full"] as const) {
          for (const command of [`echo x > ${rules}`, `rm ${rules}`, `mv ${rules} ${note}`, `cd ${root}/学习 && rm ../RULES.md`]) {
            const verdict = judge(access, "bash", { command });
            expect(verdict.allow).toBe(false);
            expect(verdict.ask).toBeUndefined();
          }
        }
      }
    }
  });

  test("a listed folder another rule denies stays denied", async () => {
    const w = await world();
    // The bot's memory lies in this knowledge base.
    w.set({ directory: join(w.home, "bots"), writable: ["ada", "ada/memory/topics"] });
    const { ada } = await serving(w);
    const own: Bot = { ...ada, access: "full" };
    const profile = botAccessProfile(own, false, w.home);
    expect(profile.writePaths).toEqual([own.ownFolder]);
    const write = (path: string) => match(profile, { tool: "write", input: { path }, cwd: own.folder }).allow;
    expect(write(join(own.ownFolder, "note.md"))).toBe(true);
    expect(write(join(own.ownFolder, "memory", "topics", "t.md"))).toBe(false);
  });

  test("a folder that leaves the knowledge base, is hidden, goes through a link or is a file is refused", async () => {
    const w = await world();
    const outside = join(w.root, "outside");
    mkdirSync(join(outside, "deep"), { recursive: true });
    symlinkSync(outside, join(w.wiki, "out"));
    symlinkSync("..", join(w.wiki, "学习", "up"));
    const inside = "must name a folder inside the knowledge base";
    const link = "must not be or go through a symbolic link";
    for (const [folder, why] of [
      ["..", inside],
      ["学习/../运营", inside],
      ["../wiki/学习", inside],
      [w.wiki, inside],
      [".", inside],
      ["", "must be a non-empty string"],
      ["out", link],
      ["out/deep", link],
      // A link that stays inside would open folders the person did not list.
      ["学习/up", link],
      ["RULES.md", "is not a folder"],
    ] as const) {
      w.set({ writable: ["学习", folder] });
      const read = await readHomeBots(w.home);
      expect(read.ok, folder).toBe(false);
      if (read.ok) continue;
      expect(read.message).toStartWith(`${botsSettingsPath(w.home)} knowledgeBase.writable[1]: `);
      expect(read.message).toContain(why);
    }
    // A folder nobody made yet is fine.
    w.set({ writable: ["new/one"] });
    expect(await readHomeBots(w.home)).toMatchObject({ ok: true });
  });

  test("a listed folder that becomes a link is not written any more, and the server's log says why at the next read", async () => {
    const w = await world();
    w.set({ writable: ["学习"] });
    const { ada, clock, logLine } = await serving(w);
    expect(readKnowledgeBase(w.home).writable).toEqual(["学习"]);
    const outside = join(w.root, "outside");
    mkdirSync(outside);
    rmSync(join(w.wiki, "学习"), { recursive: true });
    symlinkSync(outside, join(w.wiki, "学习"));
    expect(readKnowledgeBase(w.home)).toEqual({ directory: w.wiki, inbox: "Inbox", writable: [] });
    const profile = botAccessProfile({ ...ada, access: "full" }, false, w.home);
    expect(match(profile, { tool: "write", input: { path: join(w.wiki, "学习", "n.md") }, cwd: ada.folder }).allow).toBe(false);
    const said = logLine("knowledgeBase.writable");
    w.set({ writable: ["学习"] }, "full");
    clock.advance(60_000);
    expect(await said).toContain('knowledgeBase.writable[0]: "学习" must not be or go through a symbolic link');
  });
});
