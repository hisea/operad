// Headless tests of a bot's chat on the phone (`nsh test botmenu.test.tsx`): the ring and the sheet of model, effort,
// access and context used; the search of the models; the commands "/" lists; the line where a new session begins; and
// a proposal for the bot's memory, answered in the chat. The words and the logic are the desktop's. The server is a
// stand-in (./stand-in.ts) and the keychain a map.
import { expect, test, type App, type LayoutTreeNode } from "nsh/test";
import { openPhone } from "./test-app";
import { WORD_TABLES } from "../../desktop/src/logic/words";
import { chatIn, event, makeStandIn, type StandIn } from "./stand-in";
import { chat, message } from "../../desktop/test/fixtures";
import type { Chat, ChatSettings } from "../../desktop/src/api/operad-api";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const CHAT = "chat-b1";

function openApp(w: StandIn, languages?: string[]): Promise<App> {
  return openPhone("./tab-check.tsx", w, {
    clock: { time: NOW },
    languages,
  });
}

const person = (id: string, text: string) => message(id, text, { from: "person", time: NOW - 600_000 });
const agent = (id: string, text: string) => message(id, text, { time: NOW - 300_000 });

const own = (value?: string) => ({ ...(value === undefined ? {} : { value }), isDefault: value === undefined });

const SETTINGS: ChatSettings = {
  model: own(),
  effort: own(),
  access: own(),
  options: {
    models: ["anthropic/claude-opus-5", "anthropic/claude-sonnet-5", "openai/gpt-6"],
    modelOptions: [
      { value: "anthropic/claude-opus-5", displayName: "Opus 5.6" },
      { value: "anthropic/claude-sonnet-5", displayName: "Sonnet 5.6" },
      { value: "openai/gpt-6" },
    ],
    typed: false,
    efforts: ["low", "high"],
    access: ["plan", "edits", "full"],
  },
};

function world(extra: Partial<Chat> = {}): StandIn {
  const w = makeStandIn();
  w.chats[CHAT] = chat({
    id: CHAT,
    model: "anthropic/claude-opus-5",
    context: { used: 76_000, window: 200_000 },
    settings: SETTINGS,
    messages: [person("m1", "Anything tomorrow?"), agent("m2", "A review at ten.")],
    ...extra,
  });
  return w;
}

async function openBot(w: StandIn, languages?: string[]): Promise<App> {
  const app = await openApp(w, languages);
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
  await app.press("id:topic-row:main");
  await app.waitFor("id:draft");
  return app;
}

const patches = (w: StandIn) => w.posts.filter((post) => post.path === `/v1/chats/${CHAT}/settings`).map((post) => JSON.parse(post.body) as unknown);

/** The server takes a choice and answers what the chat runs with. */
function takes(w: StandIn, answer: Record<string, unknown>): void {
  w.answers[`/v1/chats/${CHAT}/settings`] = () => ({ body: { ...SETTINGS, ...answer } });
}

test("the model sheet and its list show the agent's names, search both name and value, and show values when names repeat", async () => {
  const w = world();
  const app = await openBot(w);
  await app.press("id:chat-menu");
  await app.waitFor("id:chat-sheet");
  expect(app.accessibility("id:menu:model")?.label).toBe("Model, Opus 5.6");
  await app.press("id:menu:model");
  await app.waitFor("id:list:model");
  expect(app.texts()).toContain("Opus 5.6");
  expect(app.texts()).toContain("anthropic/claude-opus-5");
  await app.type("id:model-search", "Sonnet 5.6");
  await app.waitFor("id:choice:model:openai/gpt-6", { state: "gone" });
  expect(app.shows("id:choice:model:anthropic/claude-sonnet-5")).toBe(true);
  await app.clear("id:model-search");
  await app.type("id:model-search", "openai/gpt-6");
  expect(app.shows("id:choice:model:openai/gpt-6")).toBe(true);
  expect(app.shows("id:choice:model:anthropic/claude-opus-5")).toBe(false);
});

