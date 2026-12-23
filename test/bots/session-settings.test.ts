import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentCapabilities,
  backUpMemoryFile,
  botAccessProfile,
  botChatInput,
  botsSettingsPath,
  CHAT_OBJECT_TYPE,
  changeBotInHome,
  createBotInHome,
  match,
  openBots,
  openBotDreaming,
  openBotReviews,
  openRunner,
  openStore,
  syncBotChat,
  type AccessLevel,
  type Bot,
  type Bots,
  type BotManageContext,
  type Runner,
  type Store,
  getBot,
} from "../../src/index.ts";
import { AwaitedAdapter, makeProject, openWorld, until } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const closers: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface Home {
  readonly root: string;
  readonly home: string;
  readonly store: Store;
  readonly bots: Bots;
  readonly runner: Runner;
  readonly adapters: Readonly<Record<string, AwaitedAdapter>>;
  readonly logged: string[];
  readonly repaired: (readonly string[])[];
  readonly ctx: BotManageContext;
}

/** A runner with one fake adapter per agent name, and a bot-making context over its home. */
async function openHome(names: readonly string[] = ["claude", "pi", "codex"]): Promise<Home> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(botsSettingsPath(home), JSON.stringify({ bots: {} }));
  const store = openStore({ path: join(root, "store.sqlite") });
  closers.push(() => store.close());
  const clock = manualClock();
  const bots = openBots({ store, home, clock: () => clock.now() });
  const adapters: Record<string, AwaitedAdapter> = {};
  for (const name of names) adapters[name] = new AwaitedAdapter(name);
  const repaired: (readonly string[])[] = [];
  const logged: string[] = [];
  const runner = openRunner({
    memoryRepaired: (_bot, paths) => repaired.push(paths),
    store,
    home,
    projects: [],
    adapters: Object.values(adapters),
    bots,
    agents: {
      agents: Object.fromEntries(names.map((name) => [name, { wallTimeSecs: 600, stallSecs: 600 }])),
    },
    clock,
    watchOptions: { watch: () => () => undefined, pollMs: 60_000 },
    log: (line) => logged.push(line),
  });
  closers.push(() => runner.stop());
  const ctx: BotManageContext = {
    home,
    bots,
    agentNames: names,
    effects: runner.botEffects,
    userHome: root,
  };
  return { root, home, store, bots, runner, adapters, logged, repaired, ctx };
}

function skillFolder(root: string, name: string): string {
  const folder = join(root, "skills-given", name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}.\n---\n`);
  return folder;
}

/** Writes one skill into a bot's own skills folder and answers its folder. */
function ownSkill(bot: Bot, name: string): string {
  const folder = join(bot.ownFolder, "skills", name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}.\n---\n`);
  return folder;
}

/** Sends one message to the bot's chat and ends its reply; answers the adapter's last request. */
async function say(h: Home, bot: Bot, agent: string, text: string): Promise<void> {
  const id = `bot-${bot.id}`;
  const adapter = h.adapters[agent];
  if (adapter === undefined) throw new Error(`no adapter ${agent}`);
  await syncBotChat(h.runner.chats, bot, id);
  await h.runner.chats.post(id, { text });
  const reply = h.runner.chats.run(id);
  const session = await adapter.session();
  session.text("ok");
  session.end("done");
  await reply;
}

describe("an agent chosen for a bot's chat", () => {
  test("starts with its own effort, and the bot's tasks keep the bot's agent", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Helper", agent: "claude", effort: "high", access: "full" });
    await syncBotChat(h.runner.chats, made, `bot-${made.id}`);
    h.runner.chats.choose(`bot-${made.id}`, { agent: "codex" });
    await say(h, made, "codex", "one");
    expect(h.adapters["codex"]?.starts[0]?.effort).toBeUndefined();
    const task = h.runner.tasks.open({ owner: { type: "bot", id: made.id }, opener: { type: "chat", id: `bot-${made.id}` }, message: "do it", rules: {} });
    const session = await h.adapters["claude"]?.session();
    expect(session?.request.effort).toBe("high");
    expect(h.adapters["codex"]?.starts).toHaveLength(1);
    session?.end("done");
    await until(h.store, () => h.runner.tasks.get(task.id), (now) => now.state !== "working");
  });
});

