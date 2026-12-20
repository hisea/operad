import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots } from "../../support.ts";
import { botOfChat } from "../../../src/bots/index.ts";
import {
  BotApiError,
  ReplySender,
  TelegramSource,
  readBindings,
  readTopicName,
  writeBindings,
  type TelegramUpdate,
} from "../../../src/connection/telegram/index.ts";
import { FakeApi, createTelegramWorld, update, type TelegramTestWorld } from "./support.ts";

afterAll(cleanupTempRoots);

const instant = async (): Promise<void> => undefined;
const CLOCK = (): number => 1_700_000_000_000;

/** One message in a topic of the private chat `chatId`; `extra` adds a service field. */
function inTopic(
  updateId: number,
  userId: number,
  chatId: number,
  thread: number,
  text: string | undefined,
  extra: Record<string, unknown> = {},
): TelegramUpdate {
  const base = update(updateId, userId, chatId, text ?? "");
  if (base.message === undefined) return base;
  const { text: _text, ...rest } = base.message;
  return {
    ...base,
    message: {
      ...rest,
      ...(text === undefined ? {} : { text }),
      message_thread_id: thread,
      is_topic_message: true,
      ...extra,
    },
  };
}

function source(w: TelegramTestWorld, api: FakeApi, log: (line: string) => void = () => undefined): TelegramSource {
  return new TelegramSource({
    api,
    store: w.store,
    chats: w.chats,
    home: w.home,
    allowed: [42],
    defaultBot: "default",
    clock: CLOCK,
    wait: instant,
    log,
  });
}

function sender(w: TelegramTestWorld, api: FakeApi, log: (line: string) => void = () => undefined): ReplySender {
  return new ReplySender({
    api,
    store: w.store,
    chats: w.chats,
    home: w.home,
    clock: CLOCK,
    wait: instant,
    retry: { attempts: 3, baseMs: 1, maxMs: 1 },
    log,
  });
}

let counter = 0;
function reply(w: TelegramTestWorld, chat: string, text: string, attachments: readonly { path: string; name: string; type: string; size: number }[] = []): void {
  counter += 1;
  w.store.append([
    {
      kind: "chat.message",
      payload: { id: `m-topic-${counter}`, role: "agent", text, attachments: attachments.map((file) => ({ ...file })) },
      cause: "test",
      object: { type: "chat", id: chat },
    },
  ]);
}

/** The ids of the chats a message in each topic opened, in the order given. */
async function topicChats(w: TelegramTestWorld): Promise<readonly string[]> {
  return (await w.chats.list()).map((chat) => chat.id).filter((id) => id !== "bot-default");
}

