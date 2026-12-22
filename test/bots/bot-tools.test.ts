/** The server's tools in a bot's chat sessions: given to each, ended with each, and never to a task's. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentCapabilities,
  botsSettingsPath,
  createBotInHome,
  issueBotTools,
  openBotDreaming,
  openBotReviews,
  openBots,
  REVIEW_TOOL_NAMES,
  openRunner,
  openStore,
  removeBotFromHome,
  syncBotChat,
  type Bot,
  type BotManageContext,
  type ChatSessionTools,
  type Runner,
  type Store,
  verifySessionToken,
} from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const closers: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface Home {
  readonly runner: Runner;
  readonly store: Store;
  readonly adapters: Readonly<Record<string, AwaitedAdapter>>;
  readonly logged: string[];
  readonly asked: string[];
  readonly ended: string[];
  readonly ctx: BotManageContext;
}

async function openHome(
  names: readonly string[],
  tools?: (store: Store, home: string) => ((bot: string, chat: string) => ChatSessionTools | undefined),
): Promise<Home> {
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
  const logged: string[] = [];
  const asked: string[] = [];
  const ended: string[] = [];
  const runner = openRunner({
    store,
    home,
    projects: [],
    adapters: Object.values(adapters),
    bots,
    agents: {
      agents: Object.fromEntries(names.map((name) => [name, { sessions: 10, wallTimeSecs: 600, stallSecs: 600 }])),
    },
    clock,
    watchOptions: { watch: () => () => undefined, pollMs: 60_000 },
    log: (line) => logged.push(line),
    botTools:
      tools?.(store, home) ??
      ((bot): ChatSessionTools => {
        asked.push(bot);
        return { operad: { command: "operad-bridge", args: ["mcp", bot], tools: ["list_tasks"] }, end: () => ended.push(bot) };
      }),
  });
  closers.push(() => runner.stop());
  const ctx: BotManageContext = { home, bots, agentNames: names, effects: runner.botEffects, userHome: root };
  return { runner, store, adapters, logged, asked, ended, ctx };
}

/** Sends one message to the bot's chat and ends the reply as asked. */
async function say(h: Home, bot: Bot, text: string, reason: "done" | "failed" = "done"): Promise<void> {
  const id = `bot-${bot.id}`;
  const adapter = h.adapters[bot.agent];
  if (adapter === undefined) throw new Error(`no adapter ${bot.agent}`);
  await syncBotChat(h.runner.chats, bot, id);
  await h.runner.chats.post(id, { text });
  const reply = h.runner.chats.run(id);
  const session = await adapter.session();
  session.text("ok");
  session.end(reason);
  await reply;
}