test("model rows: no name, a name, and two models with one name", async () => {
  const w = world();
  const read = chatIn(w, CHAT);
  w.chats[CHAT] = {
    ...read,
    settings: {
      ...SETTINGS,
      options: {
        ...SETTINGS.options,
        models: ["xai/grok-4.7", "anthropic/claude-opus-5", "a/one", "b/two"],
        modelOptions: [
          { value: "xai/grok-4.7" },
          { value: "anthropic/claude-opus-5", displayName: "Opus 5.6" },
          { value: "a/one", displayName: "Opus" },
          { value: "b/two", displayName: "Opus" },
        ],
      },
    },
  };
  const app = await openBot(w);
  await app.press("id:chat-menu");
  await app.waitFor("id:chat-sheet");
  await app.press("id:menu:model");
  await app.waitFor("id:list:model");
  expect(app.texts()).toContain("xai");
  expect(app.accessibility("id:choice:model:xai/grok-4.7")?.label).toBe("grok-4.7");
  expect(app.accessibility("id:choice:model:anthropic/claude-opus-5")?.label).toBe("Opus 5.6, anthropic/claude-opus-5");
  expect(app.accessibility("id:choice:model:a/one")?.label).toBe("Opus, a/one");
  expect(app.accessibility("id:choice:model:b/two")?.label).toBe("Opus, b/two");
});

test("two models with the same name both show their value too", async () => {
  const w = world();
  const read = chatIn(w, CHAT);
  w.chats[CHAT] = {
    ...read,
    settings: {
      ...SETTINGS,
      options: {
        ...SETTINGS.options,
        models: ["anthropic/claude-opus-5", "openai/opus"],
        modelOptions: [
          { value: "anthropic/claude-opus-5", displayName: "Opus" },
          { value: "openai/opus", displayName: "Opus" },
        ],
      },
    },
  };
  const app = await openBot(w);
  await app.press("id:chat-menu");
  await app.waitFor("id:chat-sheet");
  await app.press("id:menu:model");
  await app.waitFor("id:list:model");
  expect(app.texts()).toContain("anthropic/claude-opus-5");
  expect(app.texts()).toContain("openai/opus");
});

test("the ring beside Add a file opens a sheet with the model, the effort, the access and the context used", async () => {
  const app = await openBot(world());
  expect(app.shows("id:context-ring")).toBe(true);
  expect(app.accessibility("id:chat-menu")?.label).toBe("Agent, Model, Effort, Access, Context used: 38%");
  await app.press("id:chat-menu");
  await app.waitFor("id:chat-sheet");
  expect(app.accessibility("id:menu:model")?.label).toBe("Model, Opus 5.6");
  expect(app.accessibility("id:menu:effort")?.label).toBe("Effort, Default");
  expect(app.accessibility("id:menu:access")?.label).toBe("Access, Default");
  expect(app.texts()).toContain("Context used");
  expect(app.texts()).toContain("38%");
  // A line between each row and the next, and one above the context.
  const lines = (node: LayoutTreeNode): number => (node.testID === "hairline" ? 1 : 0) + node.children.reduce((sum, child) => sum + lines(child), 0);
  expect((await app.layoutTree()).reduce((sum, node) => sum + lines(node), 0)).toBe(3);
});

test("a model chosen in the sheet is set for this chat only, and the sheet closes", async () => {
  const w = world();
  takes(w, { model: own("openai/gpt-6") });
  const app = await openBot(w);
  await app.press("id:chat-menu");
  await app.press("id:menu:model");
  await app.waitFor("id:list:model");
  expect(app.shows("id:check:choice:model:default")).toBe(true);
  expect(app.texts()).toContain("openai");
  await app.press("id:choice:model:openai/gpt-6");
  await app.waitFor("id:chat-sheet", { state: "gone" });
  expect(patches(w)).toEqual([{ model: "openai/gpt-6" }]);
  await app.press("id:chat-menu");
  await app.waitFor("id:menu:model");
  expect(app.accessibility("id:menu:model")?.label).toBe("Model, gpt-6");
});

test("Search models keeps the models that match, and Return takes the best one", async () => {
  const w = world();
  takes(w, { model: own("anthropic/claude-sonnet-5") });
  const app = await openBot(w);
  await app.press("id:chat-menu");
  await app.press("id:menu:model");
  expect(app.accessibility("id:model-search")?.label).toBe("Search models");
  await app.type("id:model-search", "sonn");
  await app.waitFor("id:choice:model:anthropic/claude-opus-5", { state: "gone" });
  expect(app.shows("id:choice:model:default")).toBe(false);
  expect(app.shows("id:choice:model:openai/gpt-6")).toBe(false);
  await app.submit("id:model-search");
  await app.waitFor("id:chat-sheet", { state: "gone" });
  expect(patches(w)).toEqual([{ model: "anthropic/claude-sonnet-5" }]);
});

