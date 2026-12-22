import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  botsSettingsPath,
  changeBotInHome,
  createBotInHome,
  openBotDreaming,
  openBots,
  openRunner,
  openStore,
  readHomeBots,
  removeBotFromHome,
  type Bots,
  type Runner,
  type Store,
} from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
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
  readonly adapter: AwaitedAdapter;
  readonly logged: string[];
  /** Resolves at the next line that holds `text`. */
  readonly logLine: (text: string) => Promise<void>;
  /** The poll of the watch, as the clock moves. */
  readonly clock: ReturnType<typeof manualClock>;
  readonly write: (bots: Record<string, unknown>) => void;
}

async function openHome(bots: Record<string, unknown>): Promise<Home> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const path = botsSettingsPath(home);
  const write = (entries: Record<string, unknown>): void => {
    writeFileSync(path, JSON.stringify({ bots: entries }));
  };
  write(bots);
  const store = openStore({ path: join(root, "store.sqlite") });
  closers.push(() => store.close());
  const clock = manualClock();
  const opened = openBots({ store, home, clock: () => clock.now() });
  const read = await readHomeBots(home);
  if (!read.ok) throw new Error(read.message);
  for (const bot of read.bots) opened.apply({ ...bot });
  const logged: string[] = [];
  const waiting: { text: string; resolve: () => void }[] = [];
  const adapter = new AwaitedAdapter("fake");
  const runner = openRunner({
    store,
    home,
    projects: [],
    adapters: [adapter],
    bots: opened,
    agents: { agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } } },
    clock,
    watchOptions: { watch: () => () => undefined, pollMs: 60_000 },
    log: (line) => {
      logged.push(line);
      for (const wait of waiting.filter((item) => line.includes(item.text))) wait.resolve();
    },
  });
  closers.push(() => runner.stop());
  return {
    root,
    home,
    store,
    bots: opened,
    runner,
    adapter,
    logged,
    clock,
    write,
    logLine: (text) => new Promise((resolve) => waiting.push({ text, resolve })),
  };
}

const entry = (agent = "fake"): Record<string, unknown> => ({ agent });

describe("a bot taken out of bots.json by hand", () => {
  test("is taken out of the lists, as a removal through HTTP does; its chat stays", async () => {
    const h = await openHome({ keep: entry(), gone: entry() });
    h.runner.chats.open({ id: "bot-gone", agent: "fake", folder: join(h.root, "x") });
    const changed = h.logLine("settings changed");
    h.write({ keep: entry() });
    h.clock.advance(60_000);
    await changed;
    expect(h.bots.list().map((bot) => bot.id)).toEqual(["keep"]);
    expect(await h.runner.chats.get("bot-gone")).toBeDefined();
  });

  test("with a task that has not ended it stays, and the log says why", async () => {
    const h = await openHome({ keep: entry(), busy: entry() });
    h.runner.tasks.open({
      owner: { type: "bot", id: "busy" },
      opener: { type: "chat", id: "bot-busy" },
      message: "work",
      rules: { checks: ["true"] },
    });
    const changed = h.logLine("settings changed");
    h.write({ keep: entry() });
    h.clock.advance(60_000);
    await changed;
    expect(h.bots.find("busy")).toBeDefined();
    expect(h.logged.some((line) => line.includes('bot "busy" has a task that has not ended, so it stays'))).toBe(true);
  });

  test("its running reply is stopped", async () => {
    const h = await openHome({ gone: entry() });
    const folder = join(h.root, "x");
    mkdirSync(folder);
    h.runner.chats.open({ id: "bot-gone", agent: "fake", folder });
    await h.runner.chats.post("bot-gone", { text: "hello" });
    const reply = h.runner.chats.run("bot-gone");
    const session = await h.adapter.session();
    const changed = h.logLine("settings changed");
    h.write({});
    h.clock.advance(60_000);
    await changed;
    await reply;
    expect(session.stopped).toBe(true);
    expect(h.bots.find("gone")).toBeUndefined();
  });
});

describe("the switches of a bot in bots.json while the server runs", () => {
  const reload = async (h: Home, bots: Record<string, unknown>): Promise<void> => {
    const changed = h.logLine("settings changed");
    h.write(bots);
    h.clock.advance(60_000);
    await changed;
  };

  test("Dreaming and reflecting stay on when another field of the file changes, and go off only when the file says so", async () => {
    const h = await openHome({ ada: { ...entry(), dreaming: true, autoReview: true } });
    await reload(h, { ada: { ...entry(), dreaming: true, autoReview: true, model: "m2" } });
    expect(h.bots.find("ada")).toMatchObject({ model: "m2", dreaming: true, autoReview: true });
    await reload(h, { ada: { ...entry(), model: "m2" } });
    expect([h.bots.find("ada")?.dreaming, h.bots.find("ada")?.autoReview]).toEqual([undefined, undefined]);
  });

  test("Dreaming turned on in the file runs the next night without a restart", async () => {
    const h = await openHome({ ada: entry() });
    const own = h.bots.find("ada")?.ownFolder ?? "";
    writeFileSync(join(own, "memory", "index.md"), "- likes oolong\n- likes oolong tea\n");
    const evening = new Date(2026, 11, 20, 22, 0, 0).getTime();
    let now = evening;
    const dreaming = openBotDreaming({
      store: h.store,
      chats: h.runner.chats,
      home: h.home,
      bots: () => h.bots.list(),
      log: (line) => h.logged.push(line),
      clock: () => now,
      reviewing: () => false,
      canPropose: () => true,
    });
    dreaming.check();
    await reload(h, { ada: { ...entry(), dreaming: true } });
    dreaming.check();
    expect(dreaming.running("ada")).toBeUndefined();
    now = new Date(2026, 11, 21, 3, 30, 0).getTime();
    dreaming.check();
    const run = dreaming.running("ada");
    expect(run).toBeDefined();
    const session = await h.adapter.session();
    expect(session.request.prompt).toContain("This is Dreaming");
    session.end("done");
    await run;
  });
});

