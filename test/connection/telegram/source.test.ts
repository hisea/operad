import { afterAll, describe, expect, test } from "bun:test";
import { cleanupTempRoots } from "../../support.ts";
import {
  TelegramSource,
  readOffset,
  writeBindings,
  type BotApi,
  type TelegramUpdate,
} from "../../../src/connection/telegram/index.ts";
import { FakeApi, createTelegramWorld, update } from "./support.ts";

afterAll(cleanupTempRoots);

const instant = async (): Promise<void> => undefined;

test("stop waits for the read in flight, so no old loop writes its offset after a new source", async () => {
  const w = await createTelegramWorld({ users: [42], bot: "default" });
  let release: ((updates: readonly TelegramUpdate[]) => void) | undefined;
  let opened: (() => void) | undefined;
  const called = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const api = {
    getUpdates: () =>
      new Promise<readonly TelegramUpdate[]>((resolve) => {
        release = resolve;
        opened?.();
      }),
  } as unknown as BotApi;
  const source = new TelegramSource({
    api,
    store: w.store,
    chats: w.chats,
    home: w.home,
    allowed: [42],
    defaultBot: "default",
    clock: () => 1_700_000_000_000,
    wait: instant,
  }).start();
  await called;
  let stopped = false;
  const stopping = source.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  release?.([]);
  await stopping;
  expect(stopped).toBe(true);
  w.close();
});

describe("reading updates", () => {
  test("a resent update writes no second message and advances the offset once", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [update(100, 42, 42, "hello")];
    const source = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
    });
    await source.poll();
    await w.adapter.session();
    await source.poll();
    expect(readOffset(w.home)).toBe(101);
    const chat = await w.chats.get("bot-default");
    expect(chat?.messages).toHaveLength(1);
    expect(w.adapter.sessions).toHaveLength(1);
    w.close();
  });

  test("a message records the Telegram chat it came in and who wrote it", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [update(100, 42, 42, "remember: tea")];
    const source = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
    });
    await source.poll();
    await w.adapter.session();
    const message = (await w.chats.get("bot-default"))?.messages[0];
    expect(message?.sender).toEqual({ type: "person", telegram: { chat: 42, from: 42 } });
    w.close();
  });

  test("an update that keeps failing is retried with growing capped waits and skipped with one line", async () => {
    const w = await createTelegramWorld({ users: [42, 43], bot: "default", withBot: null });
    w.bots.create({ name: "default", agent: "fake" });
    writeBindings(w.home, { "42": "missing", "43": "default" });
    const api = new FakeApi();
    const logged: string[] = [];
    const waits: number[] = [];
    api.updates = [update(101, 42, 42, "first"), update(102, 43, 43, "second")];
    const source = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42, 43],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      updateRetry: { attempts: 3, baseMs: 100, maxMs: 150 },
      wait: async (ms) => {
        waits.push(ms);
      },
      log: (line) => logged.push(line),
    });
    await source.poll();
    await w.adapter.session();
    expect(waits).toEqual([100, 150]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("update 101");
    expect(logged[0]).toContain("skipped after 3 failed tries");
    expect(logged[0]).toContain('there is no bot "missing"');
    expect(readOffset(w.home)).toBe(103);
    expect((await w.chats.get("bot-default"))?.messages.map((message) => message.text)).toEqual(["second"]);

    // The skipped update is not tried again after a restart or a repeated read.
    w.bots.create({ name: "missing", agent: "fake" });
    await source.poll();
    expect(waits).toEqual([100, 150]);
    expect(logged).toHaveLength(1);
    expect(w.adapter.sessions).toHaveLength(1);
    expect(await w.chats.get("bot-missing")).toBeUndefined();
    expect(readOffset(w.home)).toBe(103);
    w.close();
  });

  test("an update that fails once is retried after the wait and handled", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default", withBot: null });
    writeBindings(w.home, { "42": "missing" });
    const api = new FakeApi();
    const logged: string[] = [];
    const waits: number[] = [];
    api.updates = [update(101, 42, 42, "first")];
    const source = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42],
      defaultBot: "missing",
      clock: () => 1_700_000_000_000,
      updateRetry: { attempts: 3, baseMs: 100, maxMs: 150 },
      wait: async (ms) => {
        waits.push(ms);
        if (ms === 100) w.bots.create({ name: "missing", agent: "fake" });
      },
      log: (line) => logged.push(line),
    });
    await source.poll();
    await w.adapter.session();
    expect(waits).toEqual([100]);
    expect(logged).toEqual([]);
    expect(readOffset(w.home)).toBe(102);
    expect((await w.chats.get("bot-missing"))?.messages.map((message) => message.text)).toEqual(["first"]);
    w.close();
  });

  test("an allowed message accepts a chat id that is allowed even when the sender id differs", async () => {
    const w = await createTelegramWorld({ users: [555], bot: "default" });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "hello")];
    const source = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [555],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
    });
    await source.poll();
    await w.adapter.session();
    expect((await w.chats.get("bot-default"))?.messages[0]?.text).toBe("hello");
    w.close();
  });
});

describe("a message sent while a reply runs", () => {
  test("does not hold up the updates after it while the agent has not read it", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    const source = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
    });
    api.updates = [update(100, 42, 42, "start")];
    await source.poll();
    const session = await w.adapter.session();
    const asked = Promise.withResolvers<(taken: boolean) => void>();
    session.sendMessage = () =>
      new Promise<boolean>((resolve) => {
        asked.resolve(resolve);
      });
    api.updates = [update(101, 42, 42, "do not commit yet")];
    // The agent has not answered, and the read still ends and moves on.
    await source.poll();
    expect(readOffset(w.home)).toBe(102);
    (await asked.promise)(false);
    await source.settled();
    expect((await w.chats.get("bot-default"))?.messages.map((message) => message.text)).toEqual([
      "start",
      "do not commit yet",
    ]);
    session.end("done");
    const next = await w.adapter.session();
    next.end("done");
    w.close();
  });
});
