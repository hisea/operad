import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots, waitUntil } from "../../support.ts";
import {
  BotApiError,
  createBotApi,
  InboxSender,
  ReplySender,
  Secret,
  TelegramSource,
  readBotName,
  readPending,
  readTelegramToken,
  startTelegram,
  telegramStatus,
  writeTelegramToken,
} from "../../../src/index.ts";
import { FakeApi, createTelegramWorld, replyUpdate, tap, update } from "./support.ts";

afterAll(cleanupTempRoots);

const instant = async (): Promise<void> => undefined;

describe("a Telegram chat message and its reply", () => {
  test("an allowed chat message reaches the bound bot and its reply is sent back", async () => {
    const w = await createTelegramWorld({ users: [555], bot: "helper", withBot: "helper" });
    const api = new FakeApi();
    const log: string[] = [];
    const replies = new ReplySender({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      clock: () => 1_700_000_000_000,
      wait: instant,
      log: (line) => log.push(line),
    });
    const replyHandle = replies.start();
    await replyHandle.ready;
    try {
      api.updates = [update(100, 42, 555, "hello from telegram")];
      const source = new TelegramSource({
        api,
        store: w.store,
        chats: w.chats,
        home: w.home,
        allowed: [555],
        defaultBot: "helper",
        clock: () => 1_700_000_000_000,
        wait: instant,
        log: (line) => log.push(line),
      });
      await source.poll();
      await waitUntil(() => w.adapter.sessions.length === 1);
      const chat = await w.chats.get("bot-helper");
      expect(chat?.messages.map((message) => [message.role, message.text])).toEqual([["person", "hello from telegram"]]);
      const session = w.adapter.lastSession;
      if (session === undefined) throw new Error("no session");
      session.text("Hi **friend**");
      session.end("done");
      await waitUntil(() => api.sent.length === 1);
      expect(api.sent[0]).toMatchObject({
        chatId: 555,
        text: "Hi <b>friend</b>",
        parseMode: "HTML",
      });
      expect(await w.chats.get("bot-helper")).toMatchObject({
        messages: [
          { role: "person", text: "hello from telegram" },
          { role: "agent", text: "Hi **friend**" },
        ],
      });
      expect(log.join("\n")).not.toContain("test-token");
    } finally {
      await replyHandle.stop();
      w.close();
    }
  });

  test("a message from a chat that is not allowed is ignored", async () => {
    const w = await createTelegramWorld({ users: [555], bot: "default" });
    const api = new FakeApi();
    api.updates = [
      update(100, 77, 999, "stranger"),
      update(101, 42, 999, "stranger again", "group"),
    ];
    const source = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [555],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
      log: () => undefined,
    });
    await source.poll();
    expect(await w.chats.list()).toEqual([]);
    expect(w.adapter.sessions).toHaveLength(0);
    expect(api.sent).toHaveLength(0);
    expect(w.store.list("chat").objects).toHaveLength(0);
    w.close();
  });

  test("a forwarded message is dropped with no reply, by forward_origin or forward_date", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    const origin = update(100, 42, 42, "forwarded by origin");
    const dated = update(101, 42, 42, "forwarded by date");
    if (origin.message === undefined || dated.message === undefined) throw new Error("no message");
    api.updates = [
      { ...origin, message: { ...origin.message, forward_origin: { type: "user" } } },
      { ...dated, message: { ...dated.message, forward_date: 1_600_000_000 } },
    ];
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
    expect(await w.chats.list()).toEqual([]);
    expect(w.adapter.sessions).toHaveLength(0);
    expect(api.sent).toHaveLength(0);
    w.close();
  });

  test("a forwarded reply to an inbox question does not answer the waiting session", async () => {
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
    await waitUntil(() => w.adapter.sessions.length === 1);
    const session = w.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    const asked = w.chats.stream("bot-default", { after: w.store.lastSeq() });
    session.ask({ id: "q1", prompt: "What name?", freeText: true });
    for await (const event of asked) {
      if (event.type === "question") break;
    }
    asked.close();
    const inbox = new InboxSender({
      api,
      store: w.store,
      chats: w.chats,
      tasks: w.tasks,
      home: w.home,
      targets: [42],
      clock: () => 1_700_000_000_000,
    });
    const inboxHandle = inbox.start();
    await inboxHandle.ready;
    await waitUntil(() => api.sent.length === 1);
    const messageId = 9_000 + api.sent.length;
    const reply = replyUpdate(101, 42, 42, "third party", messageId);
    if (reply.message === undefined) throw new Error("no message");
    const answering = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
      pending: inbox,
    });
    api.updates = [{ ...reply, message: { ...reply.message, forward_origin: { type: "user" } } }];
    await answering.poll();
    expect(session.answers).toEqual([]);
    expect(api.sent).toHaveLength(1);
    expect(api.edits).toHaveLength(0);
    await inboxHandle.stop();
    session.end("done");
    w.close();
  });

  test("a message from a group is ignored even when the sender id is allowed", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [update(100, 42, 900, "group writes", "group")];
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
    expect(await w.chats.list()).toEqual([]);
    expect(api.sent).toHaveLength(0);
    w.close();
  });
});