describe("the bot's own work beside a chat that chose another agent", () => {
  test("a review, Dreaming and a scheduled run use the bot's agent", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Helper", agent: "claude", model: "opus", access: "full" });
    const chat = `bot-${made.id}`;
    await syncBotChat(h.runner.chats, made, chat);
    h.runner.chats.choose(chat, { agent: "codex" });
    h.runner.chats.choose(chat, { model: "gpt" });
    await say(h, made, "codex", "one");

    const reviews = openBotReviews({ store: h.store, chats: h.runner.chats, home: h.home, bots: () => [getBot(h.store, made.id)], log: (line) => h.logged.push(line), canPropose: () => true });
    const review = reviews.start(made.id, "person");
    const reviewing = await h.adapters["claude"]?.session();
    reviewing?.text("ok");
    reviewing?.end("done");
    await review;

    const dreaming = openBotDreaming({ store: h.store, chats: h.runner.chats, home: h.home, bots: () => [getBot(h.store, made.id)], log: (line) => h.logged.push(line), reviewing: () => false });
    expect(dreaming.request(made.id)).toBe(true);
    const tidied = dreaming.running(made.id);
    const tidying = await h.adapters["claude"]?.session();
    expect(tidying?.request.prompt).toStartWith("This is Dreaming");
    expect(tidying?.request.model).toBe("opus");
    tidying?.end("done");
    await tidied;

    const series = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: chat },
      message: "the daily look",
      rules: { start: { kind: "repeat", everyMs: 86_400_000, from: 86_400_000 } },
    });
    h.runner.tasks.confirm(series.id);
    const run = h.runner.tasks.runNow(series.id);
    const running = await h.adapters["claude"]?.session();
    expect(running?.request.prompt).toContain("the daily look");
    expect(h.adapters["claude"]?.starts).toHaveLength(3);
    expect(h.adapters["codex"]?.starts).toHaveLength(1);
    running?.end("done");
    await until(h.store, () => h.runner.tasks.get(run.id), (now) => now.state !== "working");
  });
});

