/** A skill typed as `/<name> <request>` in a bot's chat: what the agent is given, and whose message may do it. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultAccess } from "../../src/agents/index.ts";
import { openChats, openStore, type ChatMessageSender } from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

function writeSkill(root: string, name: string, body: string, extra = ""): string {
  const folder = join(root, "skills", name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} things\n${extra}---\n\n${body}\n`);
  return folder;
}

async function setup(agent: string, options: { readonly typed?: boolean } = {}) {
  const root = await tempRoot();
  const skills = [
    writeSkill(root, "tea", "Brew for three minutes."),
    writeSkill(root, "quiet", "Say nothing twice.", "disable-model-invocation: true\n"),
    writeSkill(root, "new", "A skill named like a command."),
    writeSkill(root, "today", "A skill named like a command of the card."),
    writeSkill(root, "usage", "Another named like a command of the card."),
  ];
  const adapter = new AwaitedAdapter(agent);
  const named: string[] = [];
  const store = openStore({ path: join(root, "store.sqlite"), clock: () => 1_000 });
  let next = 1;
  const chats = openChats({
    store,
    adapters: [adapter],
    clock: () => 1_000,
    newMessageId: () => `m${next++}`,
    settingsFor: () => ({ skills, typedSkills: options.typed ?? true }),
    memoryFor: (_chat, text) => {
      named.push(text);
      return undefined;
    },
  });
  chats.open({ id: "bot-b1", agent, folder: root, access: defaultAccess() });
  const file = (name: string): string => join(root, "skills", name, "SKILL.md");

  /** One whole turn; what the agent was given for it. */
  async function given(text: string, sender?: ChatMessageSender): Promise<string> {
    await chats.post("bot-b1", { text }, sender === undefined ? {} : { sender });
    const done = chats.run("bot-b1");
    const session = await adapter.session();
    session.end("done", { sessionId: "s-1" });
    await done;
    return session.request.prompt;
  }

  return { chats, store, adapter, file, given, named };
}

describe("a skill typed by name", () => {
  test("the agent is given the skill's body before the request, and the chat keeps the line", async () => {
    const f = await setup("pi");
    expect(await f.given("/tea for two\nwith milk")).toBe(
      `The skill "tea" (SKILL.md at ${f.file("tea")}) follows.\n\nBrew for three minutes.\n\nfor two\nwith milk`,
    );
    expect((await f.chats.messages("bot-b1"))[0]?.text).toBe("/tea for two\nwith milk");
    expect(await f.given("/tea")).toBe(`The skill "tea" (SKILL.md at ${f.file("tea")}) follows.\n\nBrew for three minutes.`);
    f.store.close();
  });

  test("the bot's memory is matched against the words typed, not the skill's", async () => {
    const f = await setup("pi");
    await f.given("/tea for two");
    expect(f.named).toEqual(["/tea for two"]);
    f.store.close();
  });

  test("claude is given the body too, for it takes a line starting with / as written", async () => {
    const f = await setup("claude");
    expect(await f.given("/tea for two")).toBe(`The skill "tea" (SKILL.md at ${f.file("tea")}) follows.\n\nBrew for three minutes.\n\nfor two`);
    expect(await f.given("/quiet now")).toEndWith("Say nothing twice.\n\nnow");
    f.store.close();
  });

  test("a name no skill has, a name inside the text, and a command of the field are ordinary text", async () => {
    const f = await setup("pi");
    for (const text of ["/coffee for two", "brew /tea", "/teas", "/new plan", "/today please", "/usage please"]) expect(await f.given(text)).toBe(text);
    f.store.close();
  });

  test("only the person's own message uses a skill", async () => {
    const f = await setup("pi");
    const others: readonly ChatMessageSender[] = [
      { type: "server" },
      { type: "session", id: "s9" },
      { type: "person", telegram: { chat: -5, from: 7 } },
    ];
    for (const sender of others) expect(await f.given("/tea for two", sender)).toBe("/tea for two");
    expect(await f.given("/tea for two", { type: "person", telegram: { chat: 7, from: 7 } })).toContain("Brew for three minutes.");
    f.store.close();
  });

  test("a chat where no skill is typed, and an agent that takes no skills, keep the line", async () => {
    const plain = await setup("pi", { typed: false });
    expect(await plain.given("/tea for two")).toBe("/tea for two");
    plain.store.close();
    const radian = await setup("radian");
    expect(await radian.given("/tea for two")).toBe("/tea for two");
    radian.store.close();
  });

  test.each(["codex", "grok", "agy"])("an agent that is told the list of skills is given a typed one too: %s", async (agent) => {
    const f = await setup(agent);
    expect(await f.given("/tea for two")).toBe(`The skill "tea" (SKILL.md at ${f.file("tea")}) follows.\n\nBrew for three minutes.\n\nfor two`);
    f.store.close();
  });

  test("a message of the person's sent while a reply runs uses the skill too", async () => {
    const f = await setup("pi");
    await f.chats.post("bot-b1", { text: "hello" });
    const done = f.chats.run("bot-b1");
    const session = await f.adapter.session();
    expect(await f.chats.deliver("bot-b1", "/tea now")).toBe(true);
    expect(session.messages).toEqual([`The skill "tea" (SKILL.md at ${f.file("tea")}) follows.\n\nBrew for three minutes.\n\nnow`]);
    expect(await f.chats.deliver("bot-b1", "/tea later", { sender: { type: "session", id: "s9" } })).toBe(true);
    expect(session.messages[1]).toBe("/tea later");
    // A waiting message the person sends at once.
    const waiting = await f.chats.enqueue("bot-b1", { text: "/tea waited" });
    if (waiting === undefined) throw new Error("the message did not wait");
    await f.chats.sendWaitingNow("bot-b1", waiting.id);
    expect(session.messages[2]).toEndWith("Brew for three minutes.\n\nwaited");
    session.end("done", { sessionId: "s-1" });
    await done;
    f.store.close();
  });
});