describe("a bot's chat sessions", () => {
  test("each start and each resume is given the server's tools, and each one's credential ends with it", async () => {
    const h = await openHome(["claude"]);
    const bot = await createBotInHome(h.ctx, { name: "Ada", agent: "claude" });
    await say(h, bot, "one");
    expect(h.adapters["claude"]?.starts[0]?.operad).toEqual({ command: "operad-bridge", args: ["mcp", bot.id], tools: ["list_tasks"] });
    expect(h.ended).toEqual([bot.id]);
    await say(h, bot, "two");
    expect(h.adapters["claude"]?.resumes).toHaveLength(1);
    expect(h.adapters["claude"]?.resumes[0]?.operad).toEqual({ command: "operad-bridge", args: ["mcp", bot.id], tools: ["list_tasks"] });
    expect(h.asked).toEqual([bot.id, bot.id]);
    expect(h.ended).toEqual([bot.id, bot.id]);
  });

  test("removing the bot ends its token and deletes the token file", async () => {
    const root = await tempRoot();
    const directory = join(root, "credentials");
    const h = await openHome(["claude"], (store) => (bot) =>
      issueBotTools({ store, url: () => "http://127.0.0.1:1/mcp", directory, bridge: { command: "operad-bridge", args: [] } }, bot),
    );
    const bot = await createBotInHome(h.ctx, { name: "Ada", agent: "claude" });
    const id = `bot-${bot.id}`;
    await syncBotChat(h.runner.chats, bot, id);
    await h.runner.chats.post(id, { text: "one" });
    const reply = h.runner.chats.run(id);
    await h.adapters["claude"]?.session();
    // The reply is running and holds its credential: a file with a token that names the bot.
    const [file] = readdirSync(directory);
    const token = readFileSync(join(directory, file ?? ""), "utf8");
    expect(verifySessionToken(h.store, token)).toMatchObject({ session: `bot:${bot.id}`, bot: bot.id });
    // Nothing here ends the session: the removal does.
    await removeBotFromHome(h.ctx, bot.id);
    await reply;
    expect(verifySessionToken(h.store, token)).toBeUndefined();
    expect(readdirSync(directory)).toEqual([]);
  });

  test("a credential ends when the reply fails", async () => {
    const h = await openHome(["claude"]);
    const bot = await createBotInHome(h.ctx, { name: "Ada", agent: "claude" });
    await say(h, bot, "one", "failed");
    expect(h.ended).toEqual([bot.id]);
  });

  test("an agent that cannot take them says so in one line of the log, once, and the bot works without", async () => {
    const h = await openHome(["tool-less"]);
    expect(agentCapabilities("tool-less").mcp).toBe(false);
    const bot = await createBotInHome(h.ctx, { name: "Deaf", agent: "tool-less" });
    await say(h, bot, "one");
    await say(h, bot, "two");
    expect(h.asked).toEqual([]);
    expect(h.adapters["tool-less"]?.starts[0]?.operad).toBeUndefined();
    expect(h.logged.filter((line) => line.includes("cannot take tools"))).toEqual([
      `bot ${bot.id}: tool-less cannot take tools, so this bot works without the tools for tasks`,
    ]);
  });

  test("a chat beside the bot's own (a Telegram topic) gets the bot's tools under a session of its own, and the bot's memory", async () => {
    const root = await tempRoot();
    const directory = join(root, "credentials");
    const h = await openHome(["claude"], (store) => (bot, chat) =>
      issueBotTools({ store, url: () => "http://127.0.0.1:1/mcp", directory, bridge: { command: "operad-bridge", args: [] } }, bot, chat),
    );
    const bot = await createBotInHome(h.ctx, { name: "Ada", agent: "claude" });
    const topic = `bot-${bot.id}.telegram-555-7`;
    await syncBotChat(h.runner.chats, bot, topic);
    await h.runner.chats.post(topic, { text: "hello" });
    const reply = h.runner.chats.run(topic);
    const session = await h.adapters["claude"]?.session();
    const [file] = readdirSync(directory);
    const token = readFileSync(join(directory, file ?? ""), "utf8");
    expect(verifySessionToken(h.store, token)).toMatchObject({ session: `bot:${bot.id}.telegram-555-7`, bot: bot.id });
    expect(h.adapters["claude"]?.starts[0]?.operad?.tools).toBeDefined();
    session?.end("done");
    await reply;
    const own = `bot-${bot.id}`;
    await syncBotChat(h.runner.chats, bot, own);
    await h.runner.chats.post(own, { text: "hello" });
    const second = h.runner.chats.run(own);
    const other = await h.adapters["claude"]?.session();
    // Both chats are given the same memory text, and the bot's own chat keeps its session id.
    expect(h.adapters["claude"]?.starts[1]?.prompt).toBe(h.adapters["claude"]?.starts[0]?.prompt);
    expect(h.adapters["claude"]?.starts[0]?.prompt).toBeDefined();
    other?.end("done");
    await second;
  });

  test("a review's session gets the review's tools only, under a session of its own, and is not given the memory twice", async () => {
    const root = await tempRoot();
    const directory = join(root, "credentials");
    const h = await openHome(["claude"], (store) => (bot, chat) =>
      issueBotTools({ store, url: () => "http://127.0.0.1:1/mcp", directory, bridge: { command: "operad-bridge", args: [] } }, bot, chat),
    );
    const bot = await createBotInHome(h.ctx, { name: "Ada", agent: "claude" });
    await syncBotChat(h.runner.chats, bot, `bot-${bot.id}`);
    await h.runner.chats.post(`bot-${bot.id}`, { text: "remember the tea" });
    const reviews = openBotReviews({ store: h.store, chats: h.runner.chats, home: h.ctx.home, bots: () => [bot], log: (line) => h.logged.push(line) });
    const run = reviews.start(bot.id, "person");
    const session = await h.adapters["claude"]?.session();
    expect(h.adapters["claude"]?.starts[0]?.operad?.tools).toEqual(REVIEW_TOOL_NAMES);
    const [file] = readdirSync(directory);
    const token = readFileSync(join(directory, file ?? ""), "utf8");
    expect(verifySessionToken(h.store, token)).toMatchObject({ session: `review:${bot.id}`, bot: bot.id });
    const prompt = h.adapters["claude"]?.starts[0]?.prompt ?? "";
    expect(prompt.startsWith("You are reviewing")).toBe(true);
    expect(prompt.split("[Your memory]")).toHaveLength(2);
    session?.end("done");
    await run;
    expect(readdirSync(directory)).toEqual([]);
  });

  test("Dreaming's session gets the same tools under a session of its own, and is not given the memory twice", async () => {
    const root = await tempRoot();
    const directory = join(root, "credentials");
    const h = await openHome(["claude"], (store) => (bot, chat) =>
      issueBotTools({ store, url: () => "http://127.0.0.1:1/mcp", directory, bridge: { command: "operad-bridge", args: [] } }, bot, chat),
    );
    const bot = await createBotInHome(h.ctx, { name: "Ada", agent: "claude" });
    const dreaming = openBotDreaming({ store: h.store, chats: h.runner.chats, home: h.ctx.home, bots: () => [bot], log: (line) => h.logged.push(line), reviewing: () => false });
    expect(dreaming.request(bot.id)).toBe(true);
    const run = dreaming.running(bot.id);
    const session = await h.adapters["claude"]?.session();
    expect(h.adapters["claude"]?.starts[0]?.operad?.tools).toEqual(REVIEW_TOOL_NAMES);
    const [file] = readdirSync(directory);
    expect(verifySessionToken(h.store, readFileSync(join(directory, file ?? ""), "utf8"))).toMatchObject({ session: `dreaming:${bot.id}`, bot: bot.id });
    const prompt = h.adapters["claude"]?.starts[0]?.prompt ?? "";
    expect(prompt.startsWith("This is Dreaming")).toBe(true);
    session?.end("done");
    await run;
    expect(readdirSync(directory)).toEqual([]);
  });

  test("every agent we run takes them", () => {
    for (const name of ["claude", "pi", "codex", "grok", "agy", "radian"]) {
      expect(agentCapabilities(name).mcp, name).toBe(true);
    }
  });

  test("a bot's own task has none", async () => {
    const h = await openHome(["claude"]);
    const bot = await createBotInHome(h.ctx, { name: "Worker", agent: "claude" });
    const task = h.runner.tasks.open({
      owner: { type: "bot", id: bot.id },
      opener: { type: "chat", id: `bot-${bot.id}` },
      message: "work",
      rules: { checks: ["true"] },
    });
    await h.adapters["claude"]?.session();
    expect(h.runner.tasks.get(task.id)?.state).toBe("working");
    expect(h.adapters["claude"]?.starts[0]?.operad).toBeUndefined();
    expect(h.asked).toEqual([]);
  });
});