describe("a bot's effort and skills go with each session it starts or resumes", () => {
  test("its chat's first session and a resumed one both start with its effort, its own skills and its given skills", async () => {
    const h = await openHome();
    const given = skillFolder(h.root, "given");
    const made = await createBotInHome(h.ctx, { name: "Helper", agent: "claude", effort: "high", skillPaths: [given] });
    const own = ownSkill(made, "own");
    await say(h, made, "claude", "one");
    await say(h, made, "claude", "two");
    const claude = h.adapters["claude"];
    expect(claude?.starts).toHaveLength(1);
    expect(claude?.starts[0]).toMatchObject({ effort: "high", skills: [own, given] });
    expect(claude?.resumes).toHaveLength(1);
    expect(claude?.resumes[0]).toMatchObject({ effort: "high", skills: [own, given] });
  });

  test("a skill typed in its chat is put before the request", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Brewer", agent: "pi" });
    ownSkill(made, "tea");
    await say(h, made, "pi", "/tea for two");
    expect(h.adapters["pi"]?.starts[0]?.prompt).toEndWith("follows.\n\nfor two");
  });

  test("a skill the person types in a reply to the bot's task is used, and one a session wrote is not", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Brewer", agent: "pi" });
    const file = join(ownSkill(made, "tea"), "SKILL.md");
    const task = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: `bot-${made.id}` },
      message: "/tea as the session wrote it",
      sender: { type: "session", id: "s9" },
      rules: { checks: ["true"] },
    });
    // Two replies before the work starts: the second is still read as a line of its own.
    h.runner.tasks.reply(task.id, "hello");
    h.runner.tasks.reply(task.id, "/tea for two");
    await until(h.store, () => h.runner.tasks.get(task.id), (t) => t.state === "working");
    const session = await h.adapters["pi"]?.session();
    const prompt = session?.request.prompt;
    expect(prompt).toContain("/tea as the session wrote it");
    expect(prompt).toContain(`The skill "tea" (SKILL.md at ${file}) follows.\n\nfor two`);
    // And one sent while the work runs.
    await h.runner.reply(task.id, "/tea now");
    await until(h.store, () => h.runner.tasks.get(task.id), (t) => t.messages.at(-1)?.delivered === true);
    expect(session?.messages).toEqual([`The skill "tea" (SKILL.md at ${file}) follows.\n\nnow`]);
  });

  test("its own tasks start with the bot's effort and skills", async () => {
    const h = await openHome();
    const given = skillFolder(h.root, "given");
    const made = await createBotInHome(h.ctx, { name: "Worker", agent: "claude", effort: "low", skillPaths: [given] });
    const task = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: `bot-${made.id}` },
      message: "work",
      rules: { checks: ["true"] },
    });
    await until(h.store, () => h.runner.tasks.get(task.id), (t) => t.state === "working");
    await h.adapters["claude"]?.session();
    expect(h.adapters["claude"]?.starts[0]).toMatchObject({ effort: "low", skills: [given] });
  });

  test("a bot with no effort and no skills sends none", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Plain", agent: "claude", skillPaths: [] });
    await say(h, made, "claude", "one");
    const start = h.adapters["claude"]?.starts[0];
    expect(start?.effort).toBeUndefined();
    expect(start?.skills).toBeUndefined();
  });

  test("a change of effort holds from the next message, and the session goes on", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Tuned", agent: "claude", effort: "low", model: "m1" });
    await say(h, made, "claude", "one");
    const changed = await changeBotInHome(h.ctx, made.id, { effort: "max", model: "m2" });
    await say(h, changed, "claude", "two");
    const claude = h.adapters["claude"];
    expect(claude?.starts).toHaveLength(1);
    expect(claude?.resumes).toHaveLength(1);
    expect(claude?.resumes[0]).toMatchObject({ sessionId: "fake-1", effort: "max", model: "m2" });
  });
});

describe("a project's task", () => {
  test("starts with no effort, no skills and the access it always had", async () => {
    const root = await tempRoot();
    makeProject(join(root, "p"), { checks: ["true"] });
    const w = openWorld({ root });
    closers.push(() => w.store.close());
    closers.push(() => w.runner.stop());
    w.open("plain");
    const session = await w.adapter.session();
    expect(session.request.effort).toBeUndefined();
    expect(session.request.skills).toBeUndefined();
    expect(session.request.access.level).toBeUndefined();
    expect(session.request.access.background).toBe(true);
  });
});