describe("the inbox in Telegram", () => {
  test("an inbox question is sent with buttons and a button answer reaches the running session", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    const log: string[] = [];
    const source = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
      log: (line) => log.push(line),
    });
    api.updates = [update(100, 42, 42, "start")];
    await source.poll();
    await waitUntil(() => w.adapter.sessions.length === 1);
    const session = w.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    const asked = w.chats.stream("bot-default", { after: w.store.lastSeq() });
    session.ask({
      id: "q1",
      prompt: "Which branch?",
      choices: [{ label: "main" }, { label: "feature" }],
      freeText: true,
    });
    for await (const event of asked) {
      if (event.type === "question") break;
    }
    asked.close();
    const inbox = new InboxSender({
      api,
      store: w.store,
      chats: w.chats,
      tasks: w.tasks,
      home: w.home,
      targets: [42],
      clock: () => 1_700_000_000_000,
      log: (line) => log.push(line),
    });
    const inboxHandle = inbox.start();
    await inboxHandle.ready;
    await waitUntil(() => api.sent.length === 1);
    const card = api.sent[0];
    expect(card?.chatId).toBe(42);
    expect(card?.text).toContain("Which branch?");
    expect(card?.keyboard?.flat().map((button) => button.text)).toEqual(["main", "feature"]);
    const messageId = 9_000 + api.sent.length;
    const answering = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
      pending: inbox,
      log: (line) => log.push(line),
    });
    api.updates = [tap(101, 42, 42, messageId, "o:1")];
    await answering.poll();
    expect(session.answers).toEqual([
      { questionId: "q1", answer: { choices: ["feature"] } },
    ]);
    expect(api.edits[0]?.text).toContain("answered: feature");
    expect(api.edits[0]?.keyboard).toBeUndefined();
    expect(api.callbacks.map((callback) => callback.callbackId)).toEqual(["cb-101"]);
    // The answer is stored as the person's own, with no session relaying it.
    const ends = [];
    for await (const fact of w.store.read({ object: { type: "chat", id: "bot-default" } })) {
      if (fact.kind === "chat.question-end") ends.push(fact.payload);
    }
    expect(ends).toMatchObject([{ id: "q1", reason: "answered", answer: { choices: ["feature"] } }]);
    expect(JSON.stringify(ends)).not.toContain("relayedBy");
    await inboxHandle.stop();
    session.end("done");
    w.close();
  });

  test("a text reply to a question message answers the waiting session and is not sent to the bot", async () => {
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
    await waitUntil(() => w.adapter.sessions.length === 1);
    const session = w.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.ask({ id: "q2", prompt: "What name?", freeText: true });
    const inbox = new InboxSender({
      api,
      store: w.store,
      chats: w.chats,
      tasks: w.tasks,
      home: w.home,
      targets: [42],
      clock: () => 1_700_000_000_000,
    });
    const inboxHandle = inbox.start();
    await inboxHandle.ready;
    await waitUntil(() => api.sent.length === 1);
    const messageId = 9_000 + api.sent.length;
    const answering = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
      pending: inbox,
    });
    api.updates = [replyUpdate(101, 42, 42, "Cindy", messageId)];
    await answering.poll();
    expect(session.answers).toEqual([{ questionId: "q2", answer: { text: "Cindy" } }]);
    expect(api.edits[0]?.text).toContain("answered: Cindy");
    const chat = await w.chats.get("bot-default");
    expect(chat?.messages.map((message) => message.text)).toEqual(["start"]);
    await inboxHandle.stop();
    session.end("done");
    w.close();
  });

  test("a pending task in the inbox is sent to the owner's Telegram chat in one message", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    w.tasks.propose({
      owner: { type: "bot", id: "default" },
      opener: { type: "chat", id: "bot-default" },
      title: "read mail",
      message: "read the mail",
      rules: {},
    });
    const inbox = new InboxSender({
      api,
      store: w.store,
      chats: w.chats,
      tasks: w.tasks,
      home: w.home,
      targets: [42],
      clock: () => 1_700_000_000_000,
    });
    const handle = inbox.start();
    await handle.ready;
    await waitUntil(() => api.sent.length === 1);
    expect(api.sent[0]).toMatchObject({ chatId: 42 });
    expect(api.sent[0]?.text).toContain("read mail");
    expect(api.sent[0]?.text).toContain("pending");
    expect(api.sent[0]?.keyboard).toBeUndefined();
    expect(Object.keys(readPending(w.home))).toHaveLength(1);
    await handle.stop();
    w.close();
  });

  test("a button tap from a Telegram user who is not allowed changes nothing", async () => {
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
    await waitUntil(() => w.adapter.sessions.length === 1);
    const session = w.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    session.ask({ id: "q1", prompt: "Run?", choices: [{ label: "yes" }, { label: "no" }], freeText: false });
    const inbox = new InboxSender({
      api,
      store: w.store,
      chats: w.chats,
      tasks: w.tasks,
      home: w.home,
      targets: [42],
      clock: () => 1_700_000_000_000,
    });
    const handle = inbox.start();
    await handle.ready;
    await waitUntil(() => api.sent.length === 1);
    const messageId = 9_000 + api.sent.length;
    api.updates = [tap(101, 77, 42, messageId, "o:0")];
    const answering = new TelegramSource({
      api,
      store: w.store,
      chats: w.chats,
      home: w.home,
      allowed: [42],
      defaultBot: "default",
      clock: () => 1_700_000_000_000,
      wait: instant,
      pending: inbox,
    });
    await answering.poll();
    expect(session.answers).toEqual([]);
    expect(api.edits).toHaveLength(0);
    await handle.stop();
    session.end("done");
    w.close();
  });
});

