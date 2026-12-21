/** What a bot's session searches of its own, and the proposals it makes: a question in its chat, the person's answer, and what the bot is told. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPLY_CHOICE,
  createBot,
  createSessionToken,
  DECLINE_CHOICE,
  getProposal,
  openBotSearch,
  openProposalQuestions,
  openSettingsQuestions,
  OwnSearch,
  type Bot,
  type MemorySearch,
} from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture } from "./http-support.ts";
import { fixture, ok, post, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

let open: Fixture | undefined;
const searches: MemorySearch[] = [];

afterEach(async () => {
  for (const search of searches.splice(0)) search.close();
  await open?.stop();
  open = undefined;
});

interface World extends Fixture {
  readonly ada: Bot;
  readonly bob: Bot;
  readonly token: string;
  readonly bobToken: string;
}

async function world(): Promise<World> {
  const f = await fixture({
    ownSearch: (store, root) => {
      const search = openBotSearch(store, join(root, "home"), {}, { file: join(root, "search.sqlite") });
      searches.push(search);
      return new OwnSearch(search, store);
    },
  });
  open = f;
  const home = join(f.root, "home");
  const ada = createBot({ store: f.store, home }, { name: "ada", agent: "fake" });
  const bob = createBot({ store: f.store, home }, { name: "bob", agent: "fake" });
  // Both kinds of question are answered in the same server.
  openSettingsQuestions({ store: f.store, chats: f.chats, served: () => f.served, log: (line) => f.logged.push(line) });
  openProposalQuestions({ store: f.store, chats: f.chats, log: (line) => f.logged.push(line) });
  f.chats.open({ id: "bot-ada", agent: "fake", folder: ada.folder });
  f.chats.open({ id: "bot-bob", agent: "fake", folder: bob.folder });
  const token = createSessionToken(f.store, { session: "bot:ada", projects: [], bot: "ada" }).token;
  const bobToken = createSessionToken(f.store, { session: "bot:bob", projects: [], bot: "bob" }).token;
  return Object.assign(f, { ada, bob, token, bobToken });
}

function memoryFile(bot: Bot, path: string): string {
  return join(bot.ownFolder, "memory", path);
}

function writeNote(bot: Bot, path: string, text: string): void {
  mkdirSync(join(bot.ownFolder, "memory", "topics"), { recursive: true });
  writeFileSync(memoryFile(bot, path), text);
}

async function asked(f: World, chat = "bot-ada") {
  const pending = (await f.chats.get(chat))?.pending ?? [];
  const question = pending[0];
  if (question === undefined) throw new Error("no question");
  return question;
}

/** Waits, on the store's own facts, until a chat has this many messages, and gives their texts. */
async function sent(f: World, chat: string, count: number): Promise<string[]> {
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
  return ((await f.chats.get(chat))?.messages ?? []).map((message) => message.text);
}

describe("searching what the bot knows", () => {
  test("finds its own notes, reads one, and reaches nothing of another bot", async () => {
    const f = await world();
    writeNote(f.ada, "topics/tea.md", "# Tea\n\nAda likes oolong tea.\n");
    writeNote(f.bob, "topics/tea.md", "# Tea\n\nBob likes oolong tea too.\n");
    const found = await ok(f, "search_memory", { query: "oolong" }, f.token);
    const hits = found.hits as { id: string; snippet: string }[];
    expect(hits).toHaveLength(1);
    expect(hits[0]?.snippet).toContain("Ada");
    const read = await ok(f, "read_memory_result", { id: hits[0]?.id }, f.token);
    expect(String(read.text)).toContain("Ada likes oolong tea");
    // Bob's note by its id, and the wiki, are not there for Ada.
    const bobs = (await ok(f, "search_memory", { query: "oolong" }, f.bobToken)).hits as { id: string }[];
    expect(await refused(f, "read_memory_result", { id: bobs[0]?.id }, f.token)).toContain("no document");
  });

  test("the shared wiki is not a scope it can ask for", async () => {
    const f = await world();
    const response = await post(f.server.url, f.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "search_memory", arguments: { query: "x", scope: "wiki" } },
    });
    const body = (await response.json()) as { error?: { message: string } };
    expect(body.error?.message).toContain("must be one of: chats, memory");
  });
});

