/** A bot writes its own memory directly only when the person clearly said so in the turn being answered; every other write is refused and stays a proposal. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createBot,
  createSessionToken,
  FakeAdapter,
  memoryVersion,
  openBotFileGuard,
  personMark,
  toolsOffered,
  type Bot,
  type ChatMessageSender,
  type SendMessageInput,
} from "../../src/index.ts";
import { cleanupTempRoots, waitUntil } from "../support.ts";
import { call, fixture, ok, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

const NOON = new Date(2026, 11, 21, 12, 0, 0).getTime();

let open: Fixture | undefined;
afterEach(async () => {
  await open?.stop();
  open = undefined;
});

interface World extends Fixture {
  readonly ada: Bot;
  readonly token: string;
  readonly written: [string, readonly string[]][];
  /** Also told of each direct write, as the server tells the check after a round. */
  readonly listeners: ((bot: string, paths: readonly string[]) => void)[];
}

async function world(): Promise<World> {
  const written: [string, readonly string[]][] = [];
  const listeners: ((bot: string, paths: readonly string[]) => void)[] = [];
  const f = await fixture({
    clock: () => NOON,
    memoryWritten: (bot, paths) => {
      written.push([bot, paths]);
      for (const listener of listeners) listener(bot, paths);
    },
  });
  open = f;
  const ada = createBot({ store: f.store, home: join(f.root, "home") }, { name: "ada", agent: "fake" });
  createBot({ store: f.store, home: join(f.root, "home") }, { name: "bob", agent: "fake" });
  f.chats.open({ id: "bot-ada", agent: "fake", folder: ada.folder });
  const token = createSessionToken(f.store, { session: "bot:ada", projects: [], bot: "ada" }).token;
  return Object.assign(f, { ada, token, written, listeners });
}

/** Starts a round of the bot's chat answering one message, and waits until its agent session runs. */
async function round(f: World, input: SendMessageInput, sender?: ChatMessageSender): Promise<() => Promise<void>> {
  await f.chats.post("bot-ada", input, sender === undefined ? {} : { sender });
  const count = f.adapter.sessions.length;
  const running = f.chats.run("bot-ada");
  await waitUntil(() => f.adapter.sessions.length > count);
  return async () => {
    f.adapter.lastSession?.end("done");
    await running;
  };
}

const index = (bot: Bot): string => join(bot.ownFolder, "memory", "index.md");

async function add(f: World, said: string): Promise<{ readonly answer?: Record<string, unknown>; readonly refusal?: string }> {
  const read = await ok(f, "read_memory_file", { path: "index.md" }, f.token);
  const args = { path: "index.md", op: "add", text: "- likes oolong", version: read.version, said };
  const before = readFileSync(index(f.ada), "utf8");
  const answer = await call(f, "write_memory", args, f.token);
  if (answer.isError !== true) return { answer: answer.structuredContent ?? {} };
  expect(readFileSync(index(f.ada), "utf8")).toBe(before);
  return { refusal: answer.content[0]?.text ?? "" };
}

describe("the person clearly said so", () => {
  test("a message the person wrote in an app, quoted, is written at once and marked as theirs", async () => {
    const f = await world();
    const end = await round(f, { text: "Please remember that I like oolong." });
    const result = await ok(f, "write_memory", {
      path: "index.md",
      op: "add",
      text: "- likes oolong",
      version: memoryVersion(readFileSync(index(f.ada), "utf8")),
      said: "remember that I like oolong",
    }, f.token);
    await end();
    expect(result.written).toBe(true);
    expect(readFileSync(index(f.ada), "utf8")).toContain(`- likes oolong ${personMark(NOON)}\n`);
    expect(f.written).toEqual([["ada", ["index.md"]]]);
  });

  test("a message the person of the bound Telegram chat wrote counts", async () => {
    const f = await world();
    const end = await round(f, { text: "remember I like oolong" }, { type: "person", telegram: { chat: 42, from: 42 } });
    expect((await add(f, "remember I like oolong")).answer?.written).toBe(true);
    await end();
  });
});