describe("the Telegram token and the service", () => {
  test("the token lives in the home secret, never in the settings file, state or a log", async () => {
    const w = await createTelegramWorld({ users: [42], token: "test-token-not-real" });
    const token = await readTelegramToken(w.home);
    expect(token?.reveal()).toBe("test-token-not-real");
    expect(readFileSync(join(w.home, "telegram.json"), "utf8")).not.toContain("test-token-not-real");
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
    expect(JSON.stringify(w.store.list("chat").objects)).not.toContain("test-token-not-real");
    expect(readFileSync(join(w.home, "telegram", "state.json"), "utf8")).not.toContain("test-token-not-real");
    const failing = createBotApi({
      token: new Secret("test-token-not-real"),
      fetch: async () => {
        throw new Error("cannot reach https://api.telegram.org/bottest-token-not-real/getUpdates");
      },
    });
    const error = await failing.getUpdates({ offset: 0, timeoutSecs: 1 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain("test-token-not-real");
    expect(String(error)).toContain("[redacted]");
    w.close();
  });

  test("without a token the service is off and doctor says so without the token", async () => {
    const w = await createTelegramWorld({ users: [42], token: null });
    const api = new FakeApi();
    const handle = await startTelegram({
      home: w.home,
      store: w.store,
      chats: w.chats,
      tasks: w.tasks,
      api,
      clock: () => 1_700_000_000_000,
      wait: instant,
      log: () => undefined,
    });
    expect(handle.on).toBe(false);
    await handle.stop();
    const status = await telegramStatus(w.home);
    expect(status).toMatchObject({ ok: true, on: false, connected: false });
    expect(status.detail).toContain("off");
    expect(api.calls).toHaveLength(0);
    w.close();
  });

  test("with a token the service connects, reports connected, and doctor never shows the token", async () => {
    const w = await createTelegramWorld({ users: [42], token: "test-token-not-real" });
    const api = new FakeApi();
    api.updates = [];
    api.getUpdates = async (request) => {
      await new Promise<void>((resolve) => {
        if (request.signal?.aborted === true) resolve();
        else request.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return [];
    };
    const handle = await startTelegram({
      home: w.home,
      store: w.store,
      chats: w.chats,
      tasks: w.tasks,
      api,
      clock: () => 1_700_000_000_000,
      wait: instant,
      log: () => undefined,
    });
    expect(handle.on).toBe(true);
    expect(readBotName(w.home)).toBe("test_bot");
    const status = await telegramStatus(w.home);
    expect(status).toMatchObject({ ok: true, on: true, connected: true });
    expect(status.detail).toContain("test_bot");
    expect(status.detail).not.toContain("test-token-not-real");
    await handle.stop();
    w.close();
  });

  test("a refused token is logged without the token and doctor says on but not connected", async () => {
    const w = await createTelegramWorld({ users: [42], token: "test-token-not-real" });
    const logged: string[] = [];
    const base = createBotApi({
      token: new Secret("test-token-not-real"),
      fetch: async (url) => {
        if (String(url).endsWith("/getMe")) {
          return new Response(JSON.stringify({ ok: false, description: `bad ${String(url)}` }), { status: 401 });
        }
        return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
      },
    });
    const api = {
      ...base,
      getUpdates: async (request: Parameters<typeof base.getUpdates>[0]) => {
        await new Promise<void>((resolve) => {
          if (request.signal?.aborted === true) resolve();
          else request.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return [];
      },
    };
    const handle = await startTelegram({
      home: w.home,
      store: w.store,
      chats: w.chats,
      tasks: w.tasks,
      api,
      clock: () => 1_700_000_000_000,
      wait: instant,
      log: (line) => logged.push(line),
    });
    expect(logged.join("\n")).not.toContain("test-token-not-real");
    const status = await telegramStatus(w.home);
    expect(status).toMatchObject({ ok: false, on: true, connected: false });
    expect(status.detail).not.toContain("test-token-not-real");
    await handle.stop();
    w.close();
  });
});

describe("attachments from Telegram", () => {
  test("a photo is stored on the message to the bot and its caption is the text", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [
      {
        update_id: 100,
        message: {
          message_id: 100,
          date: 1_700_000_000,
          chat: { id: 42, type: "private" },
          from: { id: 42 },
          caption: "the photo",
          photo: [
            { file_id: "small", width: 90, height: 90, file_size: 10 },
            { file_id: "large", width: 800, height: 600, file_size: 1_000 },
          ],
        },
      },
    ];
    api.files.set("large", { path: "photos/large.jpg", bytes: new TextEncoder().encode("the larger photo") });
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
    const chat = await w.chats.get("bot-default");
    const message = chat?.messages[0];
    expect(message).toMatchObject({ role: "person", text: "the photo" });
    expect(message?.attachments).toHaveLength(1);
    const file = message?.attachments[0];
    if (file === undefined) throw new Error("no attachment");
    expect(file.name).toBe("large.jpg");
    expect(readFileSync(file.path, "utf8")).toBe("the larger photo");
    expect(api.getFileCalls.map((call) => call.fileId)).toEqual(["large"]);
    expect(api.reactions).toHaveLength(1);
    w.close();
  });
});