describe("a proposal to change memory", () => {
  test("writes nothing, asks the person in the bot's chat, and shows the changed lines", async () => {
    const f = await world();
    writeNote(f.ada, "topics/tea.md", "# Tea\nold line\n");
    const receipt = await ok(
      f,
      "propose_memory_change",
      { files: [{ path: "topics/tea.md", content: "# Tea\nnew line\n" }], reason: "the person told me" },
      f.token,
    );
    expect(receipt).toMatchObject({ asked: true, waits_for: "person" });
    expect(readFileSync(memoryFile(f.ada, "topics/tea.md"), "utf8")).toBe("# Tea\nold line\n");
    const question = await asked(f);
    expect(question.id).toBe(receipt.proposal as string);
    expect(question.prompt).toContain("Change memory file topics/tea.md of ada?");
    expect(question.prompt).toContain("- old line");
    expect(question.prompt).toContain("+ new line");
    expect(question.choices?.map((choice) => choice.label)).toEqual([APPLY_CHOICE, DECLINE_CHOICE]);
    expect((await f.chats.get("bot-bob"))?.pending).toEqual([]);
  });

  test("accepting writes the file, and the bot is told", async () => {
    const f = await world();
    await ok(f, "propose_memory_change", { files: [{ path: "topics/tea.md", content: "oolong\n" }] }, f.token);
    const question = await asked(f);
    expect(await f.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] })).toBe(true);
    const messages = await sent(f, "bot-ada", 1);
    expect(messages[0]).toContain("Applied: memory file topics/tea.md.");
    expect(readFileSync(memoryFile(f.ada, "topics/tea.md"), "utf8")).toBe("oolong\n");
    expect(getProposal(f.store, question.id).state).toBe("applied");
    expect((await f.chats.get("bot-ada"))?.pending).toEqual([]);
  });

  test("refusing writes nothing, and the bot is told", async () => {
    const f = await world();
    await ok(f, "propose_memory_change", { files: [{ path: "topics/tea.md", content: "oolong\n" }] }, f.token);
    const question = await asked(f);
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [DECLINE_CHOICE] });
    expect((await sent(f, "bot-ada", 1))[0]).toBe("Not applied: memory file topics/tea.md.");
    expect(existsSync(memoryFile(f.ada, "topics/tea.md"))).toBe(false);
    expect(getProposal(f.store, question.id).state).toBe("rejected");
  });

  test("a file that changed since says so and writes nothing", async () => {
    const f = await world();
    writeNote(f.ada, "topics/tea.md", "old\n");
    await ok(f, "propose_memory_change", { files: [{ path: "topics/tea.md", content: "new\n" }] }, f.token);
    writeNote(f.ada, "topics/tea.md", "changed by the person\n");
    const question = await asked(f);
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] });
    expect((await sent(f, "bot-ada", 1))[0]).toBe("Not applied: memory file topics/tea.md changed after it was proposed.");
    expect(readFileSync(memoryFile(f.ada, "topics/tea.md"), "utf8")).toBe("changed by the person\n");
    expect(getProposal(f.store, question.id).state).toBe("out-of-date");
  });

  test("a file can be removed by a proposal, and a path outside memory is refused", async () => {
    const f = await world();
    writeNote(f.ada, "topics/old.md", "gone soon\n");
    await ok(f, "propose_memory_change", { remove: ["topics/old.md"] }, f.token);
    await f.chats.answerQuestion("bot-ada", (await asked(f)).id, { choices: [APPLY_CHOICE] });
    await sent(f, "bot-ada", 1);
    expect(existsSync(memoryFile(f.ada, "topics/old.md"))).toBe(false);
    expect(await refused(f, "propose_memory_change", { files: [{ path: "../../escape.md", content: "x" }] }, f.token)).toContain(
      "leaves the bot folder",
    );
    expect(await refused(f, "propose_memory_change", { reason: "nothing" }, f.token)).toContain("at least one file");
  });

  test("a bot cannot name another bot: the session's token decides which folder", async () => {
    const f = await world();
    await ok(f, "propose_memory_change", { files: [{ path: "topics/x.md", content: "x" }] }, f.bobToken);
    expect((await f.chats.get("bot-ada"))?.pending).toEqual([]);
    expect(((await f.chats.get("bot-bob"))?.pending ?? []).length).toBe(1);
  });

  test("only a bot's own session has the tools: a lead's and a project chat's do not", async () => {
    const f = await world();
    const lead = createSessionToken(f.store, { session: "lead", projects: ["alpha"] }).token;
    for (const name of ["propose_memory_change", "propose_skill_change", "search_memory", "read_memory_result"]) {
      const response = await fetch(f.server.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${lead}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }),
      });
      const body = (await response.json()) as { error?: { message: string } };
      expect(body.error?.message, name).toBe(`unknown tool "${name}"`);
    }
  });
});

