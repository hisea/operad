import { afterAll, describe, expect, test } from "bun:test";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { toolsOffered } from "../../src/connection/offered.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots } from "../support.ts";
import { chatEvent, httpFixture, raw, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

async function refusal(call: Promise<unknown>): Promise<OperadApiError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof OperadApiError) return error;
    throw error;
  }
  throw new Error("the request was not refused");
}

/** One whole turn of the bot's chat; `turns` is how many turns the chat has had with this one. */
async function turn(f: HttpFixture, text: string, turns: number) {
  await f.api.sendMessage("bot-helper", { text });
  const session = await f.adapter.session();
  session.text("ok");
  session.end("done", { sessionId: "s-1" });
  await chatEvent(f, "bot-helper", "message", turns * 2);
  return session;
}

describe("the model, effort and access of one bot's chat", () => {
  test("a chat says what it runs with and what can be chosen, before anything is chosen", async () => {
    const f = await httpFixture();
    const chat = await f.api.readChat("bot-helper");
    expect(chat.settings).toEqual({
      agent: { value: "fake", isDefault: true },
      model: { value: "small", isDefault: true },
      effort: { isDefault: true },
      access: { value: "edits", isDefault: true },
      options: {
        agents: ["fake", "pi"].map((name) => ({ name, access: ["plan", "edits", "full"], choosable: true })),
        botAccess: "edits",
        models: ["small"],
        modelOptions: [{ value: "small" }],
        typed: false,
        efforts: [],
        access: ["plan", "edits", "full"],
      },
    });
    await f.stop();
  });

  test("a chosen value holds from the next turn, is said with 'not the default', and the bot's own do not change", async () => {
    const f = await httpFixture();
    const bot = await f.api.readBot("helper");
    const settings = await f.api.changeChatSettings("bot-helper", { access: "plan" });
    expect(settings.access).toEqual({ value: "plan", isDefault: false });
    expect(settings.model).toEqual({ value: "small", isDefault: true });
    expect((await f.api.readChat("bot-helper")).settings?.access).toEqual({ value: "plan", isDefault: false });
    const session = await turn(f, "hello", 1);
    expect(session.request).toMatchObject({ model: "small", access: { level: "plan", readOnly: true } });
    // The bot is as it was, and its other chats' defaults too.
    expect(await f.api.readBot("helper")).toEqual(bot);
    await f.stop();
  });

  test("a model the agent has can be chosen, kept over a message, and put back to the default with null", async () => {
    const f = await httpFixture();
    // The model of the bot and that of the agent's settings are the models of the agent.
    f.bots.create({ name: "other", agent: "fake", model: "large" });
    const bot = (await f.api.listBots()).bots.find((item) => item.name === "other");
    if (bot === undefined) throw new Error("no bot");
    const chat = bot.chat;
    const first = await f.api.changeChatSettings(chat, { model: "small", access: "full" });
    expect(first.model).toEqual({ value: "small", isDefault: false });
    expect(first.options.models).toEqual(["small", "large"]);
    await f.api.sendMessage(chat, { text: "hello" });
    const session = await f.adapter.session();
    expect(session.request).toMatchObject({ model: "small", access: { level: "full" } });
    session.end();
    await chatEvent(f, chat, "message", 2);
    const back = await f.api.changeChatSettings(chat, { model: null, access: null });
    expect(back.model).toEqual({ value: "large", isDefault: true });
    expect(back.access).toEqual({ value: "edits", isDefault: true });
    await f.stop();
  });

  test("a value the agent cannot carry is refused with the reason, and nothing changes, not even a valid value beside it", async () => {
    const f = await httpFixture();
    f.bots.create({ name: "codex-bot", agent: "codex" });
    const bot = (await f.api.listBots()).bots.find((item) => item.agent === "codex");
    if (bot === undefined) throw new Error("no bot");
    expect((await refusal(f.api.changeChatSettings(bot.chat, { access: "plan" }))).message).toBe(
      'codex cannot carry the access "plan": it carries full',
    );
    const effort = await refusal(f.api.changeChatSettings(bot.chat, { access: "full", effort: "ultra" }));
    expect(effort.message).toContain('"ultra" is not an effort of codex');
    expect((await refusal(f.api.changeChatSettings("bot-helper", { effort: "high" }))).message).toBe("fake takes no effort");
    expect((await refusal(f.api.changeChatSettings("bot-helper", { model: "huge" }))).message).toBe(
      '"huge" is not a model of fake: it has small',
    );
    expect((await refusal(f.api.changeChatSettings("bot-helper", { access: "everything" }))).message).toContain("cannot carry");
    // Nothing was set, and the chat of the codex bot was not even opened for it.
    expect((await f.api.readChat(bot.chat)).settings?.access).toEqual({ value: "edits", isDefault: true });
    expect((await f.api.readChat("bot-helper")).settings).toMatchObject({ model: { isDefault: true }, access: { isDefault: true } });
    expect(await f.chats.get(bot.chat)).toBeUndefined();
    await f.stop();
  });

  test("a chat of a project or a task, and one that does not exist, has no such choices", async () => {
    const f = await httpFixture();
    expect((await refusal(f.api.changeChatSettings("project-alpha", { access: "full" }))).status).toBe(409);
    expect((await refusal(f.api.changeChatSettings("bot-nobody", { access: "full" }))).status).toBe(404);
    expect((await f.api.readChat("project-alpha")).settings).toBeUndefined();
    await f.stop();
  });
});

