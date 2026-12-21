import { afterAll, describe, expect, test } from "bun:test";
import { API, schemaProblem } from "../../src/connection/api.ts";
import { readEvents, type ChangeEvent, type StreamEvent, type Topic } from "../../desktop/src/api/operad-api.ts";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { closeTopic, makeTopic, renameTopic } from "../../src/connection/topics.ts";
import type { ResourcesOptions } from "../../src/connection/resources.ts";
import {
  bindChat,
  readBindings,
  readTopicName,
  ReplySender,
  TelegramSource,
  telegramTopics,
  type TelegramUpdate,
} from "../../src/connection/telegram/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture, type HttpFixture } from "./http-support.ts";
import { FakeApi, createTelegramWorld, update, type TelegramTestWorld } from "./telegram/support.ts";

afterAll(cleanupTempRoots);

/** A message said in a chat at the store's present time. */
function said(f: { readonly store: HttpFixture["store"] }, chat: string, text: string, role: "person" | "agent" = "person"): void {
  said.count += 1;
  f.store.append([
    {
      kind: "chat.message",
      payload: { id: `m-said-${said.count}`, role, text, attachments: [] },
      cause: "test",
      object: { type: "chat", id: chat },
    },
  ]);
}
said.count = 0;

async function refusal(promise: Promise<unknown>): Promise<OperadApiError> {
  const error = await promise.catch((thrown: unknown) => thrown);
  if (!(error instanceof OperadApiError)) throw new Error("not refused");
  return error;
}

/** The change stream, each event checked against the description. */
async function followChanges(f: HttpFixture) {
  const abort = new AbortController();
  const events = readEvents<ChangeEvent>(await f.api.changeEvents(undefined, abort.signal));
  return {
    async next(): Promise<StreamEvent<ChangeEvent>> {
      const result = await events.next();
      if (result.done === true) throw new Error("the stream ended");
      expect(schemaProblem(API, { $ref: "#/components/schemas/ChangeEvent" }, result.value.data, "the event")).toBeUndefined();
      return result.value;
    },
    close: () => abort.abort(),
  };
}

