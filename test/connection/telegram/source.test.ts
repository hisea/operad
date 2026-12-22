import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore } from "../../../src/index.ts";
import { cleanupTempRoots, waitForFile } from "../../support.ts";
import {
  TelegramSource,
  readOffset,
  wasHandled,
  writeBindings,
  type BotApi,
  type TelegramUpdate,
} from "../../../src/connection/telegram/index.ts";
import { FakeApi, createTelegramWorld, openTelegramChats, update } from "./support.ts";
import { AwaitedAdapter } from "../../fixtures/runner-world.ts";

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

describe("a bot's chat whose chosen agent is gone", () => {
  test("answers the person with the refusal, stores nothing, and does not read the update again", async () => {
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
    (await w.adapter.session()).end("done");
    await w.chats.run("bot-default");
    const codex = new AwaitedAdapter("codex");
    w.chats.setAdapters([w.adapter, codex]);
    await w.chats.choose("bot-default", { agent: "codex" });
    w.chats.setAdapters([w.adapter]);
    const before = (await w.chats.get("bot-default"))?.messages.length;

    api.updates = [update(101, 42, 42, "are you there?")];
    await source.poll();
    await source.poll();

    expect(api.sent.map((message) => message.text)).toEqual(["codex is not installed on this computer."]);
    expect((await w.chats.get("bot-default"))?.messages).toHaveLength(before ?? -1);
    expect(readOffset(w.home)).toBe(102);
    expect(w.adapter.sessions).toHaveLength(1);
    w.close();
  });
});

describe("a message sent while a reply runs", () => {
  /** A world whose first message has a reply running. */
  async function replying() {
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
    return { w, api, source, session };
  }

  const texts = async (w: Awaited<ReturnType<typeof createTelegramWorld>>) =>
    (await w.chats.get("bot-default"))?.messages.map((message) => message.text);

  test("is stored before its update is handled, and the read does not wait for the agent", async () => {
    const { w, api, source, session } = await replying();
    const asked = Promise.withResolvers<(taken: boolean) => void>();
    session.sendMessage = () =>
      new Promise<boolean>((resolve) => {
        asked.resolve(resolve);
      });
    api.updates = [update(101, 42, 42, "do not commit yet")];
    // The agent has not answered, and the read still ends and moves on.
    await source.poll();
    expect(readOffset(w.home)).toBe(102);
    expect(await texts(w)).toEqual(["start", "do not commit yet"]);
    (await asked.promise)(false);
    // Not taken: the next round answers it.
    session.end("done");
    const next = await w.adapter.session();
    expect(next.request.prompt).toContain("do not commit yet");
    next.end("done");
    await w.chats.run("bot-default");
    w.close();
  });

  test("that the agent took is not answered by a second round", async () => {
    const { w, api, source, session } = await replying();
    api.updates = [update(101, 42, 42, "do not commit yet")];
    await source.poll();
    session.end("done");
    await w.chats.run("bot-default");
    expect(session.messages).toHaveLength(1);
    expect(w.adapter.sessions).toHaveLength(1);
    const messages = (await w.chats.get("bot-default"))?.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual(["person", "person", "agent"]);
    expect(messages.at(-1)?.replyTo).toHaveLength(2);
    w.close();
  });

  test("leaves its update unhandled while it cannot be stored", async () => {
    const { w, api, source, session } = await replying();
    const post = w.chats.post.bind(w.chats);
    const offsets: number[] = [];
    w.chats.post = async (...args) => {
      offsets.push(readOffset(w.home));
      if (offsets.length < 3) throw new Error("the disk is full");
      return await post(...args);
    };
    api.updates = [update(101, 42, 42, "do not commit yet")];
    await source.poll();
    expect(offsets).toEqual([101, 101, 101]);
    expect(await texts(w)).toEqual(["start", "do not commit yet"]);
    session.end("done");
    await w.chats.run("bot-default");
    w.close();
  });

  test("is in the chat once and answered after the server is killed before the agent took it", async () => {
    const initial = await createTelegramWorld({ users: [42], bot: "default" });
    initial.close();
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "../../fixtures/telegram-kill-child.ts"), initial.root],
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    });
    try {
      await waitForFile(join(initial.root, "taken-update"));
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
    const store = openStore({ path: join(initial.root, "store.sqlite"), clock: () => 1_700_000_000_000 });
    const { adapter, chats } = openTelegramChats(store, initial.home);
    expect(readOffset(initial.home)).toBe(102);
    // Telegram does not send the handled updates again.
    const api = new FakeApi();
    const read = Promise.withResolvers<readonly TelegramUpdate[]>();
    api.getUpdates = () => read.promise;
    const running = new TelegramSource({
      api,
      store,
      chats,
      home: initial.home,
      allowed: [42],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
    }).start();
    const session = await adapter.session();
    expect(session.request.prompt).toContain("do not commit yet");
    session.end("done");
    await chats.run("bot-default");
    const messages = (await chats.get("bot-default"))?.messages ?? [];
    const sent = messages.filter((message) => message.text === "do not commit yet");
    expect(sent).toHaveLength(1);
    expect(messages.filter((message) => message.role === "agent").at(-1)?.replyTo).toContain(sent[0]?.id ?? "");
    const stopping = running.stop();
    read.resolve([]);
    await stopping;
    store.close();
  });

  for (const kind of ["text", "media"] as const) {
    test(`has its update marked before any agent or reaction, as ${kind}`, async () => {
      const { w, api, source, session } = await replying();
      api.files.set("file-1", { path: "docs/notes.txt", bytes: new TextEncoder().encode("notes") });
      const seen: [string, boolean][] = [];
      const given = Promise.withResolvers<void>();
      session.sendMessage = async () => {
        seen.push(["running reply", wasHandled(w.home, "101")]);
        given.resolve();
        return true;
      };
      const run = w.chats.run.bind(w.chats);
      w.chats.run = (chatId) => {
        seen.push(["round", wasHandled(w.home, "101")]);
        return run(chatId);
      };
      api.beforeReaction = () => {
        seen.push(["reaction", wasHandled(w.home, "101")]);
      };
      const plain = update(101, 42, 42, "do not commit yet");
      if (plain.message === undefined) throw new Error("no message");
      const { text: said = "", ...bare } = plain.message;
      api.updates = [
        kind === "text"
          ? plain
          : { ...plain, message: { ...bare, caption: said, document: { file_id: "file-1", file_name: "notes.txt" } } },
      ];
      await source.poll();
      await given.promise;
      expect(seen.map(([what]) => what).toSorted()).toEqual(["reaction", "round", "running reply"]);
      expect(seen.map(([, marked]) => marked)).toEqual([true, true, true]);
      session.end("done");
      await w.chats.run("bot-default");
      w.close();
    });
  }
});