describe("a skills change", () => {
  test("starts a new session when the agent reads skills only at the start", async () => {
    const h = await openHome();
    expect(agentCapabilities("claude").skills).toBe(true);
    const made = await createBotInHome(h.ctx, { name: "Reader", agent: "claude" });
    await say(h, made, "claude", "one");
    const given = skillFolder(h.root, "given");
    const changed = await changeBotInHome(h.ctx, made.id, { skillPaths: [given] });
    await say(h, changed, "claude", "two");
    const claude = h.adapters["claude"];
    expect(claude?.resumes).toHaveLength(0);
    expect(claude?.starts).toHaveLength(2);
    expect(claude?.starts[1]?.skills).toEqual([given]);
  });

  test("a skill the bot's own folder gained starts a new session as well", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Learner", agent: "claude", skillPaths: [] });
    await say(h, made, "claude", "one");
    const own = ownSkill(made, "learned");
    await say(h, made, "claude", "two");
    expect(h.adapters["claude"]?.starts).toHaveLength(2);
    expect(h.adapters["claude"]?.starts[1]?.skills).toEqual([own]);
    await say(h, made, "claude", "three");
    expect(h.adapters["claude"]?.resumes).toHaveLength(1);
  });

  test("starts a new session for an agent that is told the list, with the changed folders", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Listener", agent: "codex", access: "full" });
    await say(h, made, "codex", "one");
    const given = skillFolder(h.root, "given");
    const changed = await changeBotInHome(h.ctx, made.id, { skillPaths: [given] });
    await say(h, changed, "codex", "two");
    expect(h.adapters["codex"]?.starts).toHaveLength(2);
    expect(h.adapters["codex"]?.starts[1]?.skills).toEqual([given]);
  });

  test("keeps the session of an agent that cannot take skills, and the log says so once", async () => {
    const h = await openHome(["radian"]);
    expect(agentCapabilities("radian").skills).toBe(false);
    const given = skillFolder(h.root, "given");
    const made = await createBotInHome(h.ctx, { name: "Deaf", agent: "radian", access: "full", skillPaths: [given] });
    await say(h, made, "radian", "one");
    const other = skillFolder(h.root, "other");
    const changed = await changeBotInHome(h.ctx, made.id, { skillPaths: [given, other] });
    await say(h, changed, "radian", "two");
    expect(h.adapters["radian"]?.resumes).toHaveLength(1);
    const lines = h.logged.filter((line) => line.includes("cannot take skills"));
    expect(lines).toEqual(["bot deaf: radian cannot take skills, so the skills of this bot are not used"]);
  });
});

/** The chat as an earlier version stored it: no record of what its session was started with. */
function forgetSessionStart(h: Home, chat: string, alsoSessionId = false): void {
  const stored = h.store.get(CHAT_OBJECT_TYPE, chat);
  if (stored === undefined) throw new Error("no chat");
  const { session: _session, sessionId: _id, ...data } = stored.data;
  const kept = alsoSessionId ? data : { ...data, ...(stored.data["sessionId"] === undefined ? {} : { sessionId: stored.data["sessionId"] }) };
  h.store.put(CHAT_OBJECT_TYPE, chat, kept, "chats:configure");
  expect(h.store.get(CHAT_OBJECT_TYPE, chat)?.data["session"]).toBeUndefined();
  if (alsoSessionId) expect(h.store.get(CHAT_OBJECT_TYPE, chat)?.data["sessionId"]).toBeUndefined();
}