describe("topics", () => {
  test("two topics get two chats of their own and each reply goes to its own thread", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [
      inTopic(100, 42, 555, 7, "first topic"),
      inTopic(101, 42, 555, 8, "second topic"),
      inTopic(102, 42, 555, 7, "first topic again"),
    ];
    await source(w, api).poll();
    const chats = await topicChats(w);
    expect(chats).toHaveLength(2);
    const [first, second] = chats;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    // The messages after the first in a topic go to the same chat.
    const sevenId = chats.find((id) => id.endsWith("-555-7")) ?? "";
    const eightId = chats.find((id) => id.endsWith("-555-8")) ?? "";
    expect((await w.chats.get(sevenId))?.messages.map((message) => message.text)).toEqual([
      "first topic",
      "first topic again",
    ]);
    expect((await w.chats.get(eightId))?.messages.map((message) => message.text)).toEqual(["second topic"]);
    // The user's own chat opened nothing.
    expect(await w.chats.get("bot-default")).toBeUndefined();
    expect(readBindings(w.home)).toEqual({ "555:7": "default", "555:8": "default" });
    // The reaction names each message.
    expect(api.reactions.map((reaction) => reaction.messageId)).toEqual([100, 101, 102]);

    reply(w, sevenId, "answer seven");
    reply(w, eightId, "answer eight");
    const file = join(w.root, "report.txt");
    writeFileSync(file, "data");
    reply(w, eightId, "", [{ path: file, name: "report.txt", type: "text/plain", size: 4 }]);
    await sender(w, api).sweepAll();
    const texts = api.sent.map((request) => [request.text, request.messageThreadId, request.chatId]);
    expect(texts).toContainEqual(["answer seven", 7, 555]);
    expect(texts).toContainEqual(["answer eight", 8, 555]);
    expect(api.sent).toHaveLength(2);
    expect(api.sentFiles).toHaveLength(1);
    expect(api.sentFiles[0]?.request).toMatchObject({ chatId: 555, messageThreadId: 8 });
    w.close();
  });

  test("the main chat keeps its chat, its reply without a thread, and a binding made before topics", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    writeBindings(w.home, { "555": "default" });
    const api = new FakeApi();
    api.updates = [update(100, 42, 555, "in the main chat"), inTopic(101, 42, 555, 7, "in a topic")];
    await source(w, api).poll();
    const main = await w.chats.get("bot-default");
    expect(main?.messages.map((message) => message.text)).toEqual(["in the main chat"]);
    expect(await topicChats(w)).toHaveLength(1);
    expect(readBindings(w.home)["555"]).toBe("default");

    reply(w, "bot-default", "main answer");
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]).toMatchObject({ chatId: 555, text: "main answer" });
    expect(api.sent[0]?.messageThreadId).toBeUndefined();
    w.close();
  });

  test("a topic Telegram reports gone is logged once and its binding dropped; nothing goes to the main chat", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    writeBindings(w.home, { "555": "default" });
    const api = new FakeApi();
    api.updates = [inTopic(100, 42, 555, 7, "alive"), inTopic(101, 42, 555, 8, "other")];
    await source(w, api).poll();
    const gone = (await topicChats(w)).find((id) => id.endsWith("-555-7")) ?? "";
    const other = (await topicChats(w)).find((id) => id.endsWith("-555-8")) ?? "";
    api.beforeSend = (request) => {
      if (request.messageThreadId === 7) {
        throw new BotApiError("Bad Request: message thread not found", { retryable: false, status: 400 });
      }
    };
    const lines: string[] = [];
    reply(w, gone, "one");
    reply(w, gone, "two");
    reply(w, other, "for the other topic");
    const running = sender(w, api, (line) => lines.push(line));
    await running.sweepAll();
    await running.sweepChat(gone);

    expect(lines.filter((line) => line.includes("is gone"))).toHaveLength(1);
    expect(readBindings(w.home)["555:7"]).toBeUndefined();
    expect(readBindings(w.home)["555:8"]).toBe("default");
    expect(readBindings(w.home)["555"]).toBe("default");
    // Nothing was sent to the main chat or without a thread instead.
    expect(api.sent.map((request) => [request.messageThreadId, request.text])).toEqual([
      [8, "for the other topic"],
    ]);
    // The operad chat stays open and still holds its replies.
    expect((await w.chats.get(gone))?.messages.length).toBeGreaterThan(0);
    w.close();
  });

  test("a gone topic found while telling about a file is logged once and sends nothing to the main chat", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [inTopic(100, 42, 555, 7, "hello")];
    const lines: string[] = [];
    api.beforeReaction = () => {
      throw new BotApiError("Bad Request: message thread not found", { retryable: false, status: 400 });
    };
    await source(w, api, (line) => lines.push(line)).poll();
    expect(lines.filter((line) => line.includes("is gone"))).toHaveLength(1);
    expect(readBindings(w.home)["555:7"]).toBeUndefined();
    expect(api.sent).toHaveLength(0);
    w.close();
  });

  test("a topic's name is kept from its created and edited messages; service messages start no reply and open no chat", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [
      inTopic(100, 42, 555, 7, undefined, { forum_topic_created: { name: "Ideas" } }),
      inTopic(101, 42, 555, 8, undefined, { forum_topic_created: { name: "Not listed" } }),
      inTopic(102, 42, 555, 9, undefined, { forum_topic_closed: {} }),
      inTopic(103, 42, 555, 9, undefined, { forum_topic_reopened: {} }),
    ];
    // The second topic is made by someone who is not listed.
    const stranger = api.updates[1];
    if (stranger?.message !== undefined) {
      api.updates = [
        ...api.updates.slice(0, 1),
        { ...stranger, message: { ...stranger.message, from: { id: 99 } } },
        ...api.updates.slice(2),
      ];
    }
    await source(w, api).poll();
    expect(readTopicName(w.home, 555, 7)).toBe("Ideas");
    expect(readTopicName(w.home, 555, 8)).toBeUndefined();
    expect(await w.chats.list()).toHaveLength(0);
    expect(api.sent).toHaveLength(0);
    expect(api.reactions).toHaveLength(0);
    expect(readBindings(w.home)).toEqual({});

    api.updates = [inTopic(104, 42, 555, 7, undefined, { forum_topic_edited: { name: "Plans" } })];
    await source(w, api).poll();
    expect(readTopicName(w.home, 555, 7)).toBe("Plans");
    // An edit that gives no name keeps the name.
    api.updates = [inTopic(105, 42, 555, 7, undefined, { forum_topic_edited: {} })];
    await source(w, api).poll();
    expect(readTopicName(w.home, 555, 7)).toBe("Plans");
    w.close();
  });

  test("a topic's chat belongs to the bot it was opened on, as the bot's own chat does", () => {
    expect(botOfChat("bot-default")).toBe("default");
    expect(botOfChat("bot-my_bot-2.telegram-555-7")).toBe("my_bot-2");
    expect(botOfChat("task-1")).toBeUndefined();
    expect(botOfChat("bot-")).toBeUndefined();
  });

  test("a restart keeps the bindings: later messages go to the same topic chat and a sent reply is not sent again", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [inTopic(100, 42, 555, 7, "before")];
    await source(w, api).poll();
    const chat = (await topicChats(w))[0] ?? "";
    reply(w, chat, "answer");
    await sender(w, api).sweepAll();
    expect(api.sent).toHaveLength(1);

    // A new source and sender over the same home, as after a restart.
    const again = new FakeApi();
    again.updates = [inTopic(101, 42, 555, 7, "after")];
    await source(w, again).poll();
    expect(await topicChats(w)).toEqual([chat]);
    expect((await w.chats.get(chat))?.messages.map((message) => message.text)).toEqual(["before", "answer", "after"]);
    await sender(w, again).sweepAll();
    expect(again.sent).toHaveLength(0);
    reply(w, chat, "later");
    await sender(w, again).sweepAll();
    expect(again.sent.map((request) => [request.text, request.messageThreadId])).toEqual([["later", 7]]);
    w.close();
  });
});
