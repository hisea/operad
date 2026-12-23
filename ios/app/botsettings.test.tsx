// Headless tests of a bot's settings on the phone (`nsh test botsettings.test.tsx`): opened from the "⋯" of the bot's
// chat, the switches of reflecting and Dreaming with their lines, the buttons that start one now, and a refusal under
// its own row, in English and in Chinese. The server is a stand-in (./stand-in.ts); the words are the desktop's.
import { expect, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import { makeStandIn, type StandIn } from "./stand-in";
import { bot, chat, message } from "../../desktop/test/fixtures";

const CHAT = "bot-b1";

function world(): StandIn {
  const w = makeStandIn();
  w.bots = [bot({ name: "Research", chat: CHAT })];
  w.topics["b1"] = [];
  w.chats[CHAT] = chat({ id: CHAT, messages: [message("m1", "Hello", { from: "person" })], lastEventId: "1" });
  w.answers["/v1/bots/b1"] = (body) => {
    w.bots = w.bots.map((bot) => ({ ...bot, ...(JSON.parse(body) as Record<string, unknown>) }));
    return { body: w.bots[0] };
  };
  w.answers["/v1/bots/b1/review"] = () => ({ status: 202, body: { started: true } });
  w.answers["/v1/bots/b1/dreaming"] = () => ({ status: 202, body: { started: true } });
  return w;
}

async function openSettings(w: StandIn, languages?: string[]): Promise<App> {
  const app = await openPhone("./tab-check.tsx", w, {
    languages,
  });
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.waitFor("id:owner:bot:b1");
  await app.press("id:owner:bot:b1");
  await app.press("id:topic-row:main");
  await app.waitFor("id:message:m1");
  await app.press("id:more");
  await app.press("id:choice:settings");
  await app.waitFor("id:bot-settings");
  return app;
}

const changes = (w: StandIn): unknown[] => w.posts.filter((post) => post.path === "/v1/bots/b1").map((post) => JSON.parse(post.body) as unknown);
const started = (w: StandIn): string[] => w.calls.filter((call) => call.method === "POST").map((call) => call.path);

for (const [language, words] of [
  [
    undefined,
    {
      settings: "Settings",
      memory: "Memory",
      reflect: "Reflect automatically",
      reflectNow: "Reflect now",
      dreaming: "Dreaming",
      line: "Once a night at 03:30, Dreaming looks at the bot's memory and proposes how to tidy it.",
      dreamNow: "Dream now",
    },
  ],
  [["zh-Hans"], { settings: "设置", memory: "记忆", reflect: "自动回顾", reflectNow: "立即回顾", dreaming: "梦境整理", line: "每天凌晨 3:30 看一遍 Bot 的记忆，提议怎么整理。", dreamNow: "立即整理" }],
] as const) {
  test(`${language === undefined ? "English" : "Chinese"}: Settings in the "⋯" of a bot's chat opens its Memory: reflecting and Dreaming, each off, with its line and its button, and the way back is the chat`, async () => {
    const app = await openSettings(world(), language === undefined ? undefined : [...language]);
    await app.waitFor("id:row:dreaming");
    const texts = app.texts();
    for (const word of Object.values(words)) expect(texts).toContain(word);
    expect(app.accessibility("id:review-switch")).toMatchObject({ role: "switch", label: words.reflect, checked: "false" });
    expect(app.accessibility("id:dreaming-switch")).toMatchObject({ role: "switch", label: words.dreaming, checked: "false" });
    expect(app.accessibility("id:back")?.label).toContain("Research");
    await app.press("id:back");
    await app.waitFor("id:message:m1");
    expect(app.shows("id:bot-settings")).toBe(false);
  });
}

test("the Dreaming switch sends the change at once, alone, and the server's answer keeps it on", async () => {
  const w = world();
  const app = await openSettings(w);
  await app.waitFor("id:dreaming-switch");
  await app.press("id:dreaming-switch");
  await app.waitUntil(() => changes(w).length === 1);
  expect(changes(w)).toEqual([{ dreaming: true }]);
  await app.waitUntil(() => app.accessibility("id:dreaming-switch")?.checked === "true");
  expect(app.accessibility("id:review-switch")?.checked).toBe("false");
  await app.press("id:review-switch");
  await app.waitUntil(() => changes(w).length === 2);
  expect(changes(w)[1]).toEqual({ autoReview: true });
});

test("Dream now and Reflect now start each its own; a refusal stands under Dreaming until the next press", async () => {
  const w = world();
  const app = await openSettings(w);
  await app.waitFor("id:dreaming-now");
  w.answers["/v1/bots/b1/dreaming"] = () => ({ status: 409, body: { message: "Answer what Dreaming proposed before it runs again." } });
  await app.press("id:dreaming-now");
  await app.waitFor("id:problem:dreaming");
  expect(app.texts()).toContain("Answer what Dreaming proposed before it runs again.");
  expect(app.shows("id:problem:review")).toBe(false);
  w.answers["/v1/bots/b1/dreaming"] = () => ({ status: 202, body: { started: true } });
  await app.press("id:dreaming-now");
  await app.waitFor("id:problem:dreaming", { state: "gone" });
  await app.press("id:review-now");
  await app.waitUntil(() => started(w).length === 3);
  expect(started(w)).toEqual(["/v1/bots/b1/dreaming", "/v1/bots/b1/dreaming", "/v1/bots/b1/review"]);
});

test("when the stream says an agent's list of models arrived, the page reads the choices again", async () => {
  const w = world();
  w.streams = [{ body: "", parts: [{ delay: 5_000, body: `id: 1\ndata: ${JSON.stringify({ type: "agents" })}\n\n` }] }];
  const app = await openPhone("./tab-check.tsx", w, { clock: {} });
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
  await app.press("id:topic-row:main");
  await app.waitFor("id:message:m1");
  await app.press("id:more");
  await app.press("id:choice:settings");
  await app.waitFor("id:row:dreaming");
  expect(w.optionsReads).toBe(1);
  await app.clock?.runFor(6_000);
  await app.waitUntil(() => w.optionsReads === 2);
  expect(app.shows("id:row:dreaming")).toBe(true);
});

test("a read that fails says why, and Try again reads again", async () => {
  const w = world();
  const bots = w.bots;
  const app = await openSettings(w);
  await app.waitFor("id:row:dreaming");
  await app.press("id:back");
  w.bots = [];
  await app.press("id:more");
  await app.press("id:choice:settings");
  await app.waitFor("id:bot-settings-failed");
  expect(app.texts()).toContain("no such bot");
  w.bots = bots;
  await app.press("id:retry-bot-settings");
  await app.waitFor("id:row:dreaming");
});