describe("a bot whose shown name is not its id", () => {
  test("is named by the shown name in the question of the tool and in the inbox", async () => {
    const f = await httpFixture();
    try {
      openProposalQuestions({ store: f.store, chats: f.chats, log: () => undefined });
      const bot = f.bots.create({ id: "lovelace", name: "Ada Lovelace", agent: "fake" });
      f.chats.open({ id: "bot-lovelace", agent: "fake", folder: bot.folder });
      const token = createSessionToken(f.store, { session: "bot:lovelace", projects: [], bot: "lovelace" }).token;
      const response = await post(f.server.url, token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "propose_skill_change", arguments: { skill: "pdf", files: [{ path: "SKILL.md", content: "# pdf\n" }] } },
      });
      expect(response.status).toBe(200);
      const pending = (await f.chats.get("bot-lovelace"))?.pending ?? [];
      expect(pending[0]?.prompt).toContain("Change skill pdf of Ada Lovelace?");
      const item = (await f.api.readInbox()).items.find((entry) => entry.kind === "question" && entry.chat === "bot-lovelace");
      if (item?.kind !== "question") throw new Error("no question in the inbox");
      expect(item.question.text).toContain("Change skill pdf of Ada Lovelace?");
      expect(item.question.text).not.toContain("of lovelace?");
    } finally {
      await f.stop();
    }
  });
});

describe("a proposal in the inbox", () => {
  test("is an item of the inbox with its text and choices, named by the bot's shown name, and goes when the person answers", async () => {
    const f = await httpFixture();
    try {
      openProposalQuestions({ store: f.store, chats: f.chats, log: () => undefined });
      const bot = f.bots.find("helper");
      if (bot === undefined) throw new Error("no bot");
      f.chats.open({ id: "bot-helper", agent: "fake", folder: bot.folder });
      const token = createSessionToken(f.store, { session: "bot:helper", projects: [], bot: "helper" }).token;
      const response = await post(f.server.url, token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "propose_memory_change", arguments: { files: [{ path: "topics/tea.md", content: "oolong\n" }] } },
      });
      const receipt = ((await response.json()) as { result: { structuredContent: { proposal: string } } }).result.structuredContent;
      const inbox = await f.api.readInbox();
      const items = inbox.items.filter((item) => item.kind === "question");
      expect(items).toHaveLength(1);
      const item = items[0];
      if (item?.kind !== "question") throw new Error("no question");
      expect(item.chat).toBe("bot-helper");
      expect(item.question.id).toBe(receipt.proposal as string);
      expect(item.question.text).toContain("Change memory file topics/tea.md of helper?");
      expect(item.question.text).toContain("+ oolong");
      expect(item.question.choices?.map((choice) => choice.label)).toEqual([APPLY_CHOICE, DECLINE_CHOICE]);
      await f.api.answerQuestion("bot-helper", item.question.id, { choice: APPLY_CHOICE });
      expect((await f.api.readInbox()).items.filter((entry) => entry.kind === "question")).toEqual([]);
      expect(readFileSync(join(bot.ownFolder, "memory", "topics", "tea.md"), "utf8")).toBe("oolong\n");
    } finally {
      await f.stop();
    }
  });
});

describe("a proposal to change a skill", () => {
  test("a new skill is written only when accepted, then the bot is told", async () => {
    const f = await world();
    await ok(
      f,
      "propose_skill_change",
      { skill: "pdf", files: [{ path: "SKILL.md", content: "---\nname: pdf\ndescription: reads pdf\n---\nRead it.\n" }] },
      f.token,
    );
    const file = join(f.ada.ownFolder, "skills", "pdf", "SKILL.md");
    expect(existsSync(file)).toBe(false);
    const question = await asked(f);
    expect(question.prompt).toContain("Change skill pdf of ada?");
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] });
    await sent(f, "bot-ada", 1);
    expect(readFileSync(file, "utf8")).toContain("Read it.");
  });

  test("a skill with no SKILL.md and a name that is a path are refused", async () => {
    const f = await world();
    expect(await refused(f, "propose_skill_change", { skill: "pdf", files: [{ path: "notes.md", content: "x" }] }, f.token)).toContain(
      "SKILL.md",
    );
    expect(await refused(f, "propose_skill_change", { skill: "../x", files: [{ path: "SKILL.md", content: "x" }] }, f.token)).toContain(
      "bot",
    );
  });
});