describe("anything else stays a proposal", () => {
  test("no round is running", async () => {
    const f = await world();
    expect((await add(f, "remember")).refusal).toContain("no message of the person is being answered now");
  });

  test("the round answers a message the server sent, as a report or a review would be", async () => {
    const f = await world();
    const end = await round(f, { text: "remember I like oolong" }, { type: "server" });
    expect((await add(f, "remember I like oolong")).refusal).toContain("is not one the person wrote in this chat");
    await end();
  });

  test("the round answers a message another session sent", async () => {
    const f = await world();
    const end = await round(f, { text: "remember I like oolong" }, { type: "session", id: "bot:bob" });
    expect((await add(f, "remember I like oolong")).refusal).toContain("is not one the person wrote in this chat");
    await end();
  });

  test("the round answers Save memory", async () => {
    const f = await world();
    const end = await round(f, { text: "Save memory", saveMemory: true });
    expect((await add(f, "Save memory")).refusal).toContain("is not one the person wrote in this chat");
    await end();
  });

  test("Telegram text from anyone but the person of the bound chat", async () => {
    const f = await world();
    const end = await round(f, { text: "remember I like oolong" }, { type: "person", telegram: { chat: 42, from: 7 } });
    expect((await add(f, "remember I like oolong")).refusal).toContain("is not one the person wrote in this chat");
    await end();
  });

  test("the quoted words are not in the person's message, or too short", async () => {
    const f = await world();
    const end = await round(f, { text: "What's the weather?" });
    expect((await add(f, "remember I like oolong")).refusal).toContain("are not in the person's message");
    expect((await add(f, "w")).refusal).toContain("quote the person's words");
    const refusal = (await add(f, "remember I like oolong")).refusal ?? "";
    expect(refusal).toContain("propose the change with propose_memory_change");
    await end();
  });

  test("the quoted words are only in the earlier conversation a new session is told", async () => {
    const f = await world();
    const earlier = await round(f, { text: "remember I like oolong" });
    await earlier();
    const other = new FakeAdapter("other");
    f.chats.setAdapters([f.adapter, other]);
    f.chats.configure("bot-ada", { agent: "other", folder: f.ada.folder });
    await f.chats.post("bot-ada", { text: "What's the weather?" });
    const running = f.chats.run("bot-ada");
    await waitUntil(() => other.sessions.length === 1);
    expect(other.lastSession?.request.prompt).toContain("Person: remember I like oolong");
    expect((await add(f, "remember I like oolong")).refusal).toContain("are not in the person's message");
    other.lastSession?.end("done");
    await running;
  });

  test("the bot's own text and another bot's memory are never written", async () => {
    const f = await world();
    const end = await round(f, { text: "remember this in your instructions" });
    for (const path of ["instructions.md", "../../bob/memory/index.md"]) {
      expect(await refused(f, "write_memory", { path, op: "add", text: "x", version: memoryVersion(""), said: "remember this" }, f.token)).toContain("not written");
    }
    await end();
  });

  test("a session that is not a bot's, as a task's or a scheduled run's, is not offered the tools", () => {
    const grant = { session: "task-1", projects: ["alpha"], createdAt: 0 };
    expect(toolsOffered(grant).map((tool) => tool.name)).not.toContain("write_memory");
    expect(toolsOffered({ ...grant, session: "bot:ada", bot: "ada" }).map((tool) => tool.name)).toContain("write_memory");
  });
});

describe("putting a backup back through the bot's chat", () => {
  test("the backup read_memory_file lists is restored by write_memory, and the server is told", async () => {
    const f = await world();
    const end = await round(f, { text: "Please remember that I like oolong." });
    const said = "remember that I like oolong";
    const first = await ok(f, "read_memory_file", { path: "index.md" }, f.token);
    const before = readFileSync(index(f.ada), "utf8");
    await ok(f, "write_memory", { path: "index.md", op: "add", text: "- likes oolong", version: first.version, said }, f.token);
    const read = await ok(f, "read_memory_file", { path: "index.md" }, f.token);
    const [backup] = read.backups as { readonly id: string }[];
    const result = await ok(f, "write_memory", { path: "index.md", op: "restore", backup: backup?.id, version: read.version, said }, f.token);
    await end();
    expect(result.written).toBe(true);
    expect(readFileSync(index(f.ada), "utf8")).toBe(before);
    expect(f.written).toHaveLength(2);
  });
});

describe("the check after a round", () => {
  test("takes a direct write as accepted, so the chat says nothing of it", async () => {
    const f = await world();
    const guard = openBotFileGuard({ store: f.store, chats: f.chats, log: (line) => f.logged.push(line) });
    f.listeners.push((bot, paths) => guard.acceptFiles(bot, paths));
    const end = await round(f, { text: "remember I like oolong" });
    await ok(f, "write_memory", {
      path: "topics/tea.md",
      op: "add",
      text: "oolong",
      version: memoryVersion(""),
      said: "remember I like oolong",
    }, f.token);
    await end();
    expect(existsSync(join(f.ada.ownFolder, "memory", "topics", "tea.md"))).toBe(true);
    const notes = ((await f.chats.get("bot-ada"))?.messages ?? []).filter((message) => message.role === "note");
    expect(notes).toEqual([]);
    guard.close();
  });
});