describe("only a person's client raises the access", () => {
  test("a session of a bot or a task is refused through the interface, and no tool it is offered does it", async () => {
    const f = await httpFixture();
    for (const [method, path, body] of [
      ["PATCH", "/v1/chats/bot-helper/settings", JSON.stringify({ access: "full" })],
    ] as const) {
      expect((await raw(f, method, path, f.session, body)).status, `${method} ${path}`).toBe(401);
      expect((await raw(f, method, path, undefined, body)).status, `${method} ${path}`).toBe(401);
    }
    expect((await f.api.readChat("bot-helper")).settings?.access).toEqual({ value: "edits", isDefault: true });
    expect((await f.api.readChat("bot-helper")).newSession).toBeUndefined();
    // Every tool a bot's session, a project's chat and a task's agent are offered: none takes the access, the effort or a new session of a chat.
    for (const session of ["bot-helper", "project-alpha", "task-1"]) {
      for (const tool of toolsOffered({ session, projects: ["alpha"], createdAt: 0 })) {
        const names = Object.keys(tool.inputSchema.properties ?? {});
        expect(names.filter((name) => ["access", "effort", "newSession"].includes(name)), `${session}: ${tool.name}`).toEqual([]);
        expect(tool.name).not.toMatch(/access|effort|chat_settings|new_session/);
      }
    }
    await f.stop();
  });
});

describe("a new session on the next message", () => {
  test("the request is answered and shown, the next message starts a new session, and the old messages stay", async () => {
    const f = await httpFixture();
    const first = await turn(f, "one", 1);
    expect(first.request.prompt).not.toContain("ok");
    f.chats.startNewSession("bot-helper");
    expect((await f.api.readChat("bot-helper")).newSession).toBe(true);
    const second = await turn(f, "two", 2);
    // A new session was started, not the earlier one resumed.
    expect(f.adapter.resumes).toHaveLength(0);
    expect(f.adapter.starts).toHaveLength(2);
    expect(second.request.prompt).toContain("two");
    const chat = await f.api.readChat("bot-helper");
    expect(chat.newSession).toBeUndefined();
    expect(chat.messages.filter((message) => message.from === "person").map((message) => message.text)).toEqual(["one", "two"]);
    // The message that started the session says so, as stored, and no other does: a client draws the line from it.
    expect(chat.messages.filter((message) => message.newSession === true).map((message) => message.text)).toEqual(["two"]);
    // The turn after it resumes the new session as usual.
    await turn(f, "three", 3);
    expect(f.adapter.resumes).toHaveLength(1);
    await f.stop();
  });
});

describe("the effort of one bot's chat", () => {
  test("a valid effort is chosen, said with 'not the default', reaches the agent's request and is put back with null", async () => {
    const f = await httpFixture();
    const claude = new AwaitedAdapter("claude");
    f.chats.setAdapters([f.adapter, claude]);
    f.bots.create({ name: "thinker", agent: "claude", effort: "low" });
    const bot = (await f.api.listBots()).bots.find((item) => item.name === "thinker");
    if (bot === undefined) throw new Error("no bot");
    expect((await f.api.readChat(bot.chat)).settings?.effort).toEqual({ value: "low", isDefault: true });
    const chosen = await f.api.changeChatSettings(bot.chat, { effort: "high" });
    expect(chosen.effort).toEqual({ value: "high", isDefault: false });
    await f.api.sendMessage(bot.chat, { text: "think" });
    const session = await claude.session();
    expect(session.request.effort).toBe("high");
    session.end();
    await chatEvent(f, bot.chat, "message", 2);
    const back = await f.api.changeChatSettings(bot.chat, { effort: null });
    expect(back.effort).toEqual({ value: "low", isDefault: true });
    await f.api.sendMessage(bot.chat, { text: "again" });
    const second = await claude.session();
    expect(second.request.effort).not.toBe("high");
    second.end();
    await f.stop();
  });
});