test("effort and access have their lists, the access levels with their lines, and Back returns to the three rows", async () => {
  const w = world();
  takes(w, { access: own("plan") });
  const app = await openBot(w);
  await app.press("id:chat-menu");
  await app.press("id:menu:effort");
  expect(app.shows("id:choice:effort:high")).toBe(true);
  await app.press("id:list-back");
  await app.press("id:menu:access");
  expect(app.texts()).toContain("Reads files and runs read-only commands. Asks before it writes.");
  await app.press("id:choice:access:plan");
  await app.waitFor("id:chat-sheet", { state: "gone" });
  expect(patches(w)).toEqual([{ access: "plan" }]);
});

test("an agent that works only with full access dims the other levels and says why", async () => {
  const app = await openBot(world({ settings: { ...SETTINGS, options: { ...SETTINGS.options, access: ["full"] } } }));
  await app.press("id:chat-menu");
  await app.press("id:menu:access");
  expect(app.accessibility("id:choice:access:plan")?.disabled).toBe(true);
  expect(app.accessibility("id:choice:access:full")?.disabled).toBe(false);
  expect(app.texts()).toContain("claude works only with full access.");
});

test("a refused choice says why under the field", async () => {
  const w = world();
  w.answers[`/v1/chats/${CHAT}/settings`] = () => ({ status: 409, body: { message: "the model is gone" } });
  const app = await openBot(w);
  await app.press("id:chat-menu");
  await app.press("id:menu:model");
  await app.press("id:choice:model:openai/gpt-6");
  await app.waitFor("text:the model is gone");
});

test("without settings from the server the ring only shows, and without numbers there is no ring but the button stays", async () => {
  const old = await openBot(world({ settings: undefined }));
  expect(old.shows("id:context-ring")).toBe(true);
  expect(old.shows("id:chat-menu")).toBe(false);
  old.dispose();
  const app = await openBot(world({ context: undefined }));
  expect(app.shows("id:context-ring")).toBe(false);
  expect(app.accessibility("id:chat-menu")?.label).toBe("Agent, Model, Effort, Access");
});

test('"/" lists the commands above the field, what is typed narrows it, and nothing is sent', async () => {
  const w = world();
  const app = await openBot(w);
  await app.type("id:draft", "/");
  await app.waitFor("id:commands");
  expect(app.shows("id:command:/model")).toBe(true);
  expect(app.shows("id:command:/effort")).toBe(true);
  expect(app.shows("id:command:/new")).toBe(true);
  expect(app.shows("id:command:/reflect")).toBe(true);
  expect(app.shows("id:command:/review")).toBe(false);
  // The list is a menu's ground: the first row, which Return runs, has ink at 10%.
  expect(app.viewStyle("id:command:/model")?.backgroundColor?.slice(7)).toBe("1a");
  expect(app.viewStyle("id:command:/effort")?.backgroundColor).toBeUndefined();
  expect(app.texts()).toContain("Choose the model");
  expect(app.texts()).toContain("Choose the effort");
  expect(app.texts()).toContain("New topic");
  expect(app.texts()).toContain("Read the recent chats and propose what to remember.");
  await app.type("id:draft", "e");
  await app.waitFor("id:command:/model", { state: "gone" });
  expect(app.shows("id:command:/effort")).toBe(true);
  await app.press("id:command:/effort");
  await app.waitFor("id:list:effort");
  expect(app.value("id:draft") ?? "").toBe("");
  expect(app.shows("id:commands")).toBe(false);
  expect(w.posts.filter((post) => post.path === `/v1/chats/${CHAT}/messages`)).toHaveLength(0);
});

test('Return on "/model" opens the list of models; a text that is no command is sent as it is', async () => {
  const w = world();
  w.answers[`/v1/chats/${CHAT}/messages`] = () => ({ body: { chat: CHAT, delivered: true, message: person("m3", "/usr is full") } });
  const app = await openBot(w);
  await app.type("id:draft", "/model");
  await app.submit("id:draft");
  await app.waitFor("id:list:model");
  await app.press("id:list-back");
  await app.press("id:menu:model");
  expect(w.posts).toHaveLength(0);
});