describe("a chat stored without a session start", () => {
  test("goes on in its old session when nothing changed", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Old", agent: "claude", skillPaths: [] });
    await say(h, made, "claude", "one");
    forgetSessionStart(h, `bot-${made.id}`);
    await say(h, made, "claude", "two");
    expect(h.adapters["claude"]?.starts).toHaveLength(1);
    expect(h.adapters["claude"]?.resumes).toHaveLength(1);
  });

  test("starts a new session, with the memory snapshot, when the agent changed", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Oldmover", agent: "claude" });
    mkdirSync(join(made.ownFolder, "memory"), { recursive: true });
    writeFileSync(join(made.ownFolder, "memory", "index.md"), "OLD_MEMORY_MARK\n");
    await say(h, made, "claude", "one");
    forgetSessionStart(h, `bot-${made.id}`);
    const changed = await changeBotInHome(h.ctx, made.id, { agent: "pi" });
    await say(h, changed, "pi", "two");
    expect(h.adapters["pi"]?.resumes).toHaveLength(0);
    expect(h.adapters["pi"]?.starts).toHaveLength(1);
    expect(h.adapters["pi"]?.starts[0]?.prompt).toContain("OLD_MEMORY_MARK");
  });

  test("with its session only in its messages, goes on when nothing changed and starts a new one when the agent changed", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Historic", agent: "claude", skillPaths: [] });
    await say(h, made, "claude", "one");
    forgetSessionStart(h, `bot-${made.id}`, true);
    await say(h, made, "claude", "two");
    expect(h.adapters["claude"]?.resumes).toHaveLength(1);
    expect(h.adapters["claude"]?.starts).toHaveLength(1);
    forgetSessionStart(h, `bot-${made.id}`, true);
    const changed = await changeBotInHome(h.ctx, made.id, { agent: "pi" });
    await say(h, changed, "pi", "three");
    expect(h.adapters["pi"]?.resumes).toHaveLength(0);
    expect(h.adapters["pi"]?.starts).toHaveLength(1);
    // The same for skills: a chat of history only, and a skill the chat never had.
    const other = await createBotInHome(h.ctx, { name: "Historic two", agent: "claude", skillPaths: [] });
    await say(h, other, "claude", "one");
    forgetSessionStart(h, `bot-${other.id}`, true);
    ownSkill(other, "later");
    await say(h, other, "claude", "two");
    expect(h.adapters["claude"]?.resumes).toHaveLength(1);
    expect(h.adapters["claude"]?.starts).toHaveLength(3);
  });

  test("starts a new session when the bot's skills differ from the none the chat had", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Oldskill", agent: "claude", skillPaths: [] });
    await say(h, made, "claude", "one");
    forgetSessionStart(h, `bot-${made.id}`);
    const own = ownSkill(made, "later");
    await say(h, made, "claude", "two");
    expect(h.adapters["claude"]?.resumes).toHaveLength(0);
    expect(h.adapters["claude"]?.starts).toHaveLength(2);
    expect(h.adapters["claude"]?.starts[1]?.skills).toEqual([own]);
  });
});

describe("a change of agent", () => {
  test("starts a new session on the new agent, with the memory snapshot as any new session has", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Mover", agent: "claude" });
    mkdirSync(join(made.ownFolder, "memory"), { recursive: true });
    writeFileSync(join(made.ownFolder, "memory", "index.md"), "MAIN_MEMORY_MARK\n");
    await say(h, made, "claude", "one");
    const changed = await changeBotInHome(h.ctx, made.id, { agent: "pi" });
    await say(h, changed, "pi", "two");
    expect(h.adapters["claude"]?.resumes).toHaveLength(0);
    expect(h.adapters["pi"]?.resumes).toHaveLength(0);
    expect(h.adapters["pi"]?.starts).toHaveLength(1);
    expect(h.adapters["pi"]?.starts[0]?.prompt).toContain("MAIN_MEMORY_MARK");
    expect(h.adapters["claude"]?.starts[0]?.prompt).toContain("MAIN_MEMORY_MARK");
  });
});

describe("the user manual", () => {
  test("a bot's chat is told to look it up, and a task of the bot, which has no tools for it, is not", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Helper", agent: "claude" });
    await say(h, made, "claude", "one");
    expect(h.adapters["claude"]?.starts[0]?.prompt).toContain("look it up with search_manual and read_manual");
    const task = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: `bot-${made.id}` },
      message: "work",
      rules: { checks: ["true"] },
    });
    await until(h.store, () => h.runner.tasks.get(task.id), (t) => t.state === "working");
    await h.adapters["claude"]?.session();
    expect(h.adapters["claude"]?.starts).toHaveLength(2);
    expect(h.adapters["claude"]?.starts[1]?.prompt).toContain("work");
    expect(h.adapters["claude"]?.starts[1]?.prompt).not.toContain("search_manual");
  });
});

