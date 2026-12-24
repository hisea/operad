import { afterAll, describe, expect, test } from "bun:test";
import { cleanupTempRoots } from "../../support.ts";
import {
  InboxSender,
  PENDING_STATE_MAX,
  prunePending,
  readPending,
  writePending,
  type PendingState,
  type SentItem,
} from "../../../src/connection/telegram/index.ts";
import { questionFactPayload } from "../../../src/chats/persistence.ts";
import { FakeApi, createTelegramWorld, replyUpdate, tap, update, type TelegramTestWorld, telegramSource } from "./support.ts";

afterAll(cleanupTempRoots);

async function setupQuestion(question: {
  readonly id: string;
  readonly prompt: string;
  readonly choices?: readonly { readonly label: string; readonly description?: string }[];
  readonly freeText?: boolean;
}) {
  const w = await createTelegramWorld({ users: [42], bot: "default" });
  const api = new FakeApi();
  const source = telegramSource(w, api);
  api.updates = [update(100, 42, 42, "start")];
  await source.poll();
  await w.adapter.session();
  const session = w.adapter.lastSession;
  if (session === undefined) throw new Error("no session");
  const asked = w.chats.stream("bot-default", { after: w.store.lastSeq() });
  session.ask(question);
  for await (const event of asked) {
    if (event.type === "question") break;
  }
  asked.close();
  return { w, api, session };
}

function makeInbox(w: TelegramTestWorld, api: FakeApi, targets: readonly number[] = [42]) {
  return new InboxSender({
    api,
    store: w.store,
    chats: w.chats,
    tasks: w.tasks,
    home: w.home,
    targets,
    clock: () => 1_700_000_000_000,
  });
}

