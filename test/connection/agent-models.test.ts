import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BotEffects } from "../../src/index.ts";
import type { ModelAnswer, ModelCatalog } from "../../src/agents/index.ts";
import { agentChoices } from "../../src/bots/index.ts";
import { OperadApiError } from "../../desktop/src/api/operad-api.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { chatEvent, httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

/** What the agents say of their models, as a test sets it. */
function said(answers: Record<string, ModelAnswer>): ModelCatalog & { answers: Record<string, ModelAnswer> } {
  return { answers, read: (agent) => answers[agent] ?? { kind: "waiting" } };
}

async function refusal(call: Promise<unknown>): Promise<OperadApiError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof OperadApiError) return error;
    throw error;
  }
  throw new Error("the request was not refused");
}

/** A server that keeps bots in a home, with what the agents say of their models. */
async function withHome(models: ModelCatalog) {
  const root = await tempRoot();
  const home = join(root, "home");
  const userHome = join(root, "user");
  mkdirSync(home, { recursive: true });
  mkdirSync(userHome, { recursive: true });
  const botEffects: BotEffects = { applied: () => undefined, removed: () => Promise.resolve(), unended: () => 0 };
  return await httpFixture({ models, home, userHome, botEffects });
}

describe("what an agent's models are", () => {
  const settings = { agents: { fake: { sessions: 1, wallTimeSecs: 60, stallSecs: 60, model: "small" } } };

  test("what the agent says, in its order, then the settings' model and the bot's own when they are not among them; none twice", () => {
    const catalog = said({ fake: { kind: "listed", models: ["huge", "small", "large"].map((value) => ({ value })) } });
    expect(agentChoices("fake", settings, "tiny", catalog).models).toEqual(["huge", "small", "large", "tiny"]);
    expect(agentChoices("fake", settings, "huge", catalog).models).toEqual(["huge", "small", "large"]);
    expect(agentChoices("fake", settings, undefined, catalog)).toMatchObject({ typed: false });
  });

  test("until the agent has answered the list is today's: the settings' model and the bot's own", () => {
    const catalog = said({});
    expect(agentChoices("fake", settings, "tiny", catalog)).toMatchObject({ models: ["small", "tiny"], typed: false });
    expect(agentChoices("fake", settings, "tiny")).toMatchObject({ models: ["small", "tiny"], typed: false });
  });

  test("while the list is on its way and nothing names a model, a model may be typed, as the form already allows", () => {
    expect(agentChoices("pi", { agents: {} }, undefined, said({}))).toMatchObject({ models: [], typed: true });
    expect(agentChoices("pi", { agents: {} }, undefined, said({ pi: { kind: "listed", models: [{ value: "a/b" }] } }))).toMatchObject({ typed: false });
  });

  test("an agent that has no list of its own keeps what the settings name and takes a typed model", () => {
    const catalog = said({ fake: { kind: "none" } });
    expect(agentChoices("fake", settings, undefined, catalog)).toMatchObject({ models: ["small"], typed: true });
  });
});