test('a line that only begins with "/" is sent', async () => {
  const w = world();
  w.answers[`/v1/chats/${CHAT}/messages`] = () => ({ body: { chat: CHAT, delivered: true, message: person("m3", "/usr is full") } });
  const app = await openBot(w);
  await app.type("id:draft", "/usr is full");
  expect(app.shows("id:commands")).toBe(false);
  await app.submit("id:draft");
  await app.waitFor("id:message:m3");
  expect(app.shows("id:list:effort")).toBe(false);
});

test('"/reflect" starts reflecting on the bot and sends nothing; "/review" and an unknown command are ordinary text, not effort', async () => {
  const w = world();
  w.answers["/v1/bots/b1/review"] = () => ({ body: { started: true } });
  w.answers[`/v1/chats/${CHAT}/messages`] = (body) => {
    const text = (JSON.parse(body) as { text?: string }).text ?? "";
    return { body: { chat: CHAT, delivered: true, message: person("m-sent", text) } };
  };
  const app = await openBot(w);
  await app.type("id:draft", "/ref");
  await app.waitFor("id:command:/reflect");
  await app.press("id:command:/reflect");
  await app.waitUntil(() => w.posts.some((post) => post.path === "/v1/bots/b1/review"));
  expect(w.posts.filter((post) => post.path === `/v1/chats/${CHAT}/messages`)).toHaveLength(0);
  expect(app.shows("id:list:effort")).toBe(false);
  expect(app.value("id:draft") ?? "").toBe("");
  await app.type("id:draft", "/review");
  expect(app.shows("id:commands")).toBe(false);
  await app.submit("id:draft");
  await app.waitFor("id:message:m-sent");
  expect(app.shows("id:list:effort")).toBe(false);
  expect(w.posts.filter((post) => post.path === `/v1/chats/${CHAT}/messages`).map((post) => JSON.parse(post.body))).toEqual([{ text: "/review" }]);
  await app.type("id:draft", "/zzz");
  expect(app.shows("id:commands")).toBe(false);
  await app.submit("id:draft");
  await app.waitUntil(() => w.posts.filter((post) => post.path === `/v1/chats/${CHAT}/messages`).length === 2);
  expect(app.shows("id:list:effort")).toBe(false);
  expect(w.posts.filter((post) => post.path === "/v1/bots/b1/review")).toHaveLength(1);
});

test('"/reflect" refused says why under the field', async () => {
  const w = world();
  w.answers["/v1/bots/b1/review"] = () => ({ status: 409, body: { message: "Bots cannot reflect on this server." } });
  const app = await openBot(w);
  await app.type("id:draft", "/reflect");
  await app.submit("id:draft");
  await app.waitFor("id:send-refusal");
  expect(app.texts()).toContain("Bots cannot reflect on this server.");
  expect(app.shows("id:list:effort")).toBe(false);
});

test('"/new" makes a topic of the bot and opens it', async () => {
  const w = world();
  const topic = { chat: "bot-b1.x1", bot: "b1", title: undefined, lastAt: NOW, fromTelegram: false, closed: false };
  w.answers["/v1/bots/b1/topics"] = () => ({ body: topic });
  w.chats["bot-b1.x1"] = chat({ id: "bot-b1.x1", messages: [], lastEventId: "1" });
  const app = await openBot(w);
  await app.type("id:draft", "/new");
  await app.press("id:command:/new");
  await app.waitFor("id:topic-empty");
  expect(w.posts.filter((post) => post.path === "/v1/bots/b1/topics")).toHaveLength(1);
});

