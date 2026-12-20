/** A bot that has only a chat beside its own (a Telegram topic) and never its own `bot-<id>` chat: everything it does is answered in the chat it asked from. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPLY_CHOICE,
  createBot,
  createSessionToken,
  openBotFeeds,
  openBotFileGuard,
  openProposalQuestions,
  type Bot,
} from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, ok, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

const TOPIC = "bot-ada.telegram-555-7";
const OTHER = "bot-ada.telegram-555-8";

let open: Fixture | undefined;

afterEach(async () => {
  await open?.stop();
  open = undefined;
});

async function world(): Promise<{ f: Fixture; ada: Bot; token: string }> {
  const f = await fixture();
  open = f;
  const ada = createBot({ store: f.store, home: join(f.root, "home") }, { name: "ada", agent: "fake" });
  f.chats.open({ id: TOPIC, agent: "fake", folder: ada.folder });
  openProposalQuestions({ store: f.store, chats: f.chats, log: (line) => f.logged.push(line) });
  const token = createSessionToken(f.store, { session: "bot:ada.telegram-555-7", projects: [], bot: "ada" }).token;
  return { f, ada, token };
}

async function messagesReach(f: Fixture, chat: string, count: number): Promise<void> {
  let stop: (() => void) | undefined;
  const reached = new Promise<void>((resolve) => {
    const check = (): void => {
      void f.chats.get(chat).then((found) => {
        if ((found?.messages.length ?? 0) >= count) resolve();
      });
    };
    stop = f.store.watch(check);
    check();
  });
  try {
    await reached;
  } finally {
    stop?.();
  }
}

describe("a bot that has only a topic chat", () => {
  test("the answer to a memory proposal asked in the topic comes back to the topic", async () => {
    const { f, token } = await world();
    const receipt = await ok(f, "propose_memory_change", { files: [{ path: "topics/tea.md", content: "oolong\n" }] }, token);
    await f.chats.answerQuestion(TOPIC, String(receipt.proposal), { choices: [APPLY_CHOICE] });
    await messagesReach(f, TOPIC, 1);
    const texts = ((await f.chats.get(TOPIC))?.messages ?? []).map((message) => message.text);
    expect(texts).toContain("Applied: memory file topics/tea.md.");
    expect(await f.chats.get("bot-ada")).toBeUndefined();
  });

  test("the note of a change without a proposal in a task opened from the topic lands in the topic", async () => {
    const { f, ada, token } = await world();
    const guard = openBotFileGuard({ store: f.store, chats: f.chats, log: (line) => f.logged.push(line) });
    const id = String((await ok(f, "open_task", { title: "own", text: "look" }, token)).task);
    f.chats.open({ id, agent: "fake", folder: ada.folder });
    const say = (role: "person" | "agent", text: string): void => {
      f.store.append([
        {
          kind: "chat.message",
          payload: { id: "m-" + Math.random(), role, text, attachments: [] },
          cause: "test:message",
          object: { type: "chat", id },
        },
      ]);
    };
    say("person", "hello");
    mkdirSync(join(ada.ownFolder, "memory", "topics"), { recursive: true });
    writeFileSync(join(ada.ownFolder, "memory", "topics", "tea.md"), "oolong\n");
    say("agent", "done");
    const notes = ((await f.chats.get(TOPIC))?.messages ?? []).filter((message) => message.role === "note");
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain("memory/topics/tea.md");
    expect(await f.chats.get("bot-ada")).toBeUndefined();
    guard.close();
  });

  test("a proposal to change its memory asks the person in the topic", async () => {
    const { f, token } = await world();
    const receipt = await ok(f, "propose_memory_change", { files: [{ path: "topics/tea.md", content: "oolong\n" }] }, token);
    expect(receipt).toMatchObject({ asked: true, waits_for: "person" });
    expect((await f.chats.get(TOPIC))?.pending).toHaveLength(1);
    expect(await f.chats.get("bot-ada")).toBeUndefined();
  });

  test("a change to its memory without a proposal is said in the chat whose round made it", async () => {
    const { f, ada } = await world();
    f.chats.open({ id: OTHER, agent: "fake", folder: ada.folder });
    const guard = openBotFileGuard({ store: f.store, chats: f.chats, log: (line) => f.logged.push(line) });
    const say = (chat: string, role: "person" | "agent", text: string): void => {
      f.store.append([
        {
          kind: "chat.message",
          payload: { id: `m-${Math.random()}`, role, text, attachments: [] },
          cause: "test:message",
          object: { type: "chat", id: chat },
        },
      ]);
    };
    say(TOPIC, "person", "hello");
    mkdirSync(join(ada.ownFolder, "memory", "topics"), { recursive: true });
    writeFileSync(join(ada.ownFolder, "memory", "topics", "tea.md"), "oolong\n");
    say(TOPIC, "agent", "done");
    const notes = async (chat: string): Promise<string[]> =>
      ((await f.chats.get(chat))?.messages ?? []).filter((message) => message.role === "note").map((message) => message.text);
    expect(await notes(TOPIC)).toEqual(["Changed without a proposal: ada/memory/topics/tea.md."]);
    expect(await notes(OTHER)).toEqual([]);
    expect(await f.chats.get("bot-ada")).toBeUndefined();
    guard.close();
  });

  test("a bot-owned task opened by a chat opener naming the topic reports in that chat", async () => {
    const { f, ada } = await world();
    f.chats.open({ id: OTHER, agent: "fake", folder: ada.folder });
    const feeds = openBotFeeds({ store: f.store, chats: f.chats, served: [], tasks: f.home, log: (line) => f.logged.push(line) });
    const task = f.home.open({
      owner: { type: "bot", id: "ada" },
      opener: { type: "chat", id: TOPIC },
      message: "look",
      rules: { checks: [] },
    });
    f.home.close(task.id);
    await messagesReach(f, TOPIC, 1);
    expect(((await f.chats.get(TOPIC))?.messages ?? []).some((message) => message.text.includes(task.id))).toBe(true);
    expect((await f.chats.get(OTHER))?.messages ?? []).toHaveLength(0);
    feeds.close();
  });

  test("a task it opened from the topic reports in the topic, and not in another chat of the bot", async () => {
    const { f, ada, token } = await world();
    f.chats.open({ id: OTHER, agent: "fake", folder: ada.folder });
    const feeds = openBotFeeds({ store: f.store, chats: f.chats, served: [], tasks: f.home, log: (line) => f.logged.push(line) });
    const id = String((await ok(f, "open_task", { title: "own", text: "look" }, token)).task);
    expect(f.home.get(id)?.opener).toEqual({ type: "session", id: "bot:ada.telegram-555-7" });
    f.home.close(id);
    await messagesReach(f, TOPIC, 1);
    expect(((await f.chats.get(TOPIC))?.messages ?? []).some((message) => message.text.includes(id))).toBe(true);
    expect((await f.chats.get(OTHER))?.messages ?? []).toHaveLength(0);
    expect(await f.chats.get("bot-ada")).toBeUndefined();
    feeds.close();
  });
});
