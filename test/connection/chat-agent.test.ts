/** The agent of one bot's chat, chosen in the middle of it (ADR 0002 D12). */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { chatEvent, follow, httpFixture, type HttpFixture, refusal } from "./http-support.ts";
import { getBot } from "../../src/bots/bots.ts";
import { defaultAgentUse, nextDefaultAgent, readAgentsSettings, type AgentState } from "../../src/agents/index.ts";
import { loadProjectSettings } from "../../src/index.ts";
import { writeSettings } from "./support.ts";

afterAll(cleanupTempRoots);

const AGENTS = ["claude", "codex", "agy"];

/** A server with an adapter for each agent, a bot on claude with a model and an effort of its own, and the agents this computer has. */
async function world(bot: { readonly access?: "plan" | "edits" | "full"; readonly skillPaths?: readonly string[] } = {}) {
  const installed = new Set(AGENTS);
  const f = await httpFixture({ agentNames: ["claude", "codex", "agy", "radian"], installed: (agent) => installed.has(agent) });
  const claude = new AwaitedAdapter("claude");
  const codex = new AwaitedAdapter("codex");
  const agy = new AwaitedAdapter("agy");
  f.chats.setAdapters([claude, codex, agy]);
  const made = f.bots.apply({
    name: "thinker",
    agent: "claude",
    model: "opus",
    effort: "low",
    ...(bot.access === undefined ? {} : { access: bot.access }),
    ...(bot.skillPaths === undefined ? {} : { skillPaths: [...bot.skillPaths] }),
  });
  return { f, claude, codex, agy, installed, made, chat: `bot-${made.id}` };
}

/** One whole turn of a chat on `adapter`; answers the session it used. */
async function turn(f: HttpFixture, adapter: AwaitedAdapter, chat: string, text: string, turns: number) {
  await f.api.sendMessage(chat, { text });
  const session = await adapter.session();
  session.text("ok");
  session.end("done", { sessionId: `s-${turns}` });
  await chatEvent(f, chat, "message", turns * 2);
  return session;
}

/** The messages a client draws the line of a new session before. */
async function lines(f: HttpFixture, chat: string): Promise<string[]> {
  return (await f.api.readChat(chat)).messages.filter((message) => message.newSession === true).map((message) => message.text);
}

describe("the agent of a project's chat", () => {
  // The states are the test's own: claude is not installed, pi is not logged in, codex is.
  const STATES: Readonly<Record<string, AgentState>> = { claude: "not-installed", pi: "needs-login", codex: "logged-in" };

  test.each([
    { name: "no agents.json takes the first default agent that can be used", file: undefined, agent: "codex" },
    { name: "an agents.json keeps the first, installed or not", file: { agents: { claude: {}, codex: {} } }, agent: "claude" },
  ])("in a project with only the default queue, a home with $name", async ({ file, agent }) => {
    const home = await tempRoot("operad-chat-default-");
    if (file !== undefined) writeFileSync(join(home, "agents.json"), JSON.stringify(file));
    const { settings } = await readAgentsSettings(home);
    const state = (name: string): AgentState => STATES[name] ?? "not-installed";
    const f = await httpFixture({
      defaultAgent: () =>
        nextDefaultAgent(
          (name) => defaultAgentUse(settings, name, state),
          (name) => state(name) !== "not-installed",
        ),
    });
    const adapters = ["claude", "pi", "codex"].map((name) => new AwaitedAdapter(name));
    f.chats.setAdapters(adapters);
    writeSettings(f.alpha.projectPath, {});
    f.alpha.applySettings(await loadProjectSettings(f.alpha.projectPath));
    await f.api.sendMessage("project-alpha", { text: "hello" });
    expect((await f.chats.get("project-alpha"))?.agent).toBe(agent);
    const session = await adapters.find((adapter) => adapter.name === agent)?.session();
    session?.end("done");
    await chatEvent(f, "project-alpha", "message", 2);
    await f.stop();
  });
});

