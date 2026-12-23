// Headless tests of a bot's page and its topics on the phone (`nsh test topics.test.tsx`): the list with its tasks,
// topics and scheduled tasks, the chat a server without that list still gives, a topic's page with its "⋯" sheet, Rename, Close topic, the closed ones with "Open again",
// a new topic and the Telegram mark, in English and in Chinese. The server is a stand-in (./stand-in.ts) and the
// keychain a map; every word here is the desktop's.
import { expect, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import { event, makeStandIn, type StandIn } from "./stand-in";
import { bot, chat, message } from "../../desktop/test/fixtures";
import type { Message, TaskState, TaskSummary, Topic } from "../../desktop/src/api/operad-api";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const MINUTE = 60_000;
const MAIN = "chat-b1";
const NOTES = "bot-b1.topic-1";
const TEA = "bot-b1.telegram-7-9";
const OLD = "bot-b1.topic-2";
const MADE = "bot-b1.topic-3";

function openApp(w: StandIn, languages?: string[]): Promise<App> {
  return openPhone("./tab-check.tsx", w, {
    clock: { time: NOW },
    languages,
  });
}

/** The time of day a row says for something `minutes` ago, today. */
function clockAt(minutes: number): string {
  const at = new Date(NOW - minutes * MINUTE);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

const topic = (chat: string, title: string | undefined, minutes: number, extra: Partial<Topic> = {}): Topic => ({
  chat,
  bot: "b1",
  ...(title === undefined ? {} : { title }),
  lastAt: NOW - minutes * MINUTE,
  fromTelegram: false,
  closed: false,
  ...extra,
});

const says = (id: string, from: "person" | "agent", text: string, minutes: number) => message(id, text, { from, time: NOW - minutes * MINUTE });

const chatOf = (w: StandIn, id: string, messages: readonly Message[]): void => {
  w.chats[id] = chat({ id, messages, lastEventId: "1" });
};

/** A bot with its own chat, two open topics (one from Telegram), one closed; the server keeps what is done to them. */
function world(): StandIn {
  const w = makeStandIn();
  w.bots = [bot({ name: "Research", chat: MAIN })];
  w.topics["b1"] = [
    topic(TEA, "Tea", 30, { fromTelegram: true, lastLine: "Noted: white tea, 85 degrees." }),
    topic(NOTES, "Release notes", 90, { lastLine: "Here is a first draft." }),
    topic(OLD, "Old laptop", 600, { closed: true, lastLine: "Sold, nothing left to do." }),
  ];
  chatOf(w, MAIN, [says("m1", "person", "What merged?", 6), says("m2", "agent", "Three merges yesterday.\nThe Tasks filter has three pills.", 5)]);
  chatOf(w, NOTES, [says("m3", "person", "Write the release notes", 90)]);
  chatOf(w, TEA, [says("m4", "person", "Remember the white tea", 30)]);
  chatOf(w, MADE, []);
  const change = (chat: string, next: (now: Topic) => Topic) => () => {
    w.topics["b1"] = (w.topics["b1"] ?? []).map((one) => (one.chat === chat ? next(one) : one));
    return { body: w.topics["b1"].find((one) => one.chat === chat) };
  };
  for (const chat of [NOTES, TEA, OLD]) {
    w.answers[`/v1/chats/${chat}/close`] = change(chat, (now) => ({ ...now, closed: true }));
    w.answers[`/v1/chats/${chat}/open`] = change(chat, (now) => ({ ...now, closed: false }));
    w.answers[`/v1/chats/${chat}/rename`] = (body) => change(chat, (now) => ({ ...now, title: (JSON.parse(body) as { title: string }).title }))();
  }
  w.answers["/v1/bots/b1/topics"] = () => {
    const made = topic(MADE, undefined, 0);
    w.topics["b1"] = [made, ...(w.topics["b1"] ?? [])];
    return { body: made };
  };
  return w;
}

async function openBot(w: StandIn, languages?: string[]): Promise<App> {
  const app = await openApp(w, languages);
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.waitFor("id:owner:bot:b1");
  await app.press("id:owner:bot:b1");
  return app;
}

async function openList(w: StandIn, languages?: string[]): Promise<App> {
  const app = await openBot(w, languages);
  await app.waitFor("id:topic-row:main");
  return app;
}

async function openTopic(w: StandIn, chat: string, languages?: string[]): Promise<App> {
  const app = await openList(w, languages);
  await app.press(`id:topic-row:${chat}`);
  await app.waitFor("id:draft");
  return app;
}

const top = (app: App, selector: string): number => app.layout(selector)?.y ?? Number.NaN;
const called = (w: StandIn, path: string) => w.calls.filter((call) => call.method === "POST" && call.path === path);
const sent = (w: StandIn, path: string): unknown => JSON.parse(w.posts.find((post) => post.path === path)?.body ?? "null");

for (const [language, words] of [
  [undefined, { main: "Main", bots: "Bots", closed: "Closed", newTopic: "New topic", rename: "Rename", closeTopic: "Close topic", cancel: "Cancel", save: "Save", openAgain: "Open again", fromTelegram: "From Telegram", line: "A topic is a chat of its own. Research keeps the same memory and tools in every topic." }],
  [["zh-Hans"], { main: "主对话", bots: "Bot", closed: "已关闭", newTopic: "新话题", rename: "重命名", closeTopic: "关闭话题", cancel: "取消", save: "保存", openAgain: "重新打开", fromTelegram: "来自 Telegram", line: "每个话题是一段独立的对话。Research 在所有话题里使用同样的记忆和工具。" }],
] as const) {
  const inLanguage = language === undefined ? "English" : "Chinese";
  const languages = language === undefined ? undefined : [...language];

  test(`${inLanguage}: a bot with topics opens on its list: Main first with its last line, the open topics by last use, the closed ones counted, with the tab bar kept`, async () => {
    const w = world();
    const app = await openList(w, languages);
    expect(app.texts()).toContain("Research");
    expect(app.texts()).toContain(words.main);
    await app.waitFor("text:Three merges yesterday.");
    expect(top(app, "id:topic-row:main")).toBeLessThan(top(app, `id:topic-row:${TEA}`));
    expect(top(app, `id:topic-row:${TEA}`)).toBeLessThan(top(app, `id:topic-row:${NOTES}`));
    expect(app.texts()).toContain("Noted: white tea, 85 degrees.");
    expect(app.texts()).toContain(clockAt(30));
    // A closed topic is only counted.
    expect(app.shows(`id:topic-row:${OLD}`)).toBe(false);
    expect(app.accessibility("id:closed-topics")?.label).toBe(`${words.closed} 1`);
    expect(app.texts()).toContain("1");
    expect(app.accessibility("id:new-topic")?.label).toBe(words.newTopic);
    expect(app.accessibility("id:back")?.label).toContain(words.bots);
    expect(app.shows("id:tab-bar")).toBe(true);
    expect(app.shows("id:draft")).toBe(false);
  });

  test(`${inLanguage}: a topic from Telegram has the paper plane in the list and beside its title; one made in the apps has none`, async () => {
    const w = world();
    const app = await openList(w, languages);
    expect(app.accessibility(`id:telegram:${TEA}`)?.label).toBe(words.fromTelegram);
    expect(app.shows(`id:telegram:${NOTES}`)).toBe(false);
    await app.press(`id:topic-row:${TEA}`);
    await app.waitFor("id:topic-telegram");
    expect(app.accessibility("id:topic-telegram")?.label).toBe(words.fromTelegram);
    await app.press("id:back");
    await app.press(`id:topic-row:${NOTES}`);
    await app.waitFor("id:message:m3");
    expect(app.shows("id:topic-telegram")).toBe(false);
  });

  test(`${inLanguage}: a topic's page is its chat without the tab bar, and "⋯" gives Rename and Close topic in a sheet at the bottom`, async () => {
    const w = world();
    const app = await openTopic(w, NOTES, languages);
    await app.waitFor("id:message:m3");
    expect(app.texts()).toContain("Release notes");
    expect(app.accessibility("id:back")?.label).toContain("Research");
    expect(app.shows("id:tab-bar")).toBe(false);
    expect(app.shows("id:topic-sheet")).toBe(false);
    await app.press("id:more");
    await app.waitFor("id:topic-sheet");
    expect(app.accessibility("id:choice:rename")?.label).toBe(words.rename);
    expect(app.accessibility("id:choice:close")?.label).toBe(words.closeTopic);
    expect(app.shows("id:choice:new")).toBe(false);
    const sheet = app.layout("id:topic-sheet");
    const page = app.layout("id:root");
    expect((sheet?.y ?? 0) + (sheet?.height ?? 0)).toBeGreaterThan((page?.height ?? 0) - 60);
  });

  test(`${inLanguage}: Rename shows the title in a field with Cancel and Save; Save sends it and the page and the list show it`, async () => {
    const w = world();
    const app = await openTopic(w, NOTES, languages);
    await app.press("id:more");
    await app.press("id:choice:rename");
    await app.waitFor("id:rename-input");
    expect(app.value("id:rename-input")).toBe("Release notes");
    expect(app.texts()).toContain(words.cancel);
    expect(app.texts()).toContain(words.save);
    // Nothing left is not sent.
    await app.clear("id:rename-input");
    expect(app.accessibility("id:rename-save")?.disabled).toBe(true);
    await app.type("id:rename-input", "  Notes for 0.2  ");
    await app.press("id:rename-save");
    await app.waitFor("text:Notes for 0.2");
    await app.waitUntil(() => !app.shows("id:topic-sheet"));
    expect(sent(w, `/v1/chats/${NOTES}/rename`)).toEqual({ title: "Notes for 0.2" });
    await app.press("id:back");
    await app.waitFor(`id:topic-row:${NOTES}`);
    expect(app.texts()).toContain("Notes for 0.2");
  });

  test(`${inLanguage}: Close topic goes back to the list, where the topic is counted with the closed ones; "Open again" brings it back`, async () => {
    const w = world();
    const app = await openTopic(w, NOTES, languages);
    await app.press("id:more");
    await app.press("id:choice:close");
    await app.waitFor("id:closed-topics");
    await app.waitUntil(() => !app.shows(`id:topic-row:${NOTES}`));
    expect(called(w, `/v1/chats/${NOTES}/close`)).toHaveLength(1);
    expect(app.accessibility("id:closed-topics")?.label).toBe(`${words.closed} 2`);
    await app.press("id:closed-topics");
    await app.waitFor(`id:closed-row:${OLD}`);
    expect(app.texts()).toContain(words.closed);
    expect(app.texts()).toContain("Sold, nothing left to do.");
    expect(app.shows("id:tab-bar")).toBe(true);
    expect(app.accessibility(`id:open-again:${NOTES}`)?.label).toBe(words.openAgain);
    await app.press(`id:open-again:${NOTES}`);
    await app.waitUntil(() => !app.shows(`id:closed-row:${NOTES}`));
    expect(app.shows(`id:closed-row:${OLD}`)).toBe(true);
    expect(called(w, `/v1/chats/${NOTES}/open`)).toHaveLength(1);
    await app.press("id:back");
    await app.waitFor(`id:topic-row:${NOTES}`);
    expect(app.accessibility("id:closed-topics")?.label).toBe(`${words.closed} 1`);
  });

  test(`${inLanguage}: "+" makes a topic and opens it, empty, saying what a topic is`, async () => {
    const w = world();
    const app = await openList(w, languages);
    await app.press("id:new-topic");
    await app.waitFor("id:topic-empty");
    expect(app.texts()).toContain(words.newTopic);
    expect(app.texts()).toContain(words.line);
    expect(app.shows("id:draft")).toBe(true);
    expect(called(w, "/v1/bots/b1/topics")).toHaveLength(1);
    await app.press("id:back");
    await app.waitFor(`id:topic-row:${MADE}`);
  });

  test(`${inLanguage}: a bot with no topic opens on its list too, saying what a topic is; the plus makes the first one, not the "⋯" of Main`, async () => {
    const w = world();
    w.topics["b1"] = [];
    const app = await openList(w, languages);
    expect(app.texts()).toContain(words.line);
    expect(app.shows("id:closed-topics")).toBe(false);
    expect(app.shows("id:group:tasks")).toBe(false);
    expect(app.shows("id:group:scheduled")).toBe(false);
    expect(app.shows("id:tab-bar")).toBe(true);
    await app.press("id:new-topic");
    await app.waitFor("id:topic-empty");
    await app.press("id:back");
    await app.waitFor(`id:topic-row:${MADE}`);
    await app.press("id:topic-row:main");
    await app.waitFor("id:message:m2");
    await app.press("id:more");
    await app.waitFor("id:choice:settings");
    expect(app.shows("id:choice:new")).toBe(false);
    expect(app.shows("id:choice:rename")).toBe(false);
  });
}

test("Main opens the bot's own chat under its name, with the way back to the list, and no Rename or Close", async () => {
  const w = world();
  const app = await openList(w);
  await app.press("id:topic-row:main");
  await app.waitFor("id:message:m2");
  expect(app.shows("id:topic-title")).toBe(true);
  expect(app.texts()).toContain("Main");
  expect(app.accessibility("id:back")?.label).toContain("Research");
  await app.press("id:more");
  await app.waitFor("id:choice:settings");
  expect(app.shows("id:choice:new")).toBe(false);
  expect(app.shows("id:choice:close")).toBe(false);
});

test("the list follows the server: a change of the bot's topics reads them again", async () => {
  const w = world();
  w.streams = [{ body: "", parts: [{ body: event(2, { type: "topics", bot: "b1" }), delay: 5_000 }] }];
  const app = await openList(w);
  w.topics["b1"] = [topic(NOTES, "Renamed in Telegram", 0), ...(w.topics["b1"] ?? []).slice(0, 1)];
  await app.clock?.runFor(6_000);
  await app.waitFor("text:Renamed in Telegram");
});

test("a server that does not know a bot's page gives the bot's chat, without the tab bar", async () => {
  const w = world();
  w.pageHook = () => ({ status: 404, body: { message: "there is nothing at this address" } });
  const app = await openBot(w);
  await app.waitFor("id:message:m2");
  expect(app.shows("id:topic-row:main")).toBe(false);
  expect(app.shows("id:tab-bar")).toBe(false);
  // There is no plus to press here: the "⋯" makes a topic.
  await app.press("id:more");
  await app.press("id:choice:new");
  await app.waitFor("id:topic-empty");
});

test("a bot that is gone keeps its error and Try again, not the chat", async () => {
  const w = world();
  w.pageHook = () => ({ status: 404, body: { message: 'there is no bot "b1"' } });
  const app = await openBot(w);
  await app.waitFor("id:topics-failed");
  expect(app.texts()).toContain('there is no bot "b1"');
  expect(app.shows("id:retry-topics >> text:Try again")).toBe(true);
  expect(app.shows("id:draft")).toBe(false);
});

test("a server that later gives the page brings the bot's list after a reconnect without a press", async () => {
  const w = world();
  w.pageHook = () => ({ status: 404, body: { message: "there is nothing at this address" } });
  const app = await openBot(w);
  await app.waitFor("id:message:m2");
  w.pageHook = undefined;
  await app.setNetworkState({ kind: "none" });
  await app.setNetworkState({ kind: "wifi" });
  await app.waitFor("id:topic-row:main");
  expect(app.shows("id:draft")).toBe(false);
  expect(app.shows("id:tab-bar")).toBe(true);
});

const work = (id: string, state: TaskState, minutes: number): TaskSummary => ({
  id,
  title: `Task ${id}`,
  owner: { type: "bot", id: "b1" },
  state,
  queue: "default",
  chat: `chat-${id}`,
  createdAt: NOW - 600 * MINUTE,
  updatedAt: NOW - minutes * MINUTE,
});

test("the open tasks stand over the topics, three of them with those that wait first, and the rest behind one row", async () => {
  const w = world();
  w.tasks = [work("a", "working", 1), work("b", "queued", 2), work("c", "pending", 50), work("d", "working", 3), work("e", "working", 4), work("f", "done", 1)];
  chatOf(w, "chat-c", [says("m9", "person", "Go", 50)]);
  const app = await openList(w);
  await app.waitFor("id:more-tasks");
  expect(app.accessibility("id:more-tasks")?.label).toBe("Tasks +2");
  expect(top(app, "id:topic-row:main")).toBeLessThan(top(app, "id:task-row:c"));
  expect(top(app, "id:task-row:c")).toBeLessThan(top(app, "id:task-row:a"));
  expect(top(app, "id:task-row:a")).toBeLessThan(top(app, "id:task-row:b"));
  expect(top(app, "id:more-tasks")).toBeLessThan(top(app, "id:group:topics"));
  expect(app.shows("id:task-row:d")).toBe(false);
  expect(app.shows("id:task-row:f")).toBe(false);
  await app.press("id:more-tasks");
  await app.waitFor("id:task-row:e");
  expect(app.shows("id:more-tasks")).toBe(false);
  await app.press("id:task-row:c");
  await app.waitFor("id:message:m9");
  expect(app.accessibility("id:back")?.label).toContain("Research");
});

test("a repeating task has one row under the topics, which says a run waits and opens its page", async () => {
  const w = world();
  const repeating = { id: "s1", title: "Morning merges", owner: { type: "bot", id: "b1" }, start: { type: "every", everyMs: 86_400_000 }, paused: true, confirmed: true, runCount: 1, failedCount: 0, runs: [] };
  w.scheduled = [repeating];
  w.pageHook = () => ({
    body: { main: { working: false, waiting: false }, topics: [], closedTopics: 0, tasks: [], scheduled: [{ scheduled: repeating, waiting: work("r1", "pending", 5) }] },
  });
  const app = await openList(w);
  await app.waitFor("id:scheduled-row:s1");
  expect(top(app, "id:group:topics")).toBeLessThan(top(app, "id:scheduled-row:s1"));
  expect(app.shows("id:scheduled-row:s1 >> text:Paused")).toBe(true);
  expect(app.shows("id:result:s1 >> text:waiting for you")).toBe(true);
  expect(app.shows("id:task-row:r1")).toBe(false);
  await app.press("id:scheduled-row:s1");
  await app.waitFor("id:scheduled-page");
});

test("a refused change says why and keeps what is shown", async () => {
  const w = world();
  w.answers[`/v1/chats/${NOTES}/rename`] = () => ({ status: 409, body: { message: "Telegram did not take the name" } });
  w.answers[`/v1/chats/${NOTES}/close`] = () => ({ status: 409, body: { message: "the topic cannot be closed now" } });
  w.answers["/v1/bots/b1/topics"] = () => ({ status: 409, body: { message: "no more topics" } });
  const app = await openList(w);
  await app.press("id:new-topic");
  await app.waitFor("text:no more topics");
  await app.press(`id:topic-row:${NOTES}`);
  await app.waitFor("id:draft");
  await app.press("id:more");
  await app.press("id:choice:rename");
  await app.press("id:rename-save");
  await app.waitFor("text:Telegram did not take the name");
  expect(app.shows("id:rename-input")).toBe(true);
  await app.press("id:rename-cancel");
  // What was said in the sheet goes with it: the page does not say it again.
  expect(app.shows("id:topic-problem")).toBe(false);
  await app.press("id:more");
  await app.press("id:choice:close");
  await app.waitFor("text:the topic cannot be closed now");
  expect(app.shows("id:draft")).toBe(true);
});

test("a tab chosen under the list of topics leaves it for that tab", async () => {
  const w = world();
  const app = await openList(w);
  await app.press("id:go:bots");
  await app.waitFor("id:owner:bot:b1");
  expect(app.shows("id:topic-row:main")).toBe(false);
});

test("the Rename sheet stands above the keyboard", async () => {
  const w = world();
  const app = await openTopic(w, NOTES);
  await app.press("id:more");
  await app.press("id:choice:rename");
  await app.waitFor("id:rename-input");
  const screen = app.layout("id:root")?.height ?? 0;
  await app.setKeyboardHeight(320);
  const save = app.layout("id:rename-save");
  expect((save?.y ?? screen) + (save?.height ?? screen)).toBeLessThanOrEqual(screen - 320);
});

test("a question of a topic in the Inbox opens the topic under its name, with its mark and its sheet", async () => {
  const w = world();
  w.inbox = () => ({ body: { items: [{ kind: "question", chat: TEA, question: { id: "q1", text: "Which tea?", askedAt: NOW - MINUTE } }] } });
  const app = await openApp(w);
  await app.waitFor("text:Which tea?");
  await app.press("text:Which tea?");
  await app.waitFor("id:topic-telegram");
  expect(app.texts()).toContain("Tea");
  await app.press("id:more");
  expect(app.shows("id:choice:close")).toBe(true);
});

test("Main's line is the first line of the last thing the person or the bot said, not a note of the server's", async () => {
  const w = world();
  chatOf(w, MAIN, [says("m1", "person", "Plan the week\r\nand the next", 9), message("m2", "A note of the server", { from: "note", time: NOW - MINUTE })]);
  const app = await openList(w);
  await app.waitFor("id:topic-row:main >> text:Plan the week");
  expect(app.shows("id:topic-row:main >> text:A note of the server")).toBe(false);
  expect(app.shows("id:topic-row:main >> text:and the next")).toBe(false);
});

test("Main has no line when the last message has no text", async () => {
  const w = world();
  chatOf(w, MAIN, [says("m1", "person", " \n ", 9)]);
  const app = await openList(w);
  await app.waitFor(`id:topic-row:main >> text:${clockAt(9)}`);
  // No empty line under the title: it stands in the middle of its row.
  const row = app.layout("id:topic-row:main");
  const title = app.layout("id:topic-row:main >> text:Main");
  if (row === null || title === null) throw new Error("no layout");
  expect(title.y - row.y).toBe(row.y + row.height - (title.y + title.height));
});

test("a read of the topics that fails says why on the list and on Closed, and Try again reads it", async () => {
  const w = world();
  w.streams.push({ body: "", parts: [{ body: event(1, { type: "topics", bot: "b1" }), delay: 1_000 }] });
  const app = await openList(w);
  const refused = () => ({ status: 500, body: { message: "the topics cannot be read" } });
  w.topicsHook = refused;
  w.pageHook = refused;
  await app.clock?.runFor(1_000);
  await app.waitFor("id:topics-failed >> text:the topics cannot be read");
  expect(app.shows(`id:topic-row:${NOTES}`)).toBe(true);
  await app.press("id:closed-topics");
  await app.waitFor("id:closed-page >> id:topics-failed");
  w.topicsHook = undefined;
  w.pageHook = undefined;
  await app.press("id:closed-page >> id:retry-topics");
  await app.waitFor(`id:closed-row:${OLD}`);
  expect(app.shows("id:closed-page >> id:topics-failed")).toBe(false);
});
