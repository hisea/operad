/** The second guard: a round of a bot that leaves its memory or skills different from what was accepted says so in the chat, and changes nothing back. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPLY_CHOICE,
  saveBot,
  openBotFileGuard,
  openProposalQuestions,
  sharedProfilePath,
  type Bot,
} from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, ok, createToken, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

let open: Fixture | undefined;

afterEach(async () => {
  await open?.stop();
  open = undefined;
});

async function world() {
  const f = await fixture();
  open = f;
  const ada = saveBot({ store: f.store, home: join(f.root, "home") }, { name: "ada", agent: "fake" });
  f.chats.open({ id: "bot-ada", agent: "fake", folder: ada.folder });
  const guard = openBotFileGuard({ store: f.store, chats: f.chats, log: (line) => f.logged.push(line) });
  return { f, ada, guard };
}

function say(f: Fixture, role: "person" | "agent", text: string): void {
  f.store.append([
    {
      kind: "chat.message",
      payload: { id: `m-${Math.random()}`, role, text, attachments: [] },
      cause: "test:message",
      object: { type: "chat", id: "bot-ada" },
    },
  ]);
}

async function notes(f: Fixture): Promise<string[]> {
  return ((await f.chats.get("bot-ada"))?.messages ?? []).filter((message) => message.role === "note").map((message) => message.text);
}

function write(bot: Bot, path: string, text: string): void {
  mkdirSync(join(bot.ownFolder, path, ".."), { recursive: true });
  writeFileSync(join(bot.ownFolder, path), text);
}

describe("a round that changed the bot's memory or skills", () => {
  test("a change to the person's shared profile is told too, once, with its whole path", async () => {
    const f = await fixture();
    open = f;
    const home = join(f.root, "home");
    const ada = saveBot({ store: f.store, home }, { name: "ada", agent: "fake" });
    f.chats.open({ id: "bot-ada", agent: "fake", folder: ada.folder });
    const guard = openBotFileGuard({ store: f.store, home, chats: f.chats, log: (line) => f.logged.push(line) });
    say(f, "person", "hello");
    writeFileSync(sharedProfilePath(home), "THE BOT REWROTE THE PERSON\n");
    say(f, "agent", "done");
    expect(await notes(f)).toEqual([`Changed without a proposal: ${sharedProfilePath(home)}.`]);
    say(f, "person", "again");
    say(f, "agent", "done again");
    expect(await notes(f)).toHaveLength(1);
    guard.close();
  });

  test("says which files in one line, once, and changes nothing back", async () => {
    const { f, ada, guard } = await world();
    say(f, "person", "hello");
    write(ada, "memory/topics/tea.md", "oolong\n");
    write(ada, "skills/pdf/SKILL.md", "# pdf\n");
    say(f, "agent", "done");
    expect(await notes(f)).toEqual(["Changed without a proposal: ada/memory/topics/tea.md, ada/skills/pdf/SKILL.md."]);
    expect(readFileSync(join(ada.ownFolder, "memory", "topics", "tea.md"), "utf8")).toBe("oolong\n");
    // The next round that changed nothing says nothing more.
    say(f, "person", "again");
    say(f, "agent", "done again");
    expect(await notes(f)).toHaveLength(1);
    guard.close();
  });

  for (const folder of ["skill", "memory"] as const) {
    test(`a change through a linked ${folder} folder is told where it leads`, async () => {
      const f = await fixture();
      open = f;
      const home = join(f.root, "home");
      const target = join(f.root, `outside-${folder}`);
      mkdirSync(target, { recursive: true });
      const file = folder === "skill" ? "SKILL.md" : "index.md";
      writeFileSync(join(target, file), "before\n");
      let ada: Bot;
      if (folder === "skill") {
        const link = join(f.root, "linked-skill");
        symlinkSync(target, link);
        ada = saveBot({ store: f.store, home }, { name: "ada", agent: "fake", skillPaths: [link] });
      } else {
        ada = saveBot({ store: f.store, home }, { name: "ada", agent: "fake" });
        rmSync(join(ada.ownFolder, "memory"), { recursive: true, force: true });
        symlinkSync(target, join(ada.ownFolder, "memory"));
      }
      f.chats.open({ id: "bot-ada", agent: "fake", folder: ada.folder });
      const guard = openBotFileGuard({ store: f.store, chats: f.chats, log: (line) => f.logged.push(line) });
      say(f, "person", "hello");
      writeFileSync(join(target, file), "after\n");
      say(f, "agent", "done");
      expect(await notes(f)).toEqual([`Changed without a proposal: ${join(target, file)}.`]);
      guard.close();
    });
  }

  test("a round in a chat the bot has beside its own (a Telegram topic) is guarded as the bot's", async () => {
    const { f, ada, guard } = await world();
    const topic = "bot-ada.telegram-555-7";
    f.chats.open({ id: topic, agent: "fake", folder: ada.folder });
    const sayIn = (role: "person" | "agent", text: string): void => {
      f.store.append([
        {
          kind: "chat.message",
          payload: { id: `m-${Math.random()}`, role, text, attachments: [] },
          cause: "test:message",
          object: { type: "chat", id: topic },
        },
      ]);
    };
    sayIn("person", "hello");
    write(ada, "memory/topics/tea.md", "oolong\n");
    sayIn("agent", "done");
    const noted = ((await f.chats.get(topic))?.messages ?? []).filter((message) => message.role === "note").map((message) => message.text);
    expect(noted).toEqual(["Changed without a proposal: ada/memory/topics/tea.md."]);
    expect(await notes(f)).toEqual([]);
    guard.close();
  });

  test.each([["review", "review:ada"], ["Dreaming", "dreaming:ada"]])("a round of the bot's %s is guarded as the bot's, and the line is in the bot's own chat", async (_kind, review) => {
    const { f, ada, guard } = await world();
    f.chats.open({ id: review, agent: "fake", folder: ada.folder });
    const sayIn = (role: "person" | "agent", text: string): void => {
      f.store.append([
        {
          kind: "chat.message",
          payload: { id: `m-${Math.random()}`, role, text, attachments: [] },
          cause: "test:message",
          object: { type: "chat", id: review },
        },
      ]);
    };
    sayIn("person", "You are reviewing");
    write(ada, "memory/index.md", "# Memory\n\n- written by the review itself\n");
    sayIn("agent", "proposed");
    expect(await notes(f)).toEqual(["Changed without a proposal: ada/memory/index.md."]);
    const inReview = ((await f.chats.get(review))?.messages ?? []).filter((message) => message.role === "note");
    expect(inReview).toEqual([]);
    guard.close();
  });

  test("names every file, however many", async () => {
    const { f, ada, guard } = await world();
    say(f, "person", "hello");
    const paths = Array.from({ length: 12 }, (_, index) => `memory/topics/t${String(index).padStart(2, "0")}.md`);
    for (const path of paths) write(ada, path, "x\n");
    say(f, "agent", "done");
    expect(await notes(f)).toEqual([`Changed without a proposal: ${paths.map((path) => `ada/${path}`).join(", ")}.`]);
    guard.close();
  });

  /** A task the bot owns, with a chat of its own. */
  function botTask(f: Fixture, bot: Bot, name: string): string {
    const task = f.alpha.tasks.open({
      owner: { type: "bot", id: "ada" },
      opener: { type: "chat", id: "bot-ada" },
      message: name,
      rules: { checks: ["false"] },
    });
    f.chats.open({ id: task.id, agent: "fake", folder: bot.folder });
    return task.id;
  }

  function sayIn(f: Fixture, chat: string, role: "person" | "agent", text: string): void {
    f.store.append([
      {
        kind: "chat.message",
        payload: { id: `m-${Math.random()}`, role, text, attachments: [] },
        cause: "test:message",
        object: { type: "chat", id: chat },
      },
    ]);
  }

  test("a round of a task the bot owns is checked too, and the line is in the bot's chat and names the task", async () => {
    const { f, ada, guard } = await world();
    const task = botTask(f, ada, "work");
    sayIn(f, task, "person", "start");
    write(ada, "memory/topics/tea.md", "oolong\n");
    sayIn(f, task, "agent", "done");
    expect(await notes(f)).toEqual([`Changed without a proposal: ada/memory/topics/tea.md (task ${task}).`]);
    expect(((await f.chats.get(task))?.messages ?? []).filter((message) => message.role === "note")).toEqual([]);
    guard.close();
  });

  test("a task of a project's own, not a bot's, is not looked at", async () => {
    const { f, ada, guard } = await world();
    const task = f.alpha.tasks.open({ owner: { type: "project", id: "ada" }, opener: { type: "session", id: "lead" }, message: "x", rules: { checks: ["false"] } });
    f.chats.open({ id: task.id, agent: "fake", folder: ada.folder });
    sayIn(f, task.id, "person", "start");
    write(ada, "memory/topics/tea.md", "oolong\n");
    sayIn(f, task.id, "agent", "done");
    expect(await notes(f)).toEqual([]);
    guard.close();
  });

  test("two rounds of one bot at the same time report one change once", async () => {
    const { f, ada, guard } = await world();
    const task = botTask(f, ada, "work");
    sayIn(f, task, "person", "start");
    say(f, "person", "hello");
    write(ada, "memory/topics/tea.md", "oolong\n");
    sayIn(f, task, "agent", "done");
    say(f, "agent", "done too");
    expect(await notes(f)).toHaveLength(1);
    guard.close();
  });

  test("a change a proposal the person accepted made while a task's round ran is not reported", async () => {
    const { f, ada, guard } = await world();
    openProposalQuestions({ store: f.store, chats: f.chats, log: () => undefined, applied: (bot, proposal) => guard.accept(bot, proposal) });
    const task = botTask(f, ada, "work");
    sayIn(f, task, "person", "start");
    await ok(f, "propose_memory_change", { files: [{ path: "topics/tea.md", content: "oolong\n" }] }, createToken(f, "ada"));
    const question = (await f.chats.get("bot-ada"))?.pending[0];
    if (question === undefined) throw new Error("no question");
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] });
    sayIn(f, task, "agent", "done");
    expect(await notes(f)).toEqual([]);
    guard.close();
  });

  test("says nothing when the files are as they were", async () => {
    const { f, guard } = await world();
    say(f, "person", "hello");
    say(f, "agent", "done");
    expect(await notes(f)).toEqual([]);
    guard.close();
  });

  test("says nothing of a proposal the person accepted", async () => {
    const { f, ada, guard } = await world();
    openProposalQuestions({ store: f.store, chats: f.chats, log: () => undefined, applied: (bot, proposal) => guard.accept(bot, proposal) });
    say(f, "person", "hello");
    const token = createToken(f, "ada");
    await ok(f, "propose_memory_change", { files: [{ path: "topics/tea.md", content: "oolong\n" }] }, token);
    const question = (await f.chats.get("bot-ada"))?.pending[0];
    if (question === undefined) throw new Error("no question");
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] });
    say(f, "agent", "done");
    expect(readFileSync(join(ada.ownFolder, "memory", "topics", "tea.md"), "utf8")).toBe("oolong\n");
    expect(await notes(f)).toEqual([]);
    guard.close();
  });
  test("accepting a proposal accepts only its files: a change made without one in the same round is still told", async () => {
    const { f, ada, guard } = await world();
    openProposalQuestions({ store: f.store, chats: f.chats, log: () => undefined, applied: (bot, proposal) => guard.accept(bot, proposal) });
    say(f, "person", "hello");
    write(ada, "memory/topics/coffee.md", "espresso\n");
    await ok(f, "propose_memory_change", { files: [{ path: "topics/tea.md", content: "oolong\n" }] }, createToken(f, "ada"));
    const question = (await f.chats.get("bot-ada"))?.pending[0];
    if (question === undefined) throw new Error("no question");
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] });
    say(f, "agent", "done");
    expect(await notes(f)).toEqual(["Changed without a proposal: ada/memory/topics/coffee.md."]);
    guard.close();
  });
});