test('a bot\'s own chat opened from a question of the Inbox has the topic sheet, and "/new" makes a topic of that bot', async () => {
  const question = { id: "q1", text: "Which one?", choices: [{ label: "The first" }], freeText: false, multiple: false, askedAt: NOW };
  const w = world({ questions: [question] });
  w.inbox = () => ({ body: { items: [{ kind: "question", chat: CHAT, question }] } });
  w.answers[`/v1/chats/${CHAT}/questions/q1/answer`] = () => ({ body: {} });
  const topic = { chat: "bot-b1.x1", bot: "b1", title: undefined, lastAt: NOW, fromTelegram: false, closed: false };
  w.answers["/v1/bots/b1/topics"] = () => ({ body: topic });
  w.chats["bot-b1.x1"] = chat({ id: "bot-b1.x1", messages: [], lastEventId: "1" });
  const app = await openApp(w);
  await app.waitFor("id:row:question:chat-b1:q1");
  await app.press("id:row:question:chat-b1:q1");
  await app.waitFor("id:question-card:q1");
  await app.press("id:choice:q1:0");
  await app.waitFor("id:draft");
  // It is the bot's own chat: its bot's name at the top, and no title of a chat.
  expect(app.shows("id:owner-name")).toBe(true);
  expect(app.texts().slice(0, 3)).toEqual(["Inbox", "Telegram", "Anything tomorrow?"]);
  expect(app.shows("id:chat-header")).toBe(false);
  await app.type("id:draft", "/new");
  await app.press("id:command:/new");
  await app.waitFor("id:topic-empty");
  expect(w.posts.filter((post) => post.path === "/v1/bots/b1/topics")).toHaveLength(1);
  await app.press("id:back");
  await app.waitFor("id:message:m2");
  await app.press("id:more");
  await app.waitFor("id:choice:settings");
  expect(app.shows("id:choice:new")).toBe(false);
});

test("a line says New chat where a new session of the chat begins", async () => {
  const app = await openBot(world({ messages: [person("m1", "Anything tomorrow?"), { ...agent("m2", "A review at ten."), newSession: true }] }));
  await app.waitFor("id:session-begins");
  expect(app.texts()).toContain("New chat");
});

test("a proposal for the bot's memory is a question in the chat, with the lines that change, answered there", async () => {
  const text = "Change memory file topics/tea.md of Telegram?\n\nYou told me.\n\ntopics/tea.md\n- 90 degrees\n+ 85 degrees";
  const w = world({ questions: [{ id: "q1", text, choices: [{ label: "Apply" }, { label: "Decline" }], freeText: false, multiple: false, askedAt: NOW }] });
  w.answers[`/v1/chats/${CHAT}/answers`] = () => ({ body: {} });
  w.answers[`/v1/chats/${CHAT}/questions/q1/answer`] = () => ({ body: {} });
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
  await app.press("id:topic-row:main");
  await app.waitFor("id:question-card:q1");
  expect(app.texts()).toContain(text);
  await app.press("id:choice:q1:0");
  await app.waitFor("id:question-card:q1", { state: "gone" });
  expect(w.posts.some((post) => post.path.includes("q1") || post.body.includes("q1"))).toBe(true);
});

test("in Chinese the sheet and the commands say the desktop's words", async () => {
  const app = await openBot(world(), ["zh-Hans-CN"]);
  await app.type("id:draft", "/");
  await app.waitFor("text:选择模型");
  await app.clear("id:draft");
  await app.type("id:draft", "/reflect");
  await app.waitFor("id:command:/reflect");
  expect(app.texts()).toContain("读最近的对话，提议该记住什么。");
  await app.clear("id:draft");
  await app.press("id:chat-menu");
  await app.waitFor("text:已用上下文");
});

test("the memory settings words are the desktop's in English and the same Chinese on the phone", () => {
  expect([WORD_TABLES.en.reviewAutomatically, WORD_TABLES.en.reviewAutomaticallyLine, WORD_TABLES.en.reviewNow]).toEqual([
    "Reflect automatically",
    "Reflecting reads the recent chats and proposes what to remember. At most 4 times a day.",
    "Reflect now",
  ]);
  expect([WORD_TABLES["zh-Hans"].reviewAutomatically, WORD_TABLES["zh-Hans"].reviewAutomaticallyLine, WORD_TABLES["zh-Hans"].reviewNow]).toEqual([
    "自动回顾",
    "回顾会读最近的对话，提议该记住什么。每天最多 4 次。",
    "立即回顾",
  ]);
});

test("an event of the stream changes the context used on the ring", async () => {
  const w = world();
  w.chatStreams[CHAT] = { body: "", parts: [{ delay: 1_000, body: event(6, { type: "message", message: { ...agent("m3", "And at noon."), context: { used: 180_000, window: 200_000 } } }) }] };
  const app = await openBot(w);
  await app.clock?.runFor(2_000);
  await app.waitUntil(() => app.accessibility("id:chat-menu")?.label?.endsWith("90%") === true);
});