describe("a bot's topics in the app", () => {
  test("made with and without a title, each a chat of the bot's own, listed the most recently used first", async () => {
    const f = await httpFixture();
    f.setChatNow(2_000);
    const notes = await f.api.makeTopic("helper", { title: "  Release notes " });
    f.setChatNow(3_000);
    const untitled = await f.api.makeTopic("helper");
    expect(notes).toEqual({ chat: "bot-helper.topic-1", bot: "helper", title: "Release notes", lastAt: 2_000, fromTelegram: false, closed: false });
    expect(untitled).toEqual({ chat: "bot-helper.topic-2", bot: "helper", lastAt: 3_000, fromTelegram: false, closed: false });
    // The newest first; the bot's own chat is not a topic.
    expect((await f.api.listTopics("helper")).topics.map((topic) => topic.chat)).toEqual(["bot-helper.topic-2", "bot-helper.topic-1"]);
    // A message in the older one makes it the most recently used, with its first line as the last line.
    f.setStoreNow(4_000);
    said(f, "bot-helper.topic-1", "what merged yesterday?\nand today");
    const listed = (await f.api.listTopics("helper")).topics;
    expect(listed.map((topic) => topic.chat)).toEqual(["bot-helper.topic-1", "bot-helper.topic-2"]);
    expect(listed[0]).toMatchObject({ lastLine: "what merged yesterday?", lastAt: 4_000 });
    // The topic's chat is the bot's: its kind, its owner, and the topic it is.
    const chat = await f.api.readChat("bot-helper.topic-1");
    expect(chat).toMatchObject({ kind: "bot", owner: "helper", topic: { title: "Release notes", fromTelegram: false } });
    expect((await f.api.readChat("bot-helper")).topic).toBeUndefined();
    expect((await refusal(f.api.listTopics("nobody"))).status).toBe(404);
    await f.stop();
  });

  test("renamed, closed and opened again; a bot's own chat and a chat of no bot refuse it", async () => {
    const f = await httpFixture();
    const made = await f.api.makeTopic("helper", { title: "Old" });
    expect(await f.api.renameTopic(made.chat, { title: "New name" })).toMatchObject({ title: "New name" });
    expect((await f.api.readChat(made.chat)).topic?.title).toBe("New name");
    expect((await refusal(f.api.renameTopic(made.chat, { title: "" }))).status).toBe(400);
    expect((await refusal(f.api.renameTopic(made.chat, { title: "   " }))).status).toBe(400);
    const closed = await f.api.closeTopic(made.chat);
    expect(closed.closed).toBe(true);
    // A closed topic is still listed, under closed, and keeps its title.
    expect((await f.api.listTopics("helper")).topics).toEqual([expect.objectContaining({ chat: made.chat, closed: true, title: "New name" }) as Topic]);
    expect((await f.api.closeTopic(made.chat)).closed).toBe(true);
    expect((await f.api.openTopic(made.chat)).closed).toBe(false);
    expect((await f.api.listTopics("helper")).topics[0]?.closed).toBe(false);
    expect((await refusal(f.api.renameTopic("bot-helper", { title: "x" }))).status).toBe(409);
    expect((await refusal(f.api.closeTopic("bot-helper"))).status).toBe(409);
    expect((await refusal(f.api.closeTopic("project-alpha"))).status).toBe(404);
    expect((await refusal(f.api.openTopic("bot-helper.topic-9"))).status).toBe(404);
    await f.stop();
  });

  test("the change stream names the bot when a topic is made, renamed, closed, opened again or used", async () => {
    const f = await httpFixture();
    const stream = await followChanges(f);
    const made = await f.api.makeTopic("helper", { title: "One" });
    expect((await stream.next()).data).toEqual({ type: "topics", bot: "helper" });
    await f.api.renameTopic(made.chat, { title: "Two" });
    expect((await stream.next()).data).toEqual({ type: "topics", bot: "helper" });
    await f.api.closeTopic(made.chat);
    expect((await stream.next()).data).toEqual({ type: "topics", bot: "helper" });
    await f.api.openTopic(made.chat);
    expect((await stream.next()).data).toEqual({ type: "topics", bot: "helper" });
    said(f, made.chat, "hello");
    expect((await stream.next()).data).toEqual({ type: "topics", bot: "helper" });
    // A message in the bot's own chat changes no topic: the next event is the one after it.
    said(f, "bot-helper", "in the main chat");
    said(f, made.chat, "again");
    const next = await stream.next();
    expect(next.data).toEqual({ type: "topics", bot: "helper" });
    stream.close();
    await f.stop();
  });
});

/** The parts of the server's resources a topic needs, on a Telegram test world. */
function resourcesOf(w: TelegramTestWorld, api: FakeApi, logged: string[]): ResourcesOptions {
  return {
    store: w.store,
    chats: w.chats,
    projects: [],
    bots: w.bots,
    home: w.home,
    agents: { agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } } },
    agentNames: ["fake"],
    readUsage: () => Promise.resolve([]),
    log: (line) => void logged.push(line),
    topics: telegramTopics({ api, home: w.home, clock: () => 1_700_000_000_000, log: (line) => void logged.push(line) }),
  };
}

/** One message in a topic of the private chat `chatId`. */
function inTopic(updateId: number, userId: number, chatId: number, thread: number, text: string): TelegramUpdate {
  const base = update(updateId, userId, chatId, text);
  if (base.message === undefined) return base;
  return { ...base, message: { ...base.message, message_thread_id: thread, is_topic_message: true } };
}

function source(w: TelegramTestWorld, api: FakeApi): TelegramSource {
  return new TelegramSource({
    api,
    store: w.store,
    chats: w.chats,
    home: w.home,
    allowed: [42],
    defaultBot: "default",
    clock: () => 1_700_000_000_000,
    wait: async () => undefined,
    log: () => undefined,
  });
}

function bot(w: TelegramTestWorld) {
  const found = w.bots.find("default");
  if (found === undefined) throw new Error("no bot");
  return found;
}