describe("a round that changed another bot's memory or skills", () => {
  /** Two bots in one home, working in the shared folder; bob has a chat too. */
  async function two() {
    const { f, ada, guard } = await world();
    const bob = saveBot({ store: f.store, home: join(f.root, "home") }, { name: "bob", agent: "fake" });
    f.chats.open({ id: "bot-bob", agent: "fake", folder: bob.folder });
    return { f, ada, bob, guard };
  }

  function sayIn(f: Fixture, chat: string, role: "person" | "agent", text: string): void {
    f.store.append([
      {
        kind: "chat.message",
        payload: { id: `m-${Math.random()}`, role, text, attachments: [] },
        cause: "test:message",
        object: { type: "chat", id: chat },
      },
    ]);
  }

  async function notesOf(f: Fixture, chat: string): Promise<string[]> {
    return ((await f.chats.get(chat))?.messages ?? []).filter((message) => message.role === "note").map((message) => message.text);
  }

  test("a write by one bot into another bot's memory outside a proposal is told in the chat of the round, once", async () => {
    const { f, ada, bob, guard } = await two();
    expect(ada.folder).toBe(bob.folder);
    say(f, "person", "hello");
    sayIn(f, "bot-bob", "person", "hello");
    write(bob, "memory/topics/tea.md", "written by ada\n");
    write(bob, "skills/pdf/SKILL.md", "# pdf\n");
    say(f, "agent", "done");
    expect(await notes(f)).toEqual(["Changed without a proposal: bob/memory/topics/tea.md, bob/skills/pdf/SKILL.md."]);
    expect(readFileSync(join(bob.ownFolder, "memory", "topics", "tea.md"), "utf8")).toBe("written by ada\n");
    // Told once: bob's next round does not tell it again.
    sayIn(f, "bot-bob", "agent", "done");
    expect(await notesOf(f, "bot-bob")).toEqual([]);
    guard.close();
  });

  test("a bot made after the round started is taken as it is, not told as a change", async () => {
    const { f, guard } = await world();
    say(f, "person", "hello");
    saveBot({ store: f.store, home: join(f.root, "home") }, { name: "cyd", agent: "fake" });
    say(f, "agent", "done");
    expect(await notes(f)).toEqual([]);
    guard.close();
  });

  test("a bot with a folder of its own outside the shared folder is watched too, named by its whole path", async () => {
    const { f, guard } = await world();
    const outside = join(f.root, "elsewhere");
    const dee = saveBot({ store: f.store, home: join(f.root, "home") }, { name: "dee", agent: "fake", folder: outside });
    say(f, "person", "hello");
    write(dee, "memory/index.md", "changed\n");
    say(f, "agent", "done");
    expect(await notes(f)).toEqual([`Changed without a proposal: ${join(outside, "memory", "index.md")}.`]);
    guard.close();
  });
});