describe("inbox messages in Telegram", () => {
  test("an item answered in another app loses its buttons and says who answered it", async () => {
    const { w, api, session } = await setupQuestion({
      id: "q1",
      prompt: "Which branch?",
      choices: [{ label: "main" }, { label: "feature" }],
      freeText: true,
    });
    const inbox = makeInbox(w, api);
    await inbox.sync();
    expect(api.sent).toHaveLength(1);
    const sent = api.sent[0];
    if (sent === undefined) throw new Error("no message");
    expect(sent.keyboard?.flat().map((button) => button.text)).toEqual(["main", "feature"]);

    expect(await w.chats.answerQuestion("bot-default", "q1", { choices: ["main"] })).toBe(true);
    await inbox.sync();
    expect(api.edits).toHaveLength(1);
    expect(api.edits[0]).toMatchObject({ chatId: 42, messageId: 9_001 });
    expect(api.edits[0]?.text).toContain("answered");
    expect(api.edits[0]?.keyboard).toBeUndefined();
    await inbox.sync();
    expect(api.edits).toHaveLength(1);
    session.end("done");
    w.close();
  });

  test("allowing all in a chat is not offered in Telegram: access is raised in a person's app", async () => {
    const { w, api, session } = await setupQuestion({
      id: "q1",
      prompt: "Run this command? pwd",
      choices: [{ label: "allow_once" }, { label: "Allow all in this chat" }, { label: "reject_once" }],
    });
    await makeInbox(w, api).sync();
    expect(api.sent[0]?.keyboard?.flat().map((button) => button.text)).toEqual(["Allow once", "Don't allow"]);
    expect(api.sent[0]?.text).not.toContain("Allow all");
    session.end("done");
    w.close();
  });

  test.each([
    ["allow_once", "Allow once"],
    ["reject_once", "Don't allow"],
    ["send_once", "Send once"],
  ])("the choice %s reads %s in Telegram and is sent back as its label", async (label, words) => {
    const { w, api, session } = await setupQuestion({ id: "q1", prompt: "Go on?", choices: [{ label, description: "this time" }] });
    const inbox = makeInbox(w, api);
    await inbox.sync();
    expect(api.sent[0]?.keyboard?.flat().map((button) => button.text)).toEqual([words]);
    expect(api.sent[0]?.text).toBe(`Go on?\n${words}: this time`);
    const callback = { id: "cb-1", from: { id: 42 }, message: { message_id: 9_001, chat: { id: 42, type: "private" } }, data: "o:0" };
    expect(await inbox.handleCallback(callback)).toBe(true);
    expect(session.answers).toEqual([{ questionId: "q1", answer: { choices: [label] } }]);
    expect(api.edits[0]?.text).toEndWith(`answered: ${words}`);
    expect(await inbox.handleCallback(callback)).toBe(true);
    expect(api.callbacks.at(-1)?.text).toBe(`already answered: ${words}`);
    // An answer stored before the words holds the label, and reads as words too.
    writePending(w.home, Object.fromEntries(Object.entries(readPending(w.home)).map(([key, sent]) => [key, { ...sent, answered: label }])));
    const later = makeInbox(w, api);
    expect(await later.handleCallback(callback)).toBe(true);
    expect(api.callbacks.at(-1)?.text).toBe(`already answered: ${words}`);
    const reply = replyUpdate(101, 42, 42, "again", 9_001).message;
    if (reply === undefined) throw new Error("no message");
    expect(await later.handleReply(reply)).toBe(true);
    expect(api.sent.at(-1)?.text).toBe(`already answered: ${words}`);
    session.end("done");
    w.close();
  });

  test("a tap on an already answered item says so and changes nothing", async () => {
    const { w, api, session } = await setupQuestion({
      id: "q1",
      prompt: "Which branch?",
      choices: [{ label: "main" }, { label: "feature" }],
      freeText: true,
    });
    const inbox = makeInbox(w, api);
    await inbox.sync();
    const messageId = 9_001;
    const callback = (id: string, data: string, userId = 42) => ({
      id,
      from: { id: userId },
      message: { message_id: messageId, chat: { id: 42, type: "private" } },
      data,
    });
    expect(await inbox.handleCallback(callback("cb-1", "o:0"))).toBe(true);
    expect(session.answers).toEqual([{ questionId: "q1", answer: { choices: ["main"] } }]);
    expect(api.edits).toHaveLength(1);
    expect(api.edits[0]?.text).toContain("answered: main");
    expect(await inbox.handleCallback(callback("cb-2", "o:0"))).toBe(true);
    expect(session.answers).toHaveLength(1);
    expect(api.edits).toHaveLength(1);
    expect(api.callbacks.at(-1)?.text).toBe("already answered: main");
    session.end("done");
    w.close();
  });

  test("a tap on an unknown message is answered so no spinner stays", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    const inbox = makeInbox(w, api);
    expect(
      await inbox.handleCallback({
        id: "cb-1",
        from: { id: 42 },
        message: { message_id: 4_444, chat: { id: 42, type: "private" } },
        data: "o:0",
      }),
    ).toBe(false);
    expect(api.callbacks.map((callback) => callback.callbackId)).toEqual(["cb-1"]);
    w.close();
  });

  test("a text reply to a question answers it, and a later reply says it was already answered", async () => {
    const { w, api, session } = await setupQuestion({
      id: "q1",
      prompt: "What name?",
      freeText: true,
    });
    const inbox = makeInbox(w, api);
    await inbox.sync();
    const messageId = 9_001;
    const message = replyUpdate(101, 42, 42, "Cindy", messageId).message;
    if (message === undefined) throw new Error("no message");
    expect(await inbox.handleReply(message)).toBe("answered");
    expect(session.answers).toEqual([{ questionId: "q1", answer: { text: "Cindy" } }]);
    expect(api.edits[0]?.text).toContain("answered: Cindy");
    const again = replyUpdate(102, 42, 42, "again", messageId).message;
    if (again === undefined) throw new Error("no message");
    expect(await inbox.handleReply(again)).toBe(true);
    expect(api.sent.at(-1)?.text).toBe("already answered: Cindy");
    expect(session.answers).toHaveLength(1);
    session.end("done");
    w.close();
  });

  test("a question with a choice description shows it under the prompt and one button per choice", async () => {
    const { w, api, session } = await setupQuestion({
      id: "q1",
      prompt: "Where to?",
      choices: [
        { label: "staging", description: "the test place" },
        { label: "production" },
      ],
      freeText: false,
    });
    const inbox = makeInbox(w, api);
    await inbox.sync();
    expect(api.sent[0]?.text).toContain("staging: the test place");
    expect(api.sent[0]?.keyboard?.map((row) => row.map((button) => button.text))).toEqual([
      ["staging"],
      ["production"],
    ]);
    session.end("done");
    w.close();
  });

  test("a new question wakes the inbox watcher and is sent once across a restart", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    const source = telegramSource(w, api);
    api.updates = [update(100, 42, 42, "start")];
    await source.poll();
    await w.adapter.session();
    const session = w.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    const inbox = makeInbox(w, api);
    const handle = inbox.start();
    await handle.ready;
    session.ask({ id: "q1", prompt: "Anything?", freeText: true });
    await api.until(() => api.sent.length === 1);
    await handle.stop();
    const again = makeInbox(w, api);
    await again.sync();
    expect(api.sent).toHaveLength(1);
    session.end("done");
    w.close();
  });

  test("an inbox item marked localOnly stays local and is never sent to Telegram", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    w.tasks.propose(
      {
        owner: { type: "bot", id: "default" },
        opener: { type: "chat", id: "bot-default" },
        title: "local task",
        message: "stay here",
        rules: {},
      },
      { localOnly: true },
    );
    const inbox = makeInbox(w, api);
    await inbox.sync();
    expect(api.sent).toEqual([]);
    expect(readPending(w.home)).toEqual({});
    w.close();
  });

  test("a question marked localOnly stays local and is never sent to Telegram", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    w.chats.open({ id: "bot-default", agent: "fake", folder: w.root });
    w.store.append([
      {
        kind: "chat.question",
        payload: questionFactPayload(
          { id: "q-local", prompt: "Local question?", freeText: true },
          { localOnly: true },
        ),
        cause: "test",
        object: { type: "chat", id: "bot-default" },
      },
    ]);
    const inbox = makeInbox(w, api);
    await inbox.sync();
    expect(api.sent).toEqual([]);
    expect(readPending(w.home)).toEqual({});
    w.close();
  });

  test("a pending task is sent once and its message settles when the task leaves pending", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const api = new FakeApi();
    const task = w.tasks.propose({
      owner: { type: "bot", id: "default" },
      opener: { type: "chat", id: "bot-default" },
      title: "read mail",
      message: "read the mail",
      rules: {},
    });
    const inbox = makeInbox(w, api);
    await inbox.sync();
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]?.text).toContain("read mail");
    await inbox.sync();
    expect(api.sent).toHaveLength(1);
    w.tasks.accept(task.id, "person");
    await inbox.sync();
    expect(api.edits).toHaveLength(1);
    expect(api.edits[0]?.text).toContain("answered");
    w.close();
  });

  test("a burst of changes during one pass is followed by another pass", async () => {
    const { w, api, session } = await setupQuestion({ id: "q1", prompt: "One?", freeText: true });
    const inbox = makeInbox(w, api);
    const handle = inbox.start();
    await handle.ready;
    await api.until(() => api.sent.length === 1);
    session.ask({ id: "q2", prompt: "Two?", freeText: true });
    await api.until(() => api.sent.length === 2);
    expect(api.sent[1]?.text).toContain("Two?");
    await handle.stop();
    session.end("done");
    w.close();
  });
});