describe("the watch after our own write", () => {
  test("firing it after a POST, a PATCH and a DELETE changes nothing and logs nothing", async () => {
    const h = await openHome({});
    const ctx = { home: h.home, bots: h.bots, agentNames: ["fake"], effects: h.runner.botEffects, userHome: h.root };
    const afterWatch = async (): Promise<void> => {
      const seq = h.store.lastSeq();
      h.clock.advance(60_000);
      await h.runner.settled();
      expect(h.store.lastSeq()).toBe(seq);
      expect(h.logged.filter((line) => line.includes("settings changed"))).toEqual([]);
    };
    const made = await createBotInHome(ctx, { name: "Watched", agent: "fake", model: "m1" });
    await afterWatch();
    await changeBotInHome(ctx, made.id, { name: "Renamed", model: "m2" });
    await afterWatch();
    await removeBotFromHome(ctx, made.id);
    await afterWatch();
    expect(h.bots.list()).toEqual([]);
  });
});

describe("a change through HTTP takes effect at once", () => {
  test("a bot made without the watch has its task queue, and the file agrees with the lists", async () => {
    const h = await openHome({});
    const ctx = { home: h.home, bots: h.bots, agentNames: ["fake"], effects: h.runner.botEffects, userHome: h.root };
    const made = await createBotInHome(ctx, { name: "Fresh", agent: "fake", model: "m1" });
    // The clock has not moved: no watch has read the file.
    const task = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: `bot-${made.id}` },
      message: "work",
      rules: { checks: ["true"] },
    });
    expect(h.runner.tasks.modelOf(task)).toBe("m1");
    await changeBotInHome(ctx, made.id, { model: "m2" });
    const again = h.runner.tasks.open({
      owner: { type: "bot", id: made.id },
      opener: { type: "chat", id: `bot-${made.id}` },
      message: "more work",
      rules: { checks: ["true"] },
    });
    expect(h.runner.tasks.modelOf(again)).toBe("m2");
  });

  test("a change of agent, model or folder reaches the chat the bot already has, with the access of the bot's level", async () => {
    const h = await openHome({});
    const ctx = { home: h.home, bots: h.bots, agentNames: ["fake", "other"], effects: h.runner.botEffects, userHome: h.root };
    const made = await createBotInHome(ctx, { name: "Chatty", agent: "fake", model: "m1" });
    h.runner.chats.open({ id: "bot-chatty", agent: "fake", model: "m1", folder: made.folder });
    const before = await h.runner.chats.get("bot-chatty");
    await changeBotInHome(ctx, made.id, { model: "m2" });
    const after = await h.runner.chats.get("bot-chatty");
    expect(after).toMatchObject({ agent: "fake", model: "m2", folder: made.folder });
    expect(before?.access.level).toBeUndefined();
    expect(after?.access.level).toBe("edits");
    // A rename touches neither the chat nor its settings.
    const stamp = after?.updatedAt;
    await changeBotInHome(ctx, made.id, { name: "Chatty two" });
    expect((await h.runner.chats.get("bot-chatty"))?.updatedAt).toBe(stamp);
  });

  test("removing a bot stops the reply that is running, and a task that has not ended refuses it", async () => {
    const h = await openHome({ gone: entry() });
    const ctx = { home: h.home, bots: h.bots, agentNames: ["fake"], effects: h.runner.botEffects, userHome: h.root };
    const folder = join(h.root, "x");
    mkdirSync(folder);
    h.runner.chats.open({ id: "bot-gone", agent: "fake", folder });
    await h.runner.chats.post("bot-gone", { text: "hello" });
    const reply = h.runner.chats.run("bot-gone");
    const session = await h.adapter.session();
    const task = h.runner.tasks.open({
      owner: { type: "bot", id: "gone" },
      opener: { type: "chat", id: "bot-gone" },
      message: "work",
      rules: { checks: ["true"] },
    });
    await expect(removeBotFromHome(ctx, "gone")).rejects.toThrow('bot "gone" has a task that has not ended, so it stays');
    expect(session.stopped).toBe(false);
    h.runner.tasks.close(task.id);
    await removeBotFromHome(ctx, "gone");
    await reply;
    expect(session.stopped).toBe(true);
    expect(h.bots.find("gone")).toBeUndefined();
    expect(await h.runner.chats.get("bot-gone")).toBeDefined();
  });
});
