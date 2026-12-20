/** The second guard: a round of a bot that leaves its memory or skills different from what was accepted says so in the chat, and changes nothing back. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPLY_CHOICE,
  createBot,
  openBotFileGuard,
  openProposalQuestions,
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
  const ada = createBot({ store: f.store, home: join(f.root, "home") }, { name: "ada", agent: "fake" });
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
  mkdirSync(join(bot.folder, path, ".."), { recursive: true });
  writeFileSync(join(bot.folder, path), text);
}

describe("a round that changed the bot's memory or skills", () => {
  test("says which files in one line, once, and changes nothing back", async () => {
    const { f, ada, guard } = await world();
    say(f, "person", "hello");
    write(ada, "memory/topics/tea.md", "oolong\n");
    write(ada, "skills/pdf/SKILL.md", "# pdf\n");
    say(f, "agent", "done");
    expect(await notes(f)).toEqual(["Changed without a proposal: memory/topics/tea.md, skills/pdf/SKILL.md."]);
    expect(readFileSync(join(ada.folder, "memory", "topics", "tea.md"), "utf8")).toBe("oolong\n");
    // The next round that changed nothing says nothing more.
    say(f, "person", "again");
    say(f, "agent", "done again");
    expect(await notes(f)).toHaveLength(1);
    guard.close();
  });

  test("names every file, however many", async () => {
    const { f, ada, guard } = await world();
    say(f, "person", "hello");
    const paths = Array.from({ length: 12 }, (_, index) => `memory/topics/t${String(index).padStart(2, "0")}.md`);
    for (const path of paths) write(ada, path, "x\n");
    say(f, "agent", "done");
    expect(await notes(f)).toEqual([`Changed without a proposal: ${paths.join(", ")}.`]);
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
    openProposalQuestions({ store: f.store, chats: f.chats, log: () => undefined, applied: (bot) => guard.accept(bot) });
    say(f, "person", "hello");
    const token = createToken(f, "ada");
    await ok(f, "propose_memory_change", { files: [{ path: "topics/tea.md", content: "oolong\n" }] }, token);
    const question = (await f.chats.get("bot-ada"))?.pending[0];
    if (question === undefined) throw new Error("no question");
    await f.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] });
    say(f, "agent", "done");
    expect(readFileSync(join(ada.folder, "memory", "topics", "tea.md"), "utf8")).toBe("oolong\n");
    expect(await notes(f)).toEqual([]);
    guard.close();
  });
});