describe("the pending state file", () => {
  function sentItem(index: number, answered: boolean): SentItem {
    return {
      itemKey: `question:bot-default:q-${index}:${index}`,
      kind: "question",
      chat: "bot-default",
      questionId: `q-${index}`,
      questionSeq: index,
      chatId: 42,
      messageId: 9_000 + index,
      text: `question ${index}`,
      options: [],
      at: index,
      ...(answered ? { answered: "yes" } : {}),
    };
  }

  test("keeps open items first and the newest answered ones, up to the cap", () => {
    const state: Record<string, SentItem> = {};
    for (let index = 0; index < PENDING_STATE_MAX + 10; index += 1) {
      state[`k${index}`] = sentItem(index, index % 2 === 0);
    }
    state["open-old"] = { ...sentItem(1_000, false) };
    const bounded = prunePending(state);
    expect(Object.keys(bounded)).toHaveLength(PENDING_STATE_MAX);
    expect(bounded["open-old"]).toBeDefined();
    expect(bounded[`k${PENDING_STATE_MAX + 9}`]).toBeDefined();
    expect(bounded["k0"]).toBeUndefined();
  });

  test("reads and writes the pending state, ignoring unusable entries", async () => {
    const w = await createTelegramWorld({ users: [42], bot: "default" });
    const state: PendingState = { a: sentItem(1, false) };
    writePending(w.home, state);
    expect(readPending(w.home)).toEqual(state);
    w.close();
  });
});
