// Headless tests of a task's id in a chat on the phone (`nsh test taskchip.test.tsx`): the desktop's chip (steps and
// id) in a bot's chat, a project's chat and a task's transcript; a tap opens the task, a long press copies the id.
// The server is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, open, test, type App } from "nsh/test";
import { event, makeStandIn, routes, SERVER, task, TOKEN, type StandIn } from "./stand-in";

const SERVICE = "io.operad.ios.next";
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const ID = "261220-3zrd";

function openApp(w: StandIn, languages?: string[]): Promise<App> {
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  return open("./tab-check.tsx", {
    platform: "ios",
    clock: { time: NOW },
    storage: { settings: JSON.stringify({ address: SERVER }) },
    network: routes(w),
    ...(languages === undefined ? {} : { localeSettings: { languages } }),
    modules: {
      "nsh-keychain": {
        "Keychain.get": (service: string, account: string) => (service === SERVICE ? (keychain.get(account) ?? null) : null),
        "Keychain.set": (service: string, account: string, value: string) => {
          if (service === SERVICE) keychain.set(account, value);
        },
        "Keychain.delete": (service: string, account: string) => {
          if (service === SERVICE) keychain.delete(account);
        },
      },
    },
  });
}

const person = (id: string, text: string) => ({ id, from: "person", text, attachments: [], time: NOW - 600_000 });
const agent = (id: string, text: string) => ({ id, from: "agent", text, attachments: [], time: NOW - 300_000 });
const chatOf = (id: string, kind: string, owner: string, messages: readonly unknown[], extra: Record<string, unknown> = {}) => ({ id, kind, owner, agent: "claude", messages, questions: [], answered: [], lastEventId: "5", ...extra });

/** A done task with the id, and a bot's, a project's and a task's chat that name it. */
function world(state = "done"): StandIn {
  const w = makeStandIn();
  const named = task(ID, { state, title: "Fix the pairing", chat: "chat-named" });
  w.tasks = [named];
  w.chats["chat-named"] = chatOf("chat-named", "task", "p1", [agent("n1", "Done.")], { task: named });
  w.details[ID] = { ...named, mayAccept: false, instructionMessages: [] };
  w.chats["chat-b1"] = chatOf("chat-b1", "bot", "b1", [person("m1", "Where is it?"), agent("m2", `It is ${ID}, not 261220-zzzz.`)]);
  w.chats["chat-p1"] = chatOf("chat-p1", "project", "p1", [person("p1m", `Look at ${ID}`)]);
  const other = task("t9", { title: "Another task", chat: "chat-t9" });
  w.tasks = [named, other];
  w.chats["chat-t9"] = chatOf("chat-t9", "task", "p1", [agent("o1", `Follows ${ID}.`)], { task: other });
  w.details["t9"] = { ...other, mayAccept: false, instructionMessages: [] };
  return w;
}

async function openBot(w: StandIn, languages?: string[]): Promise<App> {
  const app = await openApp(w, languages);
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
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
  expect(app.accessibility("id:back")?.label).toContain("Telegram");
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

test("a project's chat shows the chip and a tap opens the task above it, so Back returns to the chat", async () => {
  const app = await openApp(world());
  await app.waitFor("id:inbox");
  await app.press("id:go:projects");
  await app.press("id:owner:project:p1");
  await app.waitFor(`id:chip:${ID}`);
  await app.press(`id:chip:${ID}`);
  await app.waitFor("id:message:n1");
  await app.press("id:back");
  await app.waitFor("id:message:p1m");
  expect(app.shows(`id:chip:${ID}`)).toBe(true);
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

const finding = { severity: "major", file: "src/a.ts", line: 12, summary: `Breaks ${ID}`, fix: "" };

test("an id in the summary or the fix of a finding in a message is a chip", async () => {
  const w = world();
  const block = ["```findings", JSON.stringify([{ ...finding, summary: "Breaks the pairing", fix: `Follow ${ID}` }]), "```"].join("\n");
  w.chats["chat-b1"] = chatOf("chat-b1", "bot", "b1", [agent("m1", block)]);
  const app = await openBot(w);
  expect(app.shows(`id:finding:0 >> id:chip:${ID}`)).toBe(true);
});

test("an id in a finding of the card of a pending task is a chip", async () => {
  const w = world();
  w.details["t9"] = { ...(w.details["t9"] as Record<string, unknown>), review: { id: "r1", state: "done", commit: "abc", findings: [finding] } };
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
  w.details[ID] = { ...(w.details[ID] as Record<string, unknown>), state: "done", updatedAt: 9 };
  await clockOf(app).runFor(61_000);
  await app.waitUntil(() => app.accessibility(`id:chip:${ID}`)?.label === `${ID}, Done`);
});