test("a list of models that arrives while the sheet is open is shown in it, without opening it again", async () => {
  const w = world();
  w.streams = [{ body: "", parts: [{ delay: 5_000, body: `id: 1\ndata: ${JSON.stringify({ type: "agents" })}\n\n` }] }];
  const app = await openBot(w);
  await app.press("id:chat-menu");
  await app.waitFor("id:chat-sheet");
  await app.press("id:menu:model");
  await app.waitFor("id:list:model");
  expect(app.shows("id:choice:model:xai/grok-4.7")).toBe(false);
  w.chats[CHAT] = { ...chatIn(w, CHAT), settings: { ...SETTINGS, options: { ...SETTINGS.options, models: [...SETTINGS.options.models, "xai/grok-4.7"] } } };
  await app.clock?.runFor(6_000);
  await app.waitFor("id:choice:model:xai/grok-4.7");
});

test('"/" lists the skills after the commands, choosing one only puts its name in the field, and a long list scrolls', async () => {
  const w = world();
  w.skills = [{ name: "pdf", description: "Reads PDF files." }, ...Array.from({ length: 20 }, (_, index) => ({ name: `skill-${index}` }))];
  const app = await openBot(w);
  await app.type("id:draft", "/");
  await app.waitFor("id:command:/pdf");
  expect(app.shows("id:command:/pdf >> text:Reads PDF files.")).toBe(true);
  expect(app.layout("id:command:/pdf")?.y ?? 0).toBeGreaterThan(app.layout("id:command:/reflect")?.y ?? 0);
  expect(app.layout("id:command-rows")?.height ?? 999).toBeLessThanOrEqual(264);
  await app.type("id:draft", "pd");
  await app.waitFor("id:command:/model", { state: "gone" });
  await app.press("id:command:/pdf");
  await app.waitFor("id:commands", { state: "gone" });
  expect(app.value("id:draft")).toBe("/pdf ");
  await app.keyboard.press("x");
  expect(app.value("id:draft")).toBe("/pdf x");
  expect(w.posts).toHaveLength(0);
});

const AGENT_SETTINGS: ChatSettings = {
  ...SETTINGS,
  agent: { value: "claude", isDefault: true },
  options: {
    ...SETTINGS.options,
    botAccess: "edits",
    agents: [
      { name: "claude", access: ["plan", "edits", "full"], choosable: true },
      { name: "pi", access: ["plan", "edits", "full"], choosable: true },
      { name: "codex", access: ["full"], choosable: false },
      { name: "agy", access: ["plan", "full"], choosable: false },
    ],
  },
};

test("Agent is the first row of the sheet; its choices have the marks, one the access cannot be carried by is dimmed with why", async () => {
  const w = world({ settings: AGENT_SETTINGS });
  w.answers[`/v1/chats/${CHAT}/settings`] = () => ({ body: { ...AGENT_SETTINGS, agent: { value: "pi", isDefault: false } } });
  const app = await openBot(w);
  await app.press("id:chat-menu");
  await app.waitFor("id:menu:agent");
  expect(app.layout("id:menu:agent")?.y ?? 0).toBeLessThan(app.layout("id:menu:model")?.y ?? 0);
  expect(app.accessibility("id:menu:agent")?.label).toBe("Agent, claude");
  await app.press("id:menu:agent");
  await app.waitFor("id:list:agent");
  expect(app.shows("id:agent-mark:pi")).toBe(true);
  expect(app.accessibility("id:choice:agent:codex")?.disabled).toBe(true);
  expect(app.texts()).toContain("codex works only with full access.");
  expect(app.texts()).toContain('agy does not support this bot\'s access, "Edit its folder".');
  await app.press("id:choice:agent:pi");
  await app.waitFor("id:chat-sheet", { state: "gone" });
  expect(patches(w)).toEqual([{ agent: "pi" }]);
  await app.press("id:chat-menu");
  await app.waitFor("id:menu:agent");
  expect(app.accessibility("id:menu:agent")?.label).toBe("Agent, pi");
});

test("on the phone a message refused for an agent this computer does not have says so in the app's words", async () => {
  const w = world({ settings: AGENT_SETTINGS });
  w.answers[`/v1/chats/${CHAT}/messages`] = () => ({ status: 409, body: { message: 'this server does not run an agent named "codex"', field: "agent" } });
  const app = await openBot(w);
  await app.type("id:draft", "hello");
  await app.press("id:send");
  await app.waitFor("text:codex is not installed on this computer.");
  expect(app.value("id:draft")).toBe("hello");
});