describe("the agent of one bot's chat", () => {
  test("a chat says its agent and offers the installed ones, each marked whether the bot's access can be carried", async () => {
    const { f, chat } = await world();
    const settings = (await f.api.readChat(chat)).settings;
    expect(settings?.agent).toEqual({ value: "claude", isDefault: true });
    // radian is run by the server and not on this computer; codex cannot keep to "edits", nor agy.
    expect(settings?.options.agents?.map((agent) => [agent.name, agent.choosable])).toEqual([
      ["claude", true],
      ["codex", false],
      ["agy", false],
    ]);
    expect(settings?.options.agents?.[1]?.access).toEqual(["full"]);
    await f.stop();
  });

  test("an agent that cannot carry the bot's access is refused and nothing changes, not even with a level beside it", async () => {
    const { f, chat } = await world();
    for (const body of [{ agent: "codex" }, { agent: "codex", access: "full" }]) {
      const said = await refusal(f.api.changeChatSettings(chat, body));
      expect(said.message).toBe('codex cannot carry the access "edits": it carries full');
    }
    expect((await f.api.readChat(chat)).settings).toMatchObject({ agent: { value: "claude", isDefault: true }, access: { value: "edits", isDefault: true } });
    expect((await refusal(f.api.changeChatSettings(chat, { agent: "radian" }))).message).toBe('this server does not run an agent named "radian"');
    expect((await refusal(f.api.changeChatSettings(chat, { agent: "nobody" }))).field).toBe("agent");
    await f.stop();
  });

  test("another agent starts with its own model and effort and the bot's access, in a new session told the recent messages", async () => {
    const { f, claude, codex, chat } = await world({ access: "full" });
    f.chats.open({ id: `${chat}.topic`, agent: "claude", folder: "/work" });
    await f.api.changeChatSettings(chat, { model: "opus", effort: "high", access: "plan" });
    await turn(f, claude, chat, "my cat is Momo", 1);

    const settings = await f.api.changeChatSettings(chat, { agent: "codex" });
    expect(settings.agent).toEqual({ value: "codex", isDefault: false });
    expect(settings.model).toEqual({ isDefault: true });
    expect(settings.effort).toEqual({ isDefault: true });
    expect(settings.access).toEqual({ value: "full", isDefault: true });
    expect(settings.options.access).toEqual(["full"]);
    const read = await f.api.readChat(chat);
    expect(read.agent).toBe("codex");
    expect(read.model).toBeUndefined();

    const session = await turn(f, codex, chat, "what is my cat called?", 2);
    expect(session.request.model).toBeUndefined();
    expect(session.request.effort).toBeUndefined();
    expect(session.request.access.level).toBe("full");
    expect(codex.starts).toHaveLength(1);
    expect(codex.resumes).toHaveLength(0);
    expect(session.request.prompt).toContain("my cat is Momo");
    // The message that began the new agent's session says so, and a client draws the line before it.
    expect(await lines(f, chat)).toEqual(["what is my cat called?"]);

    // The bot and its other chat are as they were.
    expect((await f.api.readBot("thinker")).agent).toBe("claude");
    expect((await f.api.readChat(`${chat}.topic`)).settings?.agent).toEqual({ value: "claude", isDefault: true });
    const other = await turn(f, claude, `${chat}.topic`, "hello", 1);
    expect(other.request.model).toBe("opus");
    await f.stop();
  });

  test("the choice is not lost when the bot's settings are read again at the next message, and null puts the bot's own back", async () => {
    const { f, claude, codex, chat } = await world({ access: "full" });
    await f.api.changeChatSettings(chat, { agent: "codex" });
    await turn(f, codex, chat, "one", 1);
    await turn(f, codex, chat, "two", 2);
    expect(codex.resumes).toHaveLength(1);

    const back = await f.api.changeChatSettings(chat, { agent: null });
    expect(back.agent).toEqual({ value: "claude", isDefault: true });
    expect(back.model).toEqual({ value: "opus", isDefault: true });
    const session = await turn(f, claude, chat, "three", 3);
    expect(claude.starts).toHaveLength(1);
    expect(claude.resumes).toHaveLength(0);
    expect(session.request.model).toBe("opus");
    await f.stop();
  });

  test("a change while a reply runs holds from the next message, and the running reply goes on", async () => {
    const { f, claude, codex, chat } = await world({ access: "full" });
    await f.api.sendMessage(chat, { text: "one" });
    const running = await claude.session();
    await f.api.changeChatSettings(chat, { agent: "codex" });
    expect(running.stopCalls).toBe(0);
    running.text("done with one");
    running.end("done", { sessionId: "s-1" });
    await chatEvent(f, chat, "message", 2);
    await turn(f, codex, chat, "two", 2);
    expect(codex.starts).toHaveLength(1);
    expect(codex.resumes).toHaveLength(0);
    await turn(f, codex, chat, "three", 3);
    expect(await lines(f, chat)).toEqual(["two"]);
    await f.stop();
  });

  test("of the messages that wait while a reply runs, the first one the new agent reads begins its session", async () => {
    const { f, claude, codex, chat } = await world({ access: "full" });
    await f.api.sendMessage(chat, { text: "one" });
    const running = await claude.session();
    await f.api.changeChatSettings(chat, { agent: "codex" });
    await f.api.sendMessage(chat, { text: "two" });
    await f.api.sendMessage(chat, { text: "three" });
    running.text("done with one");
    running.end("done", { sessionId: "s-1" });
    const next = await codex.session();
    expect(next.request.prompt).toContain("two");
    expect(await lines(f, chat)).toEqual(["two"]);
    next.end("done", { sessionId: "s-2" });
    await f.stop();
  });

  // What Telegram and a bot's task feed post: stored at once, and given to a reply that runs.
  const senders = [
    ["Telegram", { type: "person", telegram: { chat: 42 } }],
    ["the bot feed", { type: "server" }],
  ] as const;
  for (const [from, sender] of senders) {
    const post = async (f: HttpFixture, chat: string, text: string): Promise<void> => {
      await f.chats.post(chat, { text }, { sender, toRunning: true });
      void f.chats.run(chat);
    };

    test(`from ${from} with no reply running, the line stands before the message the new agent reads first`, async () => {
      const { f, claude, codex, chat } = await world({ access: "full" });
      await turn(f, claude, chat, "one", 1);
      await f.api.changeChatSettings(chat, { agent: "codex" });
      await post(f, chat, "two");
      const session = await codex.session();
      expect(await lines(f, chat)).toEqual(["two"]);
      await post(f, chat, "three");
      session.end("done", { sessionId: "s-2" });
      await chatEvent(f, chat, "message", 6);
      expect(await lines(f, chat)).toEqual(["two"]);
      await f.stop();
    });

    test(`from ${from}, a message the earlier agent's reply takes has no line, and the next one that starts a round has it`, async () => {
      const { f, claude, codex, chat } = await world({ access: "full" });
      await f.api.sendMessage(chat, { text: "one" });
      const running = await claude.session();
      await f.api.changeChatSettings(chat, { agent: "codex" });
      await post(f, chat, "two");
      running.end("done", { sessionId: "s-1" });
      await chatEvent(f, chat, "message", 3);
      expect(running.messages).toHaveLength(1);
      expect(await lines(f, chat)).toEqual([]);
      await post(f, chat, "three");
      await codex.session();
      expect(await lines(f, chat)).toEqual(["three"]);
      await f.stop();
    });

    test(`from ${from}, a message the running reply did not take has the line when the new agent reads it`, async () => {
      const { f, claude, codex, chat } = await world({ access: "full" });
      await f.api.sendMessage(chat, { text: "one" });
      const running = await claude.session();
      running.sendMessage = () => Promise.resolve(false);
      await f.api.changeChatSettings(chat, { agent: "codex" });
      await post(f, chat, "two");
      await post(f, chat, "three");
      expect(await lines(f, chat)).toEqual([]);
      const stream = await follow(f, chat);
      running.end("done", { sessionId: "s-1" });
      await codex.session();
      expect(await lines(f, chat)).toEqual(["two"]);
      // A client that already holds the message is told of it again, with the mark.
      const told = await stream.until((event) => event.type === "message" && event.message.newSession === true);
      expect(told.data).toMatchObject({ type: "message", message: { text: "two" } });
      stream.close();
      await f.stop();
    });
  }

  test("no line is drawn for a choice taken back before a message, nor for a change in the bot's settings", async () => {
    const { f, claude, agy, chat } = await world({ access: "full" });
    await turn(f, claude, chat, "one", 1);
    await f.api.changeChatSettings(chat, { agent: "codex" });
    await f.api.changeChatSettings(chat, { agent: null });
    await turn(f, claude, chat, "two", 2);
    f.bots.apply({ ...getBot(f.store, "thinker"), agent: "agy" });
    await turn(f, agy, chat, "three", 3);
    expect(await lines(f, chat)).toEqual([]);
    await f.stop();
  });

  test("a later change of the bot's agent moves the chats that follow it and leaves a chat that chose its own", async () => {
    const { f, claude, agy, chat } = await world({ access: "full" });
    await turn(f, claude, chat, "one", 1);
    const topic = `${chat}.topic`;
    f.chats.open({ id: topic, agent: "claude", folder: "/work" });
    await f.api.changeChatSettings(chat, { agent: "claude" });
    f.bots.apply({ ...getBot(f.store, "thinker"), agent: "agy" });
    await f.api.changeChatSettings(chat, { model: "sonnet" });

    const kept = await turn(f, claude, chat, "two", 2);
    expect(kept.request.model).toBe("sonnet");
    expect(claude.resumes).toHaveLength(1);
    await turn(f, agy, topic, "hello", 1);
    expect((await f.api.readChat(topic)).settings?.agent).toEqual({ value: "agy", isDefault: true });
    await f.stop();
  });

  test("a bot's access lowered later is the chat's: the chosen agent is given no more than it", async () => {
    const { f, codex, chat } = await world({ access: "full" });
    await f.api.changeChatSettings(chat, { agent: "codex" });
    f.bots.apply({ ...getBot(f.store, "thinker"), access: "edits" });
    const session = await turn(f, codex, chat, "one", 1);
    expect(session.request.access.level).toBe("edits");
    expect((await f.api.readChat(chat)).settings?.options.agents?.find((agent) => agent.name === "codex")?.choosable).toBe(false);
    await f.stop();
  });

  test("a chosen agent that is no longer installed refuses the message and Save memory, and the chat does not switch", async () => {
    const { f, claude, codex, installed, chat } = await world({ access: "full" });
    await f.api.changeChatSettings(chat, { agent: "codex" });
    installed.delete("codex");
    for (const call of [f.api.sendMessage(chat, { text: "hello" }), f.api.saveMemory(chat)]) {
      const said = await refusal(call);
      expect(said.message).toBe('this server does not run an agent named "codex"');
      expect(said.field).toBe("agent");
    }
    expect(claude.starts).toHaveLength(0);
    expect(codex.starts).toHaveLength(0);
    expect((await f.api.readChat(chat)).messages).toHaveLength(0);
    expect((await f.api.readChat(chat)).settings?.agent).toEqual({ value: "codex", isDefault: false });
    expect((await f.api.changeChatSettings(chat, { agent: null })).agent).toEqual({ value: "claude", isDefault: true });
    await f.stop();
  });

  test("waiting messages of a chat whose chosen agent is gone are not sent, by hand or when the reply ends", async () => {
    const { f, claude, codex, installed, chat } = await world({ access: "full" });
    await f.api.sendMessage(chat, { text: "one" });
    const running = await claude.session();
    running.sendMessage = () => Promise.resolve(false);
    const held = (await f.api.sendMessage(chat, { text: "two" })).waiting;
    if (held === undefined) throw new Error("not waiting");
    await f.api.changeChatSettings(chat, { agent: "codex" });
    installed.delete("codex");

    const said = await refusal(f.api.sendWaiting(chat, held.id));
    expect(said.message).toBe('this server does not run an agent named "codex"');
    // The round the message would start, had it gone.
    const next = codex.session();
    running.end("done", { sessionId: "s-1" });
    await Promise.race([f.chats.run(chat), next]);
    const read = await f.api.readChat(chat);
    expect(read.messages.map((message) => message.text)).toEqual(["one", ""]);
    expect(read.waiting?.map((message) => message.text)).toEqual(["two"]);
    expect(codex.starts).toHaveLength(0);

    // With the agent back, it goes.
    installed.add("codex");
    await f.api.sendWaiting(chat, held.id);
    await next;
    expect((await f.api.readChat(chat)).waiting).toEqual([]);
    await f.stop();
  });

  test("while a reply runs, a message and Save memory for a chosen agent that is gone are refused and do not wait", async () => {
    const { f, claude, codex, installed, chat } = await world({ access: "full" });
    await f.api.sendMessage(chat, { text: "one" });
    const running = await claude.session();
    running.sendMessage = () => Promise.resolve(false);
    await f.api.sendMessage(chat, { text: "held" });
    await f.api.changeChatSettings(chat, { agent: "codex" });
    installed.delete("codex");

    for (const call of [f.api.sendMessage(chat, { text: "two" }), f.api.saveMemory(chat)]) {
      const said = await refusal(call);
      expect(said.message).toBe('this server does not run an agent named "codex"');
      expect(said.field).toBe("agent");
    }
    const read = await f.api.readChat(chat);
    expect(read.messages.map((message) => message.text)).toEqual(["one"]);
    expect(read.waiting?.map((message) => message.text)).toEqual(["held"]);
    expect(codex.starts).toHaveLength(0);
    running.end("done", { sessionId: "s-1" });
    await f.stop();
  });

  test("the skills the field offers are those of the chat's agent", async () => {
    const root = await tempRoot();
    const skill = join(root, "tea");
    mkdirSync(skill);
    writeFileSync(join(skill, "SKILL.md"), "---\nname: tea\ndescription: Tea.\n---\n");
    const { f, claude, codex, agy, installed, chat } = await world({ access: "full", skillPaths: [skill] });
    expect((await f.api.readChatTools(chat)).skills.map((one) => one.name)).toEqual(["tea"]);
    await f.api.changeChatSettings(chat, { agent: "codex" });
    expect((await f.api.readChatTools(chat)).skills.map((one) => one.name)).toEqual(["tea"]);
    f.chats.setAdapters([claude, codex, agy, new AwaitedAdapter("radian")]);
    installed.add("radian");
    await f.api.changeChatSettings(chat, { agent: "radian" });
    expect((await f.api.readChatTools(chat)).skills).toEqual([]);
    await f.stop();
  });
});
