// Headless tests of a task's id in a chat on the phone (`nsh test taskchip.test.tsx`): the desktop's chip (steps and
// id) in a bot's chat and a task's transcript; a tap opens the task, a long press copies the id.
// The server is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import { event, makeStandIn, type StandIn } from "./stand-in";
import { chat, message, task, taskDetail } from "../../desktop/test/fixtures";
import type { Chat, ChatKind, Finding, Message, TaskState } from "../../desktop/src/api/operad-api";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const ID = "261220-3zrd";

function openApp(w: StandIn, languages?: string[]): Promise<App> {
  return openPhone("./tab-check.tsx", w, {
    clock: { time: NOW },
    languages,
  });
}

const person = (id: string, text: string) => message(id, text, { from: "person", time: NOW - 600_000 });
const agent = (id: string, text: string) => message(id, text, { time: NOW - 300_000 });
const chatOf = (id: string, kind: ChatKind, owner: string, messages: readonly Message[], extra: Partial<Chat> = {}) => chat({ id, kind, owner, messages, ...extra });

/** A done task with the id, and a bot's and a task's chat that name it. */
function world(state: TaskState = "done"): StandIn {
  const w = makeStandIn();
  const named = task(ID, { state, title: "Fix the pairing", chat: "chat-named" });
  w.tasks = [named];
  w.chats["chat-named"] = chatOf("chat-named", "task", "p1", [agent("n1", "Done.")], { task: named });
  w.details[ID] = taskDetail(named, { mayAccept: false, instructionMessages: [] });
  w.chats["chat-b1"] = chatOf("chat-b1", "bot", "b1", [person("m1", "Where is it?"), agent("m2", `It is ${ID}, not 261220-zzzz.`)]);
  const other = task("t9", { title: "Another task", chat: "chat-t9" });
  w.tasks = [named, other];
  w.chats["chat-t9"] = chatOf("chat-t9", "task", "p1", [agent("o1", `Follows ${ID}.`)], { task: other });
  w.details["t9"] = taskDetail(other, { mayAccept: false, instructionMessages: [] });
  return w;
}

async function openBot(w: StandIn, languages?: string[]): Promise<App> {
  const app = await openApp(w, languages);
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
  await app.press("id:topic-row:main");
  await app.waitFor("id:draft");
  await app.waitFor(`id:chip:${ID}`);
  return app;
}

const clockOf = (app: App) => {
  if (app.clock === null) throw new Error("the app has no manual clock");
  return app.clock;
};

test("an id of a task the app holds is a chip with its steps in a bot's chat; an id it does not know stays text", async () => {
  const app = await openBot(world());
  expect(app.shows(`id:steps:${ID}`)).toBe(true);
  expect(app.accessibility(`id:chip:${ID}`)?.label).toBe(`${ID}, Done`);
  expect(app.shows("id:chip:261220-zzzz")).toBe(false);
  // The chip's steps start 8 in, and its id stands 8 after their 34 and 8 before its end.
  const chip = app.layout(`id:chip:${ID}`);
  const steps = app.layout(`id:chip:${ID} >> id:steps:${ID}`);
  const id = app.layout(`id:chip:${ID} >> text:${ID}`);
  if (chip === null || steps === null || id === null) throw new Error("no layout");
  expect(steps.x - chip.x).toBe(8);
  expect(id.x - (steps.x + steps.width)).toBe(8);
  expect(chip.x + chip.width - (id.x + id.width)).toBe(8);
});

test("a tap on the chip opens the task, with the way back to the chat", async () => {
  const app = await openBot(world());
  await app.press(`id:chip:${ID}`);
  await app.waitFor("id:message:n1");
  expect(app.accessibility("id:back")?.label).toContain("Main");
  await app.press("id:back");
  await app.waitFor("id:draft");
});

test("a long press copies the id and shows the check and Copied in the chip for a second, and opens nothing", async () => {
  const app = await openBot(world());
  await app.longPress(`id:chip:${ID}`);
  await app.waitFor(`id:chip-copied:${ID}`);
  expect(app.clipboard()).toBe(ID);
  expect(app.shows(`id:chip-copied-word:${ID}`)).toBe(true);
  expect(app.texts()).toContain("Copied");
  expect(app.shows("id:message:n1")).toBe(false);
  await clockOf(app).runFor(1_500);
  await app.waitFor(`id:chip-copied:${ID}`, { state: "gone" });
  expect(app.shows(`id:steps:${ID}`)).toBe(true);
});

test("in Chinese a copied chip says 已复制", async () => {
  const app = await openBot(world(), ["zh-Hans-CN"]);
  await app.longPress(`id:chip:${ID}`);
  await app.waitFor("text:已复制");
});

test("a task's transcript shows the chip of another task", async () => {
  const w = world();
  w.inbox = () => ({ body: { items: [{ kind: "task", time: NOW, task: w.tasks[1] }] } });
  const app = await openApp(w);
  await app.waitFor("id:row:task:t9");
  await app.press("id:row:task:t9");
  await app.waitFor(`id:chip:${ID}`);
  await app.press(`id:chip:${ID}`);
  await app.waitFor("id:message:n1");
});