describe("a bot's access level", () => {
  test("its chat and its tasks start with the level in its settings", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Careful", agent: "claude", access: "plan" });
    await say(h, made, "claude", "one");
    expect(h.adapters["claude"]?.starts[0]?.access.level).toBe("plan");
    const task = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: `bot-${made.id}` },
      message: "work",
      rules: { checks: ["true"] },
    });
    await until(h.store, () => h.runner.tasks.get(task.id), (t) => t.state === "working");
    await h.adapters["claude"]?.session();
    const request = h.adapters["claude"]?.starts[1];
    expect(request?.access.level).toBe("plan");
    expect(request?.access.background).toBe(true);
  });

  test("a change holds from the next message, not for a reply in progress", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Shifty", agent: "claude", access: "plan" });
    h.runner.chats.open({ id: `bot-${made.id}`, ...botChatInput(made) });
    await h.runner.chats.post(`bot-${made.id}`, { text: "one" });
    const reply = h.runner.chats.run(`bot-${made.id}`);
    const running = await h.adapters["claude"]?.session();
    await changeBotInHome(h.ctx, made.id, { access: "full" });
    expect(running?.request.access.level).toBe("plan");
    running?.text("ok");
    running?.end("done");
    await reply;
    expect((await h.runner.chats.get(`bot-${made.id}`))?.access.level).toBe("full");
    const next = await h.runner.chats.post(`bot-${made.id}`, { text: "two" });
    expect(next.text).toBe("two");
    const second = h.runner.chats.run(`bot-${made.id}`);
    const again = await h.adapters["claude"]?.session();
    expect(again?.request.access.level).toBe("full");
    again?.end("done");
    await second;
  });

  test("a task's next start gets the level the bot has by then", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Tasker", agent: "claude", access: "plan" });
    const task = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: `bot-${made.id}` },
      message: "work",
      rules: { checks: ["true"] },
    });
    await until(h.store, () => h.runner.tasks.get(task.id), (t) => t.state === "working");
    const first = await h.adapters["claude"]?.session();
    expect(first?.request.access.level).toBe("plan");
    first?.end("done");
    await until(h.store, () => h.runner.tasks.get(task.id), (t) => t.state !== "working");
    await changeBotInHome(h.ctx, made.id, { access: "full" });
    const second = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: `bot-${made.id}` },
      message: "more",
      rules: { checks: ["true"] },
    });
    await until(h.store, () => h.runner.tasks.get(second.id), (t) => t.state === "working");
    const later = await h.adapters["claude"]?.session();
    expect(later?.request.access.level).toBe("full");
  });
});

describe("the line about skills an agent cannot take", () => {
  test("counts the skills of the bot's own folder too, also one added later, once", async () => {
    const h = await openHome(["radian"]);
    const made = await createBotInHome(h.ctx, { name: "Quiet", agent: "radian", access: "full", skillPaths: [] });
    await say(h, made, "radian", "one");
    const mentions = (): string[] => h.logged.filter((line) => line.includes("cannot take skills"));
    expect(mentions()).toEqual([]);
    ownSkill(made, "later");
    await say(h, made, "radian", "two");
    expect(mentions()).toEqual(["bot quiet: radian cannot take skills, so the skills of this bot are not used"]);
    ownSkill(made, "another");
    await say(h, made, "radian", "three");
    expect(mentions()).toHaveLength(1);
  });
});

describe("a task that is already running", () => {
  test("gets the bot's new level and effort when its work starts again", async () => {
    const h = await openHome();
    const made = await createBotInHome(h.ctx, { name: "Longrun", agent: "claude", access: "plan", effort: "low" });
    const task = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: `bot-${made.id}` },
      message: "work",
      rules: { checks: ["false"] },
    });
    await until(h.store, () => h.runner.tasks.get(task.id), (t) => t.state === "working");
    const first = await h.adapters["claude"]?.session();
    expect(first?.request.access.level).toBe("plan");
    await changeBotInHome(h.ctx, made.id, { access: "full", effort: "max" });
    first?.end("done");
    const second = await h.adapters["claude"]?.session();
    expect(second?.request.access.level).toBe("full");
    expect(second?.request.effort).toBe("max");
  });
});

