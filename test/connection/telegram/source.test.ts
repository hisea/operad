import { afterAll, describe, expect, test } from "bun:test";
import { cleanupTempRoots, waitUntil } from "../../support.ts";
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
    await waitUntil(() => w.adapter.sessions.length === 1);
    await source.poll();
    expect(readOffset(w.home)).toBe(101);
    const chat = await w.chats.get("bot-default");
    expect(chat?.messages).toHaveLength(1);
    expect(w.adapter.sessions).toHaveLength(1);
    w.close();
  });

  test("an update that cannot be handled does not stop the later ones, and is retried", async () => {
    const w = await createTelegramWorld({ users: [42, 43], bot: "default", withBot: null });
    w.bots.create({ name: "default", agent: "fake" });
    writeBindings(w.home, { "42": "missing", "43": "default" });
    const api = new FakeApi();
    const logged: string[] = [];
    api.updates = [update(101, 42, 42, "first"), update(102, 43, 43, "second")];
    const source = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42, 43],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
      log: (line) => logged.push(line),
    });
    await source.poll();
    await waitUntil(() => w.adapter.sessions.length === 1);
    expect(logged.join("\n")).toContain("update 101");
    expect(logged.join("\n")).toContain('there is no bot "missing"');
    // Only the update before the failure is confirmed, so the failed one is read again.
    expect(readOffset(w.home)).toBe(0);
    expect((await w.chats.get("bot-default"))?.messages.map((message) => message.text)).toEqual(["second"]);

    w.bots.create({ name: "missing", agent: "fake" });
    await source.poll();
    await waitUntil(() => w.adapter.sessions.length === 2);
    expect((await w.chats.get("bot-missing"))?.messages.map((message) => message.text)).toEqual(["first"]);
    expect((await w.chats.get("bot-default"))?.messages.map((message) => message.text)).toEqual(["second"]);
    expect(readOffset(w.home)).toBe(103);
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
    await waitUntil(() => w.adapter.sessions.length === 1);
    expect((await w.chats.get("bot-default"))?.messages[0]?.text).toBe("hello");
    w.close();
  });
});