const finding: Finding = { severity: "major", file: "src/a.ts", line: 12, summary: `Breaks ${ID}`, fix: "" };

test("an id in the summary or the fix of a finding in a message is a chip", async () => {
  const w = world();
  const block = ["```findings", JSON.stringify([{ ...finding, summary: "Breaks the pairing", fix: `Follow ${ID}` }]), "```"].join("\n");
  w.chats["chat-b1"] = chatOf("chat-b1", "bot", "b1", [agent("m1", block)]);
  const app = await openBot(w);
  expect(app.shows(`id:finding:0 >> id:chip:${ID}`)).toBe(true);
});

test("an id in a finding of the card of a pending task is a chip", async () => {
  const w = world();
  w.details["t9"] = taskDetail(task("t9", { title: "Another task", chat: "chat-t9" }), {
    mayAccept: false,
    instructionMessages: [],
    review: { id: "r1", state: "done", commit: "abc", findings: [finding] },
  });
  w.inbox = () => ({ body: { items: [{ kind: "task", time: NOW, task: w.tasks[1] }] } });
  const app = await openApp(w);
  await app.waitFor("id:row:task:t9");
  await app.press("id:row:task:t9");
  await app.waitFor(`id:meta-review >> id:chip:${ID}`);
});

test("a change the server names reads the task of a chip again, and the chip shows what it is now", async () => {
  const w = world("working");
  w.inbox = () => ({ body: { items: [{ kind: "task", time: NOW, task: w.tasks[0] }] } });
  w.streams = [{ body: "", parts: [{ delay: 60_000, body: event(2, { type: "task", task: ID }) }] }];
  const app = await openBot(w);
  expect(app.accessibility(`id:chip:${ID}`)?.label).toBe(`${ID}, Working`);
  w.details[ID] = taskDetail(task(ID, { state: "done", title: "Fix the pairing", chat: "chat-named", updatedAt: 9 }), {
    mayAccept: false,
    instructionMessages: [],
  });
  await clockOf(app).runFor(61_000);
  await app.waitUntil(() => app.accessibility(`id:chip:${ID}`)?.label === `${ID}, Done`);
});

// A link in a message to a page of the app (261223-zyde).
test("a press on a link in a message opens the page above the chat with the way back; a page the phone has not is words", async () => {
  const w = world();
  const text = [
    "[the theme](operad://open/settings/theme)",
    "[the text size](operad://open/settings/fonts)",
    "[that project](operad://open/projects/p1)",
    "[what waits](operad://open/inbox)",
    "[your agents](operad://open/settings/agents) and [a gone one](operad://open/projects/none)",
    `[the site](https://example.com) and ${ID}`,
  ].join("\n\n");
  w.chats["chat-b1"] = chatOf("chat-b1", "bot", "b1", [agent("m2", text)]);
  const app = await openBot(w);
  await app.waitFor("text:your agents and a gone one");
  // Those the phone opens nothing by are words, drawn as the words beside them; a link is drawn as one.
  const drawn = (words: string): string => JSON.stringify(app.spanStyle(`text:${words}`));
  expect(drawn("your agents")).toBe(drawn("and a"));
  expect(drawn("a gone one")).toBe(drawn("and a"));
  expect(drawn("the theme")).not.toBe(drawn("and a"));

  // The phone's Fonts section is its text size.
  await app.press("text:the text size");
  await app.waitFor("id:section:fonts");
  expect(app.accessibility("id:back")?.label).toContain("Main");
  await app.press("id:back");
  await app.waitFor("id:draft");

  await app.press("text:the theme");
  await app.waitFor("id:settings");
  expect(app.accessibility("id:back")?.label).toContain("Main");
  await app.press("id:back");
  await app.waitFor("id:draft");

  await app.press("text:that project");
  await app.waitFor("id:page:project");
  expect(app.accessibility("id:back")?.label).toContain("Main");
  await app.press("id:back");
  await app.waitFor("id:draft");

  await app.press("text:what waits");
  await app.waitFor("id:back");
  expect(app.shows("id:inbox")).toBe(true);
  await app.press("id:back");
  await app.waitFor("id:draft");
});

// The section a link names goes with it into the Settings page (261223-zyde).
test("a link to a section of Settings opens the page scrolled to that section", async () => {
  const w = world();
  w.chats["chat-b1"] = chatOf("chat-b1", "bot", "b1", [agent("m2", `[the text size](operad://open/settings/fonts)\n\n${ID}`)]);
  const app = await openPhone("./tab-check.tsx", w, { clock: { time: NOW }, height: 500 });
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
  await app.press("id:topic-row:main");
  await app.waitFor("text:the text size");
  await app.press("text:the text size");
  await app.waitFor("id:section:fonts");
  const top = (): number => app.layout("id:settings-scroll")?.y ?? Number.NaN;
  await app.waitUntil(() => app.layout("id:section:fonts")?.y === top());
  // The sections above are out of sight over it.
  expect(app.layout("id:section:language")?.y ?? 0).toBeLessThan(top());
});