describe("a topic made in the app and Telegram", () => {
  test("with the bot's chat bound and topics on, the topic is made in Telegram and messages go both ways", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.hasTopicsEnabled = true;
    bindChat(w.home, 555, "default");
    const logged: string[] = [];
    const options = resourcesOf(w, api, logged);
    const made = await makeTopic(options, bot(w), "Release notes");
    expect(api.createdTopics).toEqual([{ chatId: 555, name: "Release notes" }]);
    expect(made).toMatchObject({ chat: "bot-default.telegram-555-500", title: "Release notes", fromTelegram: false, closed: false });
    expect(readBindings(w.home)).toMatchObject({ "555": "default", "555:500": "default" });
    expect(readTopicName(w.home, 555, 500)).toBe("Release notes");
    // A message in that Telegram topic goes into the app's topic.
    api.updates = [inTopic(100, 42, 555, 500, "from the phone")];
    await source(w, api).poll();
    expect((await w.chats.get(made.chat as string))?.messages.map((message) => message.text)).toEqual(["from the phone"]);
    // The bot's reply in it goes to the Telegram topic.
    said(w, made.chat as string, "the answer", "agent");
    await new ReplySender({ api, store: w.store, chats: w.chats, home: w.home, clock: () => 1_700_000_000_000, wait: async () => undefined, log: () => undefined }).sweepAll();
    expect(api.sent.map((sent) => [sent.text, sent.chatId, sent.messageThreadId])).toEqual([["the answer", 555, 500]]);
    // Renaming renames it in Telegram; closing stays in the app.
    await renameTopic(options, made.chat as string, "Notes");
    expect(api.editedTopics).toEqual([{ chatId: 555, threadId: 500, name: "Notes" }]);
    await closeTopic(options, made.chat as string, true);
    expect(api.createdTopics).toHaveLength(1);
    expect(api.editedTopics).toHaveLength(1);
    expect(logged).toEqual([]);
    w.close();
  });

  test("a topic without a title is named New topic in Telegram, and a message there opens a closed topic again", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.hasTopicsEnabled = true;
    bindChat(w.home, 555, "default");
    const options = resourcesOf(w, api, []);
    const made = await makeTopic(options, bot(w), undefined);
    expect(api.createdTopics).toEqual([{ chatId: 555, name: "New topic" }]);
    expect(made.title).toBeUndefined();
    await closeTopic(options, made.chat as string, true);
    expect((await w.chats.get(made.chat as string))?.closedAt).toBeDefined();
    api.updates = [inTopic(100, 42, 555, 500, "still here")];
    await source(w, api).poll();
    expect((await w.chats.get(made.chat as string))?.closedAt).toBeUndefined();
    w.close();
  });

  test("a topic that came from Telegram is renamed there too and says it came from Telegram", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    api.updates = [inTopic(100, 42, 555, 7, "first")];
    await source(w, api).poll();
    const options = resourcesOf(w, api, []);
    const renamed = await renameTopic(options, "bot-default.telegram-555-7", "Morning merges");
    expect(renamed).toMatchObject({ title: "Morning merges", fromTelegram: true });
    expect(api.editedTopics).toEqual([{ chatId: 555, threadId: 7, name: "Morning merges" }]);
    w.close();
  });

  test("with topics off, no bound chat, or a refusal, the topic is the app's only and nothing is said to the person", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    const logged: string[] = [];
    const options = resourcesOf(w, api, logged);
    // No Telegram chat is bound to the bot.
    api.hasTopicsEnabled = true;
    expect((await makeTopic(options, bot(w), "one")).chat).toBe("bot-default.topic-1");
    // Bound, but the bot has topics off (and an older Bot API that does not say).
    bindChat(w.home, 555, "default");
    api.hasTopicsEnabled = false;
    expect((await makeTopic(options, bot(w), "two")).chat).toBe("bot-default.topic-2");
    api.hasTopicsEnabled = undefined;
    expect((await makeTopic(options, bot(w), "three")).chat).toBe("bot-default.topic-3");
    expect(api.createdTopics).toEqual([]);
    expect(logged).toEqual([]);
    // Telegram refuses: the topic is made in the app, and the server's log says why.
    api.hasTopicsEnabled = true;
    api.refuseTopics = true;
    const refused = await makeTopic(options, bot(w), "four");
    expect(refused).toMatchObject({ chat: "bot-default.topic-4", title: "four", fromTelegram: false });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("the chat is not a forum");
    // Renaming an app-only topic asks nothing of Telegram.
    await renameTopic(options, "bot-default.topic-1", "renamed");
    expect(api.editedTopics).toEqual([]);
    w.close();
  });
});
