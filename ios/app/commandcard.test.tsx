// Headless tests of the card of /queues, /today and /doctor on the phone (`nsh test commandcard.test.tsx`; boards
// PhoneQueues, PhoneToday, PhoneDoctor): the list "/", each card, what it reads again and that nothing of it is sent.
// The words and the logic are the desktop's. The server is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import { event, makeStandIn, type StandIn } from "./stand-in";
import { chat, message, task, taskDetail } from "../../desktop/test/fixtures";
import type { DoctorCheck, QueueTask } from "../../desktop/src/api/operad-api";

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const MINUTE = 60_000;

const held = (id: string, title: string, minutes: number): QueueTask => ({ id, title, state: "working", queue: "claude", since: NOW - minutes * MINUTE, waitsFor: [], held: true });
const queued = (id: string, title: string, minutes: number): QueueTask => ({ ...held(id, title, minutes), state: "queued", held: false, reason: "waiting for a place", reasonLine: { code: "waiting-for-place", text: "waiting for a place" } });

const check = (code: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({ code, state: "ok", check: code, text: `${code} text`, line: `ok ${code}`, ...extra });

interface Held {
  places: number;
  fails: boolean;
}

/** A project's task in the Inbox, whose chat is where the card stands, and the three reads of a server that has them. */
function world(options: { without?: readonly string[]; problems?: boolean } = {}): StandIn & { readonly held: Held } {
  const w = makeStandIn();
  const state: Held = { places: 3, fails: false };
  const summary = task("261222-aaaa", { title: "The task in hand", state: "working", step: "work", updatedAt: NOW - MINUTE, owner: { type: "project", id: "operad" } });
  w.chats["chat-t"] = chat({ id: "chat-t", kind: "task", owner: summary.id, task: summary, messages: [message("m1", "Do the work", { from: "person", time: NOW - 10 * MINUTE })] });
  w.details[summary.id] = taskDetail({ ...summary, chat: "chat-t" });
  w.inbox = () => ({ body: { items: [{ kind: "task", task: { ...summary, chat: "chat-t" } }] } });
  const read = (path: string, body: () => unknown): void => {
    if (options.without?.includes(path) === true) return;
    w.card[path] = () => (state.fails ? { status: 500, body: { message: "the server cannot read it" } } : { body: body() as object });
  };
  read("/v1/queues", () => ({
    projects: [
      {
        project: "operad",
        queues: [
          {
            name: "claude",
            places: state.places,
            used: 1,
            tasks: [held("261222-k4tn", "Phone: pair again after a token is revoked", 12), queued("261222-w001", "First in line", 9), queued("261222-w002", "Second in line", 8), queued("261222-w003", "Third in line", 7), queued("261222-w004", "Fourth in line", 6)],
          },
        ],
      },
    ],
    agents: [{ name: "claude", used: 1 }],
    nodes: [],
  }));
  read("/v1/today", () => ({
    projects: [
      {
        project: "operad",
        working: 3,
        opened: 5,
        waiting: [{ kind: "task", task: { ...task("261222-m2xa", { title: "Send a long report", state: "pending" }), reason: "waiting for you to accept the task" } }],
        waitingCount: 1,
        merged: [{ id: "261222-h7mc", title: "One place for the agents", endedAt: NOW - 60 * MINUTE, tookMs: 130 * MINUTE }],
        mergedCount: 1,
        sentBack: [],
        sentBackCount: 0,
      },
    ],
  }));
  read("/v1/doctor", () => ({
    checks: [
      ...(options.problems === true ? [check("project", { state: "failed", check: "project harbor", problem: "no-folder", project: "harbor", path: "~/code/harbor" })] : []),
      check("server", { version: "0.9.2", since: NOW - 76 * 60 * MINUTE }),
      check("tailnet", { connected: true, address: "operad.example.ts.net" }),
    ],
    checkedAt: NOW,
    ageMs: 0,
  }));
  w.card["/v1/settings/agents/usage"] = () => ({ body: { usage: [] } });
  return Object.assign(w, { held: state });
}

async function openChat(w: StandIn, languages?: string[]): Promise<App> {
  const app = await openPhone("./App.tsx", w, { clock: { time: NOW }, languages });
  await app.waitFor("id:row:task:261222-aaaa");
  await app.press("id:row:task:261222-aaaa");
  await app.waitFor("id:draft");
  return app;
}

async function command(app: App, name: "/queues" | "/today" | "/doctor"): Promise<void> {
  await app.type("id:draft", name);
  await app.waitFor(`id:command:${name}`);
  await app.press(`id:command:${name}`);
  await app.waitFor("id:command-card");
}

const sent = (w: StandIn): string[] => w.posts.filter((post) => post.path.endsWith("/messages")).map((post) => post.body);

test("\"/\" in a task's chat lists the three commands, each with its line; choosing one sends nothing", async () => {
  const w = world();
  const app = await openChat(w);
  await app.type("id:draft", "/");
  await app.waitFor("id:command:/doctor");
  expect(app.accessibility("id:command:/queues")?.label).toBe("/queues, Show the queues and what waits in them");
  expect(app.shows("id:command:/today")).toBe(true);
  await app.press("id:command:/queues");
  await app.waitFor("id:command-card");
  expect(app.value("id:draft")).toBe("");
  expect(sent(w)).toEqual([]);
});

test("with no card the chat ends where it did before: nothing is kept for one, before it opens or after it closes", async () => {
  const w = world();
  // A long chat, at its end: a short one stands at the top of the phone's list, where nothing under it shows.
  const many = Array.from({ length: 40 }, (_, at) => message(`m${at}`, `message number ${at}`, { from: "person", time: NOW - (40 - at) * MINUTE }));
  const inHand = w.chats["chat-t"];
  if (inHand !== undefined) w.chats["chat-t"] = { ...inHand, messages: many };
  const app = await openChat(w);
  const under = async (): Promise<number> => {
    await app.waitFor("id:message:m39");
    const list = app.layout("id:messages");
    const last = app.layout("id:message:m39");
    return list === null || last === null ? -1 : Math.round(list.y + list.height - (last.y + last.height));
  };
  const before = await under();
  // The list's gap of 16, the working line of 22 and the list's padding of 12: no place is kept for a card.
  expect(before).toBe(50);
  await command(app, "/today");
  await app.press("id:card-close");
  await app.waitFor("id:command-card", { state: "gone" });
  expect(await under()).toBe(before);
});

test("a server without a read does not list its command", async () => {
  const w = world({ without: ["/v1/queues"] });
  const app = await openChat(w);
  await app.type("id:draft", "/");
  await app.waitFor("id:command:/today");
  expect(app.shows("id:command:/queues")).toBe(false);
});

test("Return with a command in the field opens its card instead of sending it", async () => {
  const w = world();
  const app = await openChat(w);
  await app.type("id:draft", "/today");
  await app.waitFor("id:command:/today");
  await app.press("id:send");
  await app.waitFor("id:command-card");
  expect(sent(w)).toEqual([]);
});

test("/queues shows the task's project, two lines a task, with 44 for Close and N more", async () => {
  const w = world();
  const app = await openChat(w);
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/claude");
  expect(w.cardReads).toContain("/v1/queues?project=operad");
  expect(app.shows("id:card-project:atlas")).toBe(false);
  expect(app.texts()).toContain("Only you see this");
  expect(app.accessibility("id:card-close")?.label).toBe("Close");
  expect(app.layout("id:card-close")?.width).toBe(44);
  expect(app.accessibility("id:places:operad/claude")?.label).toBe("1 of 3 places taken");
  const row = app.accessibility("id:card-row:operad/claude:261222-k4tn");
  expect(row?.role).toBe("link");
  expect(row?.label).toBe("Working, Phone: pair again after a token is revoked, 261222-k4tn, Working, 12m");
  expect(app.layout("id:card-row:operad/claude:261222-k4tn")?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(app.shows("id:card-row:operad/claude:261222-w004")).toBe(false);
  await app.press("id:more:operad/claude");
  await app.waitFor("id:card-row:operad/claude:261222-w004");
});

test("in a bot's chat the card is about all projects", async () => {
  const w = world();
  w.chats["chat-b1"] = chat({ id: "chat-b1", messages: [message("b1", "Anything tomorrow?", { from: "person", time: NOW - MINUTE })] });
  const app = await openPhone("./tab-check.tsx", w, { clock: { time: NOW } });
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
  await app.press("id:topic-row:main");
  await app.waitFor("id:draft");
  await command(app, "/today");
  await app.waitFor("id:card-section:merged");
  expect(w.cardReads.some((path) => path.startsWith("/v1/today?") && !path.includes("project="))).toBe(true);
  expect(sent(w)).toEqual([]);
});

test("a line of a task opens the task", async () => {
  const w = world();
  const app = await openChat(w);
  await command(app, "/queues");
  await app.press("id:card-row:operad/claude:261222-k4tn");
  await app.waitFor("text:Phone: pair again after a token is revoked");
  expect(app.shows("id:command-card")).toBe(false);
});

test("Close takes the card away", async () => {
  const w = world();
  const app = await openChat(w);
  await command(app, "/today");
  await app.press("id:card-close");
  await app.waitFor("id:command-card", { state: "gone" });
});

test("the card reads again when the change stream says so, and keeps what it showed when the read fails", async () => {
  const w = world();
  w.streams.push({
    body: "",
    parts: [
      { delay: 20_000, body: event(1, { type: "queues" }) },
      { delay: 20_000, body: event(2, { type: "queues" }) },
    ],
  });
  const app = await openChat(w);
  await command(app, "/queues");
  await app.waitFor("text:1/3");
  w.held.places = 4;
  await app.waitFor("text:1/4", { timeout: 25_000 });
  w.held.fails = true;
  await app.waitFor("id:card-failed", { timeout: 25_000 });
  expect(app.texts()).toContain("the server cannot read it");
  expect(app.texts()).toContain("1/4");
  w.held.fails = false;
  await app.press("id:card-retry");
  await app.waitFor("id:card-failed", { state: "gone" });
});

test("/today says the counts, what waits and what was merged", async () => {
  const w = world();
  const app = await openChat(w);
  await command(app, "/today");
  await app.waitFor("id:card-section:merged");
  for (const text of ["Working", "Opened today", "Waiting for you", "Merged today", "waiting for you to accept the task", "2h 10m"]) expect(app.texts()).toContain(text);
  expect(app.shows("id:card-section:sentBack")).toBe(false);
});

test("/doctor puts a problem first with what to do, then a row for each thing that is well", async () => {
  const w = world({ problems: true });
  const app = await openChat(w);
  await command(app, "/doctor");
  await app.waitFor("id:card-check:server");
  for (const text of ["1 problem", "The folder of harbor is missing", "It was at ~/code/harbor. Put the folder back, or remove the project.", "0.9.2", "up 3d 4h", "Running", "operad.example.ts.net"]) expect(app.texts()).toContain(text);
});

test("the card speaks Chinese in Chinese", async () => {
  const w = world();
  const app = await openChat(w, ["zh-CN"]);
  await command(app, "/doctor");
  await app.waitFor("text:没有问题");
  expect(app.texts()).toContain("只有你能看到");
});