describe("a bot's skill and memory folders", () => {
  const LEVELS: readonly AccessLevel[] = ["plan", "edits", "full"];
  const bot = (access: AccessLevel, skillPath: string): Bot => ({
    id: "reader",
    name: "reader",
    folder: "/tmp/operad-bot-skills/reader",
    ownFolder: "/tmp/operad-bot-skills/reader",
    agent: "claude",
    access,
    skillPaths: [skillPath],
    createdAt: 0,
    updatedAt: 0,
  });

  for (const background of [false, true]) {
    for (const level of LEVELS) {
      test(`are read and never written at ${level}, ${background ? "in a task" : "in the chat"}`, () => {
        const given = "/tmp/operad-given-skills/pdf";
        const profile = botAccessProfile(bot(level, given), background);
        const verdict = (tool: string, input: Record<string, unknown>): string => {
          const found = match(profile, { tool, input, cwd: "/tmp/operad-bot-skills/reader" });
          return found.allow ? "allow" : found.ask === true ? "ask" : "deny";
        };
        for (const folder of ["/tmp/operad-bot-skills/reader/skills/mine", given, "/tmp/operad-bot-skills/reader/memory"]) {
          expect(verdict("read", { path: `${folder}/SKILL.md` })).toBe("allow");
          expect(verdict("bash", { command: `cat ${folder}/SKILL.md` })).toBe("allow");
          expect(verdict("write", { path: `${folder}/SKILL.md` })).toBe("deny");
          expect(verdict("edit", { path: `${folder}/SKILL.md` })).toBe("deny");
          expect(verdict("bash", { command: `rm ${folder}/SKILL.md` })).toBe("deny");
          expect(verdict("bash", { command: `echo x > ${folder}/new.md` })).toBe("deny");
          expect(verdict("bash", { command: `sed -i s/a/b/ ${folder}/SKILL.md` })).toBe("deny");
        }
        // The rest of the bot's folder is written as the level says.
        expect(verdict("write", { path: "/tmp/operad-bot-skills/reader/notes.md" })).not.toBe("deny");
      });
    }
  }
});

describe("a skill folder that is a symbolic link", () => {
  test("is read under both of its paths and written under neither", async () => {
    const root = await tempRoot();
    const real = skillFolder(root, "pdf");
    const link = join(root, "linked-pdf");
    symlinkSync(real, link);
    const bot: Bot = { id: "reader", name: "reader", folder: join(root, "reader"), ownFolder: join(root, "reader"), agent: "codex", access: "full", skillPaths: [link], createdAt: 0, updatedAt: 0 };
    const profile = botAccessProfile(bot, false);
    for (const folder of [link, realpathSync(real)]) {
      expect(match(profile, { tool: "read", input: { path: join(folder, "SKILL.md") }, cwd: bot.folder }).allow).toBe(true);
      expect(match(profile, { tool: "write", input: { path: join(folder, "SKILL.md") }, cwd: bot.folder }).allow).toBe(false);
    }
  });
});

describe("a bot's memory is kept safe when a session starts", () => {
  test("a damaged memory file is put back from its newest good backup before the session reads it, with a line in the log", async () => {
    const h = await openHome(["claude"]);
    const made = await createBotInHome(h.ctx, { name: "Keeper", agent: "claude" });
    const index = join(made.ownFolder, "memory", "index.md");
    mkdirSync(join(made.ownFolder, "memory"), { recursive: true });
    writeFileSync(index, "- likes oolong\n");
    backUpMemoryFile(h.home, made, "index.md");
    writeFileSync(index, new Uint8Array(100));
    await say(h, made, "claude", "hello");
    expect(readFileSync(index, "utf8")).toBe("- likes oolong\n");
    expect(h.adapters["claude"]?.starts[0]?.prompt).toContain("- likes oolong");
    const put = `bot ${made.id}: memory/index.md was damaged and is put back from the backup of`;
    expect(h.logged.some((line) => line.startsWith(put))).toBe(true);
    // The check after a round is told, so the server's own repair is not reported as a change.
    expect(h.repaired).toEqual([["index.md"]]);
  });
});