describe("the models in the forms and in a bot's chat", () => {
  test("the form to make a bot lists the models each agent says it has, and whether a model may be typed", async () => {
    const catalog = said({ fake: { kind: "listed", models: [{ value: "huge" }, { value: "large" }] }, pi: { kind: "none" } });
    const f = await withHome(catalog);
    const options = await f.api.readBotOptions();
    expect(options.agents.find((agent) => agent.name === "fake")).toMatchObject({ models: ["huge", "large", "small"], typed: false });
    expect(options.agents.find((agent) => agent.name === "pi")).toMatchObject({ models: [], typed: true });
    // The answer arrives later: the next reading has it, with no restart.
    catalog.answers["pi"] = { kind: "listed", models: [{ value: "opencode-go/glm-5" }, { value: "lmstudio/qwen/qwen3.6-27b" }] };
    const later = await f.api.readBotOptions();
    expect(later.agents.find((agent) => agent.name === "pi")).toMatchObject({ models: ["opencode-go/glm-5", "lmstudio/qwen/qwen3.6-27b"], typed: false });
    await f.stop();
  });

  test("a chat's choices are the same list; a model from it is chosen, saved for the chat and passed to the agent", async () => {
    const catalog = said({ fake: { kind: "listed", models: [{ value: "huge" }, { value: "large" }] } });
    const f = await httpFixture({ models: catalog });
    const chat = await f.api.readChat("bot-helper");
    expect(chat.settings?.options).toEqual({
      agents: ["fake", "pi"].map((name) => ({ name, access: ["plan", "edits", "full"], choosable: true })),
      botAccess: "edits",
      models: ["huge", "large", "small"],
      modelOptions: [{ value: "huge" }, { value: "large" }, { value: "small" }],
      typed: false,
      efforts: [],
      access: ["plan", "edits", "full"],
    });
    const chosen = await f.api.changeChatSettings("bot-helper", { model: "huge" });
    expect(chosen.model).toEqual({ value: "huge", isDefault: false });
    expect((await f.api.readChat("bot-helper")).settings?.model).toEqual({ value: "huge", isDefault: false });
    await f.api.sendMessage("bot-helper", { text: "hello" });
    const session = await f.adapter.session();
    expect(session.request).toMatchObject({ model: "huge" });
    session.end();
    await chatEvent(f, "bot-helper", "message", 2);
    expect((await refusal(f.api.changeChatSettings("bot-helper", { model: "gigantic" }))).message).toBe(
      '"gigantic" is not a model of fake: it has huge, large, small',
    );
    await f.stop();
  });

  test("an agent that has no list of its own is not held to one: a typed model is accepted and passed to the agent", async () => {
    const f = await httpFixture({ models: said({ fake: { kind: "none" } }) });
    expect((await f.api.readChat("bot-helper")).settings?.options).toMatchObject({ models: ["small"], typed: true });
    const chosen = await f.api.changeChatSettings("bot-helper", { model: "my-own-model" });
    expect(chosen.model).toEqual({ value: "my-own-model", isDefault: false });
    await f.api.sendMessage("bot-helper", { text: "hello" });
    const session = await f.adapter.session();
    expect(session.request).toMatchObject({ model: "my-own-model" });
    session.end();
    await chatEvent(f, "bot-helper", "message", 2);
    await f.stop();
  });

  test("a model typed for an agent whose list is still on its way is refused as before", async () => {
    const f = await httpFixture({ models: said({}) });
    expect((await refusal(f.api.changeChatSettings("bot-helper", { model: "huge" }))).message).toBe('"huge" is not a model of fake: it has small');
    await f.stop();
  });

  test("a list of hundreds of models is carried whole, in the agent's order", async () => {
    const many = Array.from({ length: 400 }, (_, at) => `provider/model-${String(at).padStart(3, "0")}`);
    const f = await withHome(said({ fake: { kind: "listed", models: many.map((value) => ({ value })) } }));
    const options = await f.api.readBotOptions();
    expect(options.agents.find((agent) => agent.name === "fake")?.models).toEqual([...many, "small"]);
    const chosen = await f.api.changeChatSettings("bot-helper", { model: "provider/model-399" });
    expect(chosen.model).toEqual({ value: "provider/model-399", isDefault: false });
    await f.stop();
  });

  test("a model of the list is saved on a bot and passed to the agent", async () => {
    const f = await withHome(said({ fake: { kind: "listed", models: [{ value: "huge" }, { value: "large" }] } }));
    const made = await f.api.makeBot({ name: "Mine", agent: "fake", model: "huge" });
    expect(made.model).toBe("huge");
    expect((await f.api.readChat(made.chat)).settings?.options.models).toEqual(["huge", "large", "small"]);
    await f.api.sendMessage(made.chat, { text: "hello" });
    const session = await f.adapter.session();
    expect(session.request).toMatchObject({ model: "huge" });
    session.end();
    await chatEvent(f, made.chat, "message", 2);
    const other = await f.api.changeBot(made.id, { model: "large" });
    expect(other.model).toBe("large");
    await f.stop();
  });

  test("the names the agent gives travel beside the values; what is stored, sent and passed to the agent stays the value", async () => {
    const catalog = said({
      fake: {
        kind: "listed",
        models: [
          { value: "huge", displayName: "Huge" },
          { value: "small", displayName: "Small" },
          { value: "large", displayName: "Large" },
        ],
      },
    });
    const f = await withHome(catalog);
    const options = await f.api.readBotOptions();
    expect(options.agents.find((agent) => agent.name === "fake")).toMatchObject({
      models: ["huge", "small", "large"],
      modelOptions: [
        { value: "huge", displayName: "Huge" },
        { value: "small", displayName: "Small" },
        { value: "large", displayName: "Large" },
      ],
    });
    const chat = await f.api.readChat("bot-helper");
    expect(chat.model).toBe("small");
    expect(chat.modelDisplayName).toBe("Small");
    expect(chat.settings?.model).toEqual({ value: "small", displayName: "Small", isDefault: true });
    const chosen = await f.api.changeChatSettings("bot-helper", { model: "huge" });
    expect(chosen.model).toEqual({ value: "huge", displayName: "Huge", isDefault: false });
    expect((await f.api.readBot("helper")).model).toBe("small");
    await f.api.sendMessage("bot-helper", { text: "hello" });
    const session = await f.adapter.session();
    expect(session.request).toMatchObject({ model: "huge" });
    session.end();
    await chatEvent(f, "bot-helper", "message", 2);
    const task = await f.api.openTask("alpha", { title: "Named", text: "do it", model: "small" });
    expect(task.model).toBe("small");
    expect(task.modelDisplayName).toBe("Small");
    expect((await f.api.readTask(task.id)).modelDisplayName).toBe("Small");
    expect((await f.api.listTasks()).tasks.find((item) => item.id === task.id)?.modelDisplayName).toBe("Small");
    expect((await f.api.readAgentSettings()).agents.find((agent) => agent.name === "fake")?.modelDisplayName).toBe("Small");
    await f.stop();
  });
});
