// Headless tests of the card of /queues, /today and /doctor on the phone (`nsh test commandcard.test.tsx`; boards
// PhoneQueues, PhoneToday, PhoneDoctor): the list "/", each card, what it reads again and that nothing of it is sent.
// The words and the logic are the desktop's. The server is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import { event, makeStandIn, SERVER, type StandIn } from "./stand-in";
import { chat, message, task, taskDetail } from "../../desktop/test/fixtures";
import type { DoctorCheck, Queue, QueuesAnswer, QueueTask, TodayAnswer } from "../../desktop/src/api/operad-api";
import { toTop } from "../../desktop/test/to-top";

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const MINUTE = 60_000;

const held = (id: string, title: string, minutes: number): QueueTask => ({ id, title, state: "working", queue: "claude", since: NOW - minutes * MINUTE, waitsFor: [], held: true });
const queued = (id: string, title: string, minutes: number): QueueTask => ({ ...held(id, title, minutes), state: "queued", held: false, reason: 'waiting for a place in queue "claude"', reasonLine: { code: "waiting-for-place", text: 'waiting for a place in queue "claude"', queue: "claude" } });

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

async function openChat(w: StandIn, languages?: string[], width?: number): Promise<App> {
  const app = await openPhone("./App.tsx", w, { clock: { time: NOW }, languages, ...(width === undefined ? {} : { width, height: 700 }) });
  await app.waitFor("id:row:task:261222-aaaa");
  await app.press("id:row:task:261222-aaaa");
  await app.waitFor("id:draft");
  return app;
}

async function command(app: App, name: "/queues" | "/today" | "/doctor" | "/usage"): Promise<void> {
  await app.type("id:draft", name);
  await app.waitFor(`id:command:${name}`);
  await app.press(`id:command:${name}`);
  await app.waitFor("id:command-card");
}

const sent = (w: StandIn): string[] => w.posts.filter((post) => post.path.endsWith("/messages")).map((post) => post.body);

test("\"/\" in a task's chat lists the four commands, each with its line; choosing one sends nothing", async () => {
  const w = world();
  const app = await openChat(w);
  await app.type("id:draft", "/");
  await app.waitFor("id:command:/doctor");
  expect(app.accessibility("id:command:/queues")?.label).toBe("/queues, Show the queues and what waits in them");
  expect(app.shows("id:command:/today")).toBe(true);
  expect(app.accessibility("id:command:/usage")?.label).toBe("/usage, Show what is left of each plan");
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

/** A bot's own chat, opened from its list. */
async function openBot(w: StandIn): Promise<App> {
  w.chats["chat-b1"] = chat({ id: "chat-b1", messages: [message("b1", "Anything tomorrow?", { from: "person", time: NOW - MINUTE })] });
  const app = await openPhone("./tab-check.tsx", w, { clock: { time: NOW } });
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
  await app.press("id:topic-row:main");
  await app.waitFor("id:draft");
  return app;
}

test("in a bot's chat the card is about all projects", async () => {
  const w = world();
  const app = await openBot(w);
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

// ---------------------------------------------------------------- leaving the page

test("opening a task from the card closes the card: it is not there on the way back", async () => {
  const w = world();
  const app = await openChat(w);
  await command(app, "/queues");
  await app.press("id:card-row:operad/claude:261222-k4tn");
  await app.waitFor("text:Phone: pair again after a token is revoked");
  await app.press("id:back");
  await app.waitFor("id:draft");
  await app.waitFor("id:command-card", { state: "gone" });
});

test("a bot's chat closes its card too, when a task is opened from it", async () => {
  const w = world();
  const app = await openBot(w);
  await command(app, "/today");
  await app.press("id:card-row:merged:261222-h7mc");
  await app.press("id:back");
  await app.waitFor("id:draft");
  await app.waitFor("id:command-card", { state: "gone" });
});

test("the chat that stands where a bot's page would, on a server without one, closes its card too", async () => {
  const w = world();
  w.pageHook = () => ({ status: 404, body: { message: "there is nothing at this address" } });
  w.chats["chat-b1"] = chat({ id: "chat-b1", messages: [message("b1", "Anything tomorrow?", { from: "person", time: NOW - MINUTE })] });
  const app = await openPhone("./tab-check.tsx", w, { clock: { time: NOW } });
  await app.waitFor("id:inbox");
  await app.press("id:go:bots");
  await app.press("id:owner:bot:b1");
  await app.waitFor("id:draft");
  await command(app, "/today");
  await app.press("id:card-row:merged:261222-h7mc");
  await app.press("id:back");
  await app.waitFor("id:draft");
  await app.waitFor("id:command-card", { state: "gone" });
});

// ---------------------------------------------------------------- the states of the boards

const task_ = (id: string, title: string, minutes: number, extra: Partial<QueueTask> = {}): QueueTask => ({ ...held(id, title, minutes), ...extra });
const queue = (name: string, places: number, tasks: readonly QueueTask[] = [], extra: Partial<Queue> = {}): Queue => ({ name, places, used: tasks.filter((one) => one.held === true).length, tasks, ...extra });

function queuesWorld(projects: QueuesAnswer["projects"], extra: Partial<QueuesAnswer> = {}, left = 62): StandIn {
  const w = world();
  w.card["/v1/queues"] = () => ({ body: { projects, agents: [{ name: "claude", used: 3 }, { name: "codex", used: 0 }, { name: "pi", used: 2 }], nodes: [], ...extra } });
  w.card["/v1/settings/agents/usage"] = () => ({ body: { usage: [{ id: "claude", title: "Claude", windows: [{ label: "5h", leftPercent: left }], stale: false }] } });
  return w;
}

const LONG = "The server tells what each queue does: places, tasks and what they wait for";
const waitingForTasks = task_("261222-w9qe", LONG, 65, {
  queue: "pi",
  state: "queued",
  held: false,
  reason: "waiting for tasks: 261222-h7mc, 261222-r3vy",
  reasonLine: { code: "waiting-for-tasks", text: "waiting for tasks: 261222-h7mc, 261222-r3vy", tasks: ["261222-h7mc", "261222-r3vy"] },
});

test("PhoneQueues 1: in a bot's chat, the agents and then each project apart", async () => {
  const w = queuesWorld([
    { project: "operad", queues: [queue("claude", 3, [held("261222-k4tn", "Pair again", 12)]), queue("pi", 2, [waitingForTasks]), queue("review", 1)] },
    { project: "atlas", queues: [queue("claude", 2, [held("261222-t5bn", "Map tiles", 18)])] },
  ]);
  const app = await openBot(w);
  await command(app, "/queues");
  await app.waitFor("id:card-project:atlas");
  expect(app.shows("id:card-project:operad")).toBe(true);
  expect(app.layout("id:card-project:operad")?.y ?? 0).toBeLessThan(app.layout("id:card-project:atlas")?.y ?? 0);
  for (const text of ["Only you see this", "Claude", "Codex", "pi", "62% left", "waiting for tasks: "]) expect(app.texts()).toContain(text);
  expect(app.accessibility("id:card-row:operad/pi:261222-w9qe")?.label).toBe(`Queued, waiting, ${LONG}, 261222-w9qe, waiting for tasks: 261222-h7mc, 261222-r3vy, 1h 5m`);
});

test("PhoneQueues 2: every place taken, the rest waiting for one", async () => {
  const full = queue("claude", 3, [held("261222-k4tn", "One", 52), held("261222-p8wd", "Two", 31), held("261222-v2hk", "Three", 6), queued("261222-c6fz", "Four", 14)]);
  const w = queuesWorld([{ project: "operad", queues: [full, queue("review", 1, [held("261222-j8ds", "Five", 7)])] }], {}, 4);
  const app = await openChat(w);
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/claude");
  expect(app.accessibility("id:places:operad/claude")?.label).toBe("3 of 3 places taken");
  expect(app.accessibility("id:places:operad/review")?.label).toBe("1 of 1 places taken");
  for (const text of ["3/3", "1/1", "4% left", "waiting for a place"]) expect(app.texts()).toContain(text);
  expect(app.shows("id:card-project:operad")).toBe(true);
  expect(app.shows("text:operad")).toBe(false);
});

test("PhoneQueues 3: nothing runs: each queue is one line", async () => {
  const w = queuesWorld([{ project: "operad", queues: [queue("claude", 3), queue("pi", 2), queue("checks", 2), queue("review", 1)] }]);
  const app = await openChat(w);
  await command(app, "/queues");
  await app.waitFor("id:queue:operad/review");
  for (const text of ["0/3", "0/2", "0/1"]) expect(app.texts()).toContain(text);
  for (const name of ["claude", "pi", "checks", "review"]) expect(app.layout(`id:queue:operad/${name}`)?.height ?? 0).toBeLessThanOrEqual(41);
});

test("PhoneQueues 5: on a screen of 320 a long title takes two lines and what it waits for goes under it", async () => {
  const w = queuesWorld([{ project: "operad", queues: [queue("pi", 2, [waitingForTasks])] }]);
  const app = await openChat(w, undefined, 320);
  await command(app, "/queues");
  await app.waitFor("id:card-row:operad/pi:261222-w9qe");
  const title = app.layout(`text:${LONG}`);
  const status = app.layout("text:waiting for tasks:");
  const card = app.layout("id:command-card");
  expect(title?.height).toBe(44);
  expect(status?.y ?? 0).toBeGreaterThan((title?.y ?? 0) + 43);
  expect((card?.x ?? 0) + (card?.width ?? 999)).toBeLessThanOrEqual(320);
  expect((status?.x ?? 999) + (status?.width ?? 999)).toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0));
});

const onNode = (name: string): Queue => queue(name, 3, [task_("261222-m2xa", "Send a long report", 4, { state: "working", step: "check", checks: ["bash scripts/verify.sh server"] })], { workerNode: name });
const node = (name: string, online: boolean, ago: number) => ({ name, fingerprint: "f", joinedAt: 0, online, ready: online, lastSeenAt: NOW - ago * MINUTE });

test("PhoneQueues 6: a queue on a worker node has the machine and its state on a line under it", async () => {
  const shared = task_("261222-m2xa", "Send a long report", 4, { queue: "linux", step: "check", checks: ["bash scripts/verify.sh server"] });
  const w = queuesWorld([{ project: "operad", queues: [queue("linux", 3, [shared], { workerNode: "linux" }), queue("checks", 2, [shared])] }], { nodes: [node("linux", true, 0)] });
  const app = await openChat(w);
  await command(app, "/queues");
  await app.waitFor("id:node:operad/linux");
  const places = app.layout("id:places:operad/linux");
  const line = app.layout("id:node:operad/linux");
  expect(line?.y ?? 0).toBeGreaterThan((places?.y ?? 0) + (places?.height ?? 0));
  for (const text of ["linux", "Online", "bash scripts/verify.sh server", "Queue linux"]) expect(app.texts()).toContain(text);
});

test("PhoneQueues 7: a worker node that does not answer says when it was last seen, and its tasks why they wait", async () => {
  const why = 'worker node "linux" does not answer';
  const stuck = task_("261222-y4gp", "Read a GPX file", 9, { state: "queued", held: false, reason: why });
  const w = queuesWorld([{ project: "operad", queues: [queue("linux", 3, [stuck], { workerNode: "linux" })] }], { nodes: [node("linux", false, 12)] });
  const app = await openChat(w);
  await command(app, "/queues");
  await app.waitFor("id:node:operad/linux");
  expect(app.texts()).toContain("Last seen 12m ago");
  expect(app.texts()).toContain(why);
  expect(app.texts()).toContain("0/3");
});

test("PhoneQueues 8: on a screen of 320 a long machine name is cut and its state stays whole", async () => {
  const name = "build-linux-arm64-02-in-the-back-room-of-the-office";
  const w = queuesWorld([{ project: "operad", queues: [{ ...onNode(name), name: "linux" }] }], { nodes: [node(name, false, 120)] });
  const app = await openChat(w, undefined, 320);
  await command(app, "/queues");
  await app.waitFor("id:node:operad/linux");
  const card = app.layout("id:command-card");
  const machine = app.layout("id:node-name:operad/linux");
  const state = app.layout("id:node-state:operad/linux");
  expect(app.texts()).toContain("Last seen 2h ago");
  // One line each: the name is cut where the line ends, the state after it keeps its own width.
  expect([machine?.height, state?.height]).toEqual([20, 20]);
  expect((machine?.x ?? 0) + (machine?.width ?? 0)).toBeLessThan(state?.x ?? 0);
  expect((state?.x ?? 999) + (state?.width ?? 999)).toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0));
  expect(state?.width ?? 0).toBeGreaterThan(90);
});

type TodayProject = TodayAnswer["projects"][number];

const summary = (id: string, title: string) => task(id, { title, state: "pending" });
const day = (project: string, extra: Partial<TodayProject> = {}): TodayProject => ({ project, working: 0, opened: 0, waiting: [], waitingCount: 0, merged: [], mergedCount: 0, sentBack: [], sentBackCount: 0, ...extra });
const merged = (id: string, title: string) => ({ id, title, endedAt: NOW - 60 * MINUTE, tookMs: 130 * MINUTE });

function todayWorld(projects: readonly TodayProject[]): StandIn {
  const w = world();
  w.card["/v1/today"] = () => ({ body: { projects } });
  return w;
}

test("PhoneToday 1: in a task's chat, the counts and the three lists", async () => {
  const w = todayWorld([
    day("operad", {
      working: 3,
      opened: 5,
      waiting: [
        { kind: "task", task: { ...summary("261222-m2xa", "Send a long report"), reason: "waiting for you to accept the task" } },
        { kind: "question", chat: "chat-q", question: { id: "q1", text: "Which one?", askedAt: NOW }, task: summary("261222-k4tn", "Pair again") },
      ],
      waitingCount: 2,
      merged: [merged("261222-h7mc", "One place for the agents")],
      mergedCount: 4,
      sentBack: [{ id: "261222-w9qe", title: "Each queue", state: "working", times: 3, by: { check: 2, review: 1 } }],
      sentBackCount: 2,
    }),
  ]);
  const app = await openChat(w);
  await command(app, "/today");
  await app.waitFor("id:card-section:sentBack");
  expect(app.accessibility("text:Waiting for you")).toBeDefined();
  for (const text of ["3", "5", "4", "asks a question", "waiting for you to accept the task", "sent back 3 times", "2h 10m"]) expect(app.texts()).toContain(text);
  const y = (id: string): number => app.layout(`id:card-section:${id}`)?.y ?? 0;
  expect(y("waiting")).toBeLessThan(y("merged"));
  expect(y("merged")).toBeLessThan(y("sentBack"));
});

test("PhoneToday 2: in a bot's chat, each project under its name with its own counts", async () => {
  const w = todayWorld([day("operad", { working: 3, opened: 5 }), day("atlas", { working: 1, opened: 2, merged: [merged("261222-y4gp", "Read a GPX file")], mergedCount: 1 })]);
  const app = await openBot(w);
  await command(app, "/today");
  await app.waitFor("id:card-project:atlas");
  expect(app.layout("id:card-project:operad")?.y ?? 0).toBeLessThan(app.layout("id:card-project:atlas")?.y ?? 0);
  expect(app.shows("text:operad")).toBe(true);
  expect(app.shows("text:atlas")).toBe(true);
  expect(app.shows("id:card-row:merged:261222-y4gp")).toBe(true);
});

test("PhoneToday 3: nothing happened today", async () => {
  const w = todayWorld([day("operad")]);
  const app = await openChat(w);
  await command(app, "/today");
  await app.waitFor("text:Nothing here");
  for (const text of ["Working", "Opened today", "0"]) expect(app.texts()).toContain(text);
  expect(app.shows("id:card-section:waiting")).toBe(false);
});

const wellChecks: readonly DoctorCheck[] = [
  check("server", { version: "0.9.2", since: NOW - 76 * 60 * MINUTE }),
  check("store"),
  check("disk", { usedBytes: 12.4 * 1024 ** 3, freeBytes: 212 * 1024 ** 3, storeBytes: 48 * 1024 ** 2 }),
  check("agent", { agent: "claude" }),
  check("bot", { bot: "Assistant" }),
  check("telegram", { connected: true }),
  check("tailnet", { connected: true, address: "operad.example.ts.net" }),
  check("project", { project: "operad" }),
];

function doctorWorld(checks: readonly DoctorCheck[]): StandIn {
  const w = world();
  w.card["/v1/doctor"] = () => ({ body: { checks, checkedAt: NOW, ageMs: 0 } });
  return w;
}

test("PhoneDoctor 1: nothing is wrong: the head says so, and each thing has a row", async () => {
  const app = await openChat(doctorWorld(wellChecks));
  await command(app, "/doctor");
  await app.waitFor("id:card-check:disk");
  expect(app.texts()).toContain("No problems");
  for (const area of ["server", "database", "agents", "bots", "telegram", "tailscale", "projects", "disk"]) expect(app.shows(`id:card-check:${area}`)).toBe(true);
  for (const text of ["48 MB", "No errors", "1 ready", "1 running", "Connected", "1 folder found", "212 GB free", "12.4 GB used by operad"]) expect(app.texts()).toContain(text);
});

test("PhoneDoctor 2: two problems come first, each with what to do", async () => {
  const bad: readonly DoctorCheck[] = [
    check("telegram", { state: "failed", problem: "token-refused", bot: "Assistant" }),
    check("project", { state: "failed", problem: "no-folder", project: "harbor", path: "~/code/harbor" }),
  ];
  const app = await openChat(doctorWorld([...wellChecks.filter((one) => one.code !== "telegram"), ...bad]));
  await command(app, "/doctor");
  await app.waitFor("id:card-check:server");
  for (const text of ["2 problems", "Telegram refuses the token of the bot Assistant", "Paste a new token in Settings, Telegram.", "The folder of harbor is missing"]) expect(app.texts()).toContain(text);
  expect(app.shows("id:card-check:telegram")).toBe(false);
  const first = app.layout("text:Telegram refuses the token of the bot Assistant");
  expect(first?.y ?? 9999).toBeLessThan(app.layout("id:card-check:server")?.y ?? 0);
});

test("a card opened while the person reads above the end moves nothing they read", async () => {
  const w = world();
  const many = Array.from({ length: 40 }, (_, at) => message(`m${at}`, `message number ${at}`, { from: "person", time: NOW - (40 - at) * MINUTE }));
  const inHand = w.chats["chat-t"];
  if (inHand !== undefined) w.chats["chat-t"] = { ...inHand, messages: many };
  const app = await openChat(w);
  await app.scroll("id:messages", -600);
  const list = app.layout("id:messages");
  const seen = Array.from({ length: 40 }, (_, at) => `message number ${at}`).find((text) => {
    const box = app.layout(`text:${text}`);
    return box !== null && list !== null && box.y > list.y + 40;
  });
  expect(seen).toBeDefined();
  const before = app.layout(`text:${seen ?? ""}`)?.y;
  await command(app, "/today");
  await app.wait(1_000);
  expect(app.layout(`text:${seen ?? ""}`)?.y).toBe(before);
});

test("in a chat that shows only its newest messages \"/\" and the card work, and older ones read in above move nothing", async () => {
  const w = world();
  const many = Array.from({ length: 100 }, (_, at) => message(`m${at}`, `message number ${at}`, { from: "person", time: NOW - (100 - at) * MINUTE }));
  const inHand = w.chats["chat-t"];
  if (inHand !== undefined) w.chats["chat-t"] = { ...inHand, messages: many };
  const app = await openChat(w);
  await app.waitFor("id:message:m99");
  const reads = w.chatReads;
  await command(app, "/today");
  // The older ones come later on the page's clock, so that the place can be read before they do.
  w.chatDelay = 5_000;
  await toTop(app);
  await app.waitUntil(() => w.chatReads === reads + 1);
  const before = app.layout("id:message:m60")?.y;
  expect(before).toBeDefined();
  expect(app.shows("id:message:m59")).toBe(false);
  await app.wait(5_000);
  expect(app.layout("id:message:m60")?.y).toBe(before);
  await app.scroll("id:messages", -300);
  await app.waitFor("id:message:m59");
  // The card is still the last thing in the chat, and there is one.
  await app.scroll("id:messages", 100_000);
  await app.waitFor("id:command-card");
  await app.waitFor("id:message:m99");
  const card = app.layout("id:command-card");
  const last = app.layout("id:message:m99");
  expect(card?.y ?? 0).toBeGreaterThanOrEqual((last?.y ?? 0) + (last?.height ?? 0));
  expect(app.texts().filter((text) => text === "Only you see this")).toHaveLength(1);
});

// ---------------------------------------------------------------- /usage (boards PhoneUsage)

const plans = [
  {
    id: "claude",
    title: "Claude Max 20x",
    plan: "Max 20x",
    windows: [
      { label: "5h", leftPercent: 12, resetsAt: NOW + 45 * MINUTE },
      { label: "7d", leftPercent: 0, resetsAt: NOW + 30 * 60 * MINUTE },
      { label: "30d", leftPercent: 90 },
    ],
    stale: false,
  },
  { id: "codex", title: "Codex", windows: [{ label: "7d", leftPercent: 74 }], stale: true, error: "timed out", checkedAt: NOW - 12 * MINUTE },
  { id: "grok", title: "Grok", windows: [], stale: true, error: "grok is not logged in" },
  { id: "opencode-go", title: "OpenCode Go", windows: [], stale: false },
];

test("/usage: each plan with its windows, the state in words and colour, old and unreadable ones, and no line beside the command", async () => {
  const w = world();
  w.card["/v1/settings/agents/usage"] = () => ({ body: { usage: plans } });
  const app = await openChat(w);
  await command(app, "/usage");
  await app.waitFor("id:usage:grok");
  for (const text of ["Claude", "Max 20x", "5h", "12% left", "resets in 45m", "7d", "Limit reached", "resets in 1d 6h", "Codex", "74% left", "Not current, read 12m ago", "Not current: grok is not logged in"]) expect(app.texts()).toContain(text);
  expect(app.shows("id:card-head")).toBe(false);
  expect(app.accessibility("id:usage-row:claude:1")?.label).toBe("7d, Limit reached, resets in 1d 6h");
  expect(app.shows("id:usage:opencode-go >> id:agent-mark:opencode-go")).toBe(true);
  const bar = app.layout("id:usage-bar:claude:0");
  expect(bar?.height).toBe(6);
  expect(app.viewStyle("id:usage-bar:claude:0")?.boxShadow?.[0]).toMatchObject({ x: 0, y: 0, blur: 0, spread: 1, inset: true });
  expect(Math.round(((app.layout("id:usage-fill:claude:0")?.width ?? 0) / (bar?.width ?? 1)) * 100)).toBe(12);
  expect(app.layout("id:usage-fill:claude:1")?.width ?? 0).toBe(0);
  // Low is in the colour of a warning, used up in that of an error, and neither is the plain colour.
  const colour = (text: string) => app.spanStyle(`text:${text}`)?.color;
  expect(new Set([colour("12% left"), colour("Limit reached"), colour("90% left")]).size).toBe(3);
  // The reset stands under the share, on the bar's line.
  expect(app.layout("id:usage-bar:claude:0")?.y ?? 0).toBeGreaterThan(app.layout("id:usage-share:claude:0")?.y ?? 9999);
  expect(sent(w)).toEqual([]);
});

test("/usage in Chinese, with eight windows", async () => {
  const w = world();
  w.card["/v1/settings/agents/usage"] = () => ({ body: { usage: [{ id: "claude", title: "Claude", windows: Array.from({ length: 8 }, (_, at) => ({ label: `w${at}`, leftPercent: at === 7 ? 0 : 50 })), stale: false }] } });
  const app = await openChat(w, ["zh-CN"]);
  await command(app, "/usage");
  await app.waitFor("id:usage-row:claude:7");
  expect(app.texts()).toContain("已到上限");
  expect(app.texts()).toContain("剩余 50%");
});

// The reset time beside the bar: the longest real values, on the narrowest iPhone, at each text size of Settings and at
// two of the iPhone's own, which the app follows until one is chosen; at the larger the text and a bar of 72 no longer fit
// on one line.
const RESETS = [20 * 24 * 60 + 22 * 60, 29 * 24 * 60 + 23 * 60, 23 * 60 + 59, 4 * 60 + 58, undefined, 3 * 24 * 60 + 4 * 60];
const SIZES = [
  { name: "90 %", scale: "90", fontScale: 1, under: false },
  { name: "100 %", scale: "100", fontScale: 1, under: false },
  { name: "110 %", scale: "110", fontScale: 1, under: false },
  { name: "125 %", scale: "125", fontScale: 1, under: false },
  { name: "the iPhone's own 150 %", scale: undefined, fontScale: 1.5, under: undefined },
  { name: "the iPhone's own 200 %", scale: undefined, fontScale: 2, under: true },
] as const;

for (const languages of [["en-US"], ["zh-CN"]]) {
  for (const size of SIZES) {
    test(`/usage on 320 in ${languages[0]} at ${size.name}: the reset time is one line over nothing, and the bars are of one length`, async () => {
      const w = world();
      const windows = RESETS.map((minutes, at) => ({ label: `w${at}`, leftPercent: at === 5 ? 0 : 100, ...(minutes === undefined ? {} : { resetsAt: NOW + minutes * MINUTE }) }));
      w.card["/v1/settings/agents/usage"] = () => ({ body: { usage: [{ id: "claude", title: "Claude", windows, stale: false }] } });
      const app = await openPhone("./App.tsx", w, { clock: { time: NOW }, languages, width: 320, height: 700, fontScale: size.fontScale, storage: { settings: JSON.stringify({ address: SERVER }), ...(size.scale === undefined ? {} : { scale: size.scale }) } });
      await app.waitFor("id:row:task:261222-aaaa");
      await app.press("id:row:task:261222-aaaa");
      await app.waitFor("id:draft");
      await command(app, "/usage");
      await app.waitFor("id:usage-row:claude:5");
      const box = (id: string) => {
        const found = app.layout(`id:${id}`);
        if (found === null) throw new Error(`no ${id}`);
        return found;
      };
      const card = box("command-card");
      // One line of the reset's own size, as the header's words of that size have it.
      const line = app.layout(`text:${languages[0] === "zh-CN" ? "只有你能看到" : "Only you see this"}`)?.height ?? 0;
      expect(line).toBeGreaterThan(0);
      const bars = RESETS.map((_, at) => box(`usage-bar:claude:${at}`));
      expect(new Set(bars.map((bar) => Math.round(bar.width))).size).toBe(1);
      expect(bars[0]?.width ?? 0).toBeGreaterThanOrEqual(72);
      for (const [at, minutes] of RESETS.entries()) {
        if (minutes === undefined) continue;
        const reset = box(`usage-reset:claude:${at}`);
        const share = box(`usage-share:claude:${at}`);
        const row = box(`usage-row:claude:${at}`);
        const bar = box(`usage-bar:claude:${at}`);
        expect(reset.height).toBeLessThanOrEqual(line + 0.5);
        expect(reset.y).toBeGreaterThanOrEqual(share.y + share.height - 0.5);
        expect(reset.y + reset.height).toBeLessThanOrEqual(row.y + row.height + 0.5);
        expect(reset.x).toBeGreaterThanOrEqual(row.x - 0.5);
        expect(reset.x + reset.width).toBeLessThanOrEqual(card.x + card.width);
        // Beside the bar, or under it and at the row's right edge, the same for every row of the card.
        const under = reset.y >= bar.y + bar.height;
        if (size.under !== undefined) expect(under).toBe(size.under);
        expect(under).toBe(box("usage-reset:claude:0").y >= box("usage-bar:claude:0").y + box("usage-bar:claude:0").height);
        if (under) expect(Math.round(reset.x + reset.width)).toBe(Math.round(row.x + row.width));
        else expect(reset.x).toBeGreaterThanOrEqual(bar.x + bar.width);
      }
    });
  }
}

// The other words of a card that stand beside each other: the header's, on every card, and a check's at its side.
for (const languages of [["en-US"], ["zh-CN"]]) {
  for (const size of [{ name: "125 %", scale: "125", fontScale: 1 }, { name: "the iPhone's own 200 %", scale: undefined, fontScale: 2 }]) {
    test(`/doctor on 320 in ${languages[0]} at ${size.name}: the header's words, Close and a check's side text stay in the card`, async () => {
      const app = await openPhone("./App.tsx", world({ problems: true }), { clock: { time: NOW }, languages, width: 320, height: 700, fontScale: size.fontScale, storage: { settings: JSON.stringify({ address: SERVER }), ...(size.scale === undefined ? {} : { scale: size.scale }) } });
      await app.waitFor("id:row:task:261222-aaaa");
      await app.press("id:row:task:261222-aaaa");
      await app.waitFor("id:draft");
      await command(app, "/doctor");
      await app.waitFor("text:operad.example.ts.net");
      const box = (selector: string) => {
        const found = app.layout(selector);
        if (found === null) throw new Error(`no ${selector}`);
        return found;
      };
      const right = (selector: string): number => box(selector).x + box(selector).width;
      const note = `text:${languages[0] === "zh-CN" ? "只有你能看到" : "Only you see this"}`;
      const edge = right("id:command-card");
      expect(right("id:card-head")).toBeLessThanOrEqual(box(note).x);
      expect(right(note)).toBeLessThanOrEqual(box("id:card-close").x);
      expect(right("id:card-close")).toBeLessThanOrEqual(edge);
      expect(right("text:operad.example.ts.net")).toBeLessThanOrEqual(edge);
      // The header grows with its words.
      expect(box(note).y).toBeGreaterThanOrEqual(box("id:card-header").y);
      expect(box(note).y + box(note).height).toBeLessThanOrEqual(box("id:card-header").y + box("id:card-header").height);
    });
  }
}

// /queues and /today with their project headings, which only a card about all projects has: every text is inside what
// holds it, over no other and not past the card, at each text size of Settings and at the iPhone's own 200 %.
const CARD_SIZES = [
  { name: "90 %", scale: "90", fontScale: 1 },
  { name: "100 %", scale: "100", fontScale: 1 },
  { name: "110 %", scale: "110", fontScale: 1 },
  { name: "125 %", scale: "125", fontScale: 1 },
  { name: "the iPhone's own 200 %", scale: undefined, fontScale: 2 },
] as const;

type Frame = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
type Drawn = { readonly type: string; readonly hidden?: boolean; readonly testID?: string; readonly frame: Frame; readonly children: readonly Drawn[] };

function cardProblems(app: App): string[] {
  const problems: string[] = [];
  const texts: Frame[] = [];
  const card = app.layout("id:command-card");
  if (card === null) return ["no card"];
  const walk = (nodes: readonly Drawn[], inCard: boolean, parent: Frame | undefined): void => {
    for (const node of nodes) {
      if (node.hidden === true) continue;
      const inside = inCard || node.testID === "command-card";
      const at = node.frame;
      if (inside && node.type === "text" && at.width > 0) {
        texts.push(at);
        if (parent !== undefined && (at.y < parent.y - 1 || at.y + at.height > parent.y + parent.height + 1)) problems.push(`taller than what holds it: ${JSON.stringify(at)} in ${JSON.stringify(parent)}`);
        if (at.x + at.width > card.x + card.width + 1) problems.push(`past the card: ${JSON.stringify(at)}`);
      }
      walk(node.children, inside, at);
    }
  };
  walk(app.layoutTree() as readonly Drawn[], false, undefined);
  for (const [index, one] of texts.entries()) {
    for (const other of texts.slice(index + 1)) {
      const across = Math.min(one.x + one.width, other.x + other.width) - Math.max(one.x, other.x);
      const down = Math.min(one.y + one.height, other.y + other.height) - Math.max(one.y, other.y);
      if (across > 1 && down > 1) problems.push(`over another: ${JSON.stringify(one)} ${JSON.stringify(other)}`);
    }
  }
  return problems;
}

function allProjectsWorld(): StandIn {
  const w = queuesWorld([
    { project: "operad", queues: [queue("claude", 3, [held("261222-k4tn", "Pair again", 12)]), queue("pi", 2, [waitingForTasks])] },
    { project: "atlas", queues: [queue("claude", 2, [held("261222-t5bn", "Map tiles", 18)])] },
  ]);
  const today = todayWorld([day("operad", { working: 3, opened: 5, merged: [merged("261222-h7mc", "One place for the agents")], mergedCount: 1 }), day("atlas", { working: 1, opened: 2 })]).card["/v1/today"];
  if (today !== undefined) w.card["/v1/today"] = today;
  w.chats["chat-b1"] = chat({ id: "chat-b1", messages: [message("b1", "Anything tomorrow?", { from: "person", time: NOW - MINUTE })] });
  return w;
}

for (const name of ["/queues", "/today"] as const) {
  for (const languages of [["en-US"], ["zh-CN"]]) {
    for (const size of CARD_SIZES) {
      test(`${name} on 320 in ${languages[0]} at ${size.name}: every heading and line holds its text`, async () => {
        const app = await openPhone("./tab-check.tsx", allProjectsWorld(), { clock: { time: NOW }, languages, width: 320, height: 2000, fontScale: size.fontScale, storage: { settings: JSON.stringify({ address: SERVER }), ...(size.scale === undefined ? {} : { scale: size.scale }) } });
        await app.waitFor("id:inbox");
        await app.press("id:go:bots");
        await app.press("id:owner:bot:b1");
        await app.press("id:topic-row:main");
        await app.waitFor("id:draft");
        await command(app, name);
        await app.waitFor("id:card-project:atlas");
        expect(cardProblems(app)).toEqual([]);
      });
    }
  }
}

// A read of the plans moves nothing: not a chip of the agents' line, and not a row under it.
const PLACES = ["id:command-card", "id:card-agents", "id:card-agent:claude", "id:card-agent:codex", "id:card-agent:pi", "id:queue:operad/claude", "id:card-row:operad/claude:261222-k4tn"];
type Left = readonly (readonly [string, number])[];
const MOVES: readonly { readonly name: string; readonly first: Left; readonly next: Left; readonly by: "first read" | "opening again" | "later read"; readonly shows: string; readonly gone?: boolean }[] = [
  { name: "nothing known, then numbers", first: [], next: [["claude", 62]], by: "first read", shows: "62% left" },
  { name: "known numbers, then one of another width", first: [["claude", 62]], next: [["claude", 5]], by: "opening again", shows: "5% left" },
  { name: "an agent with no plan gets one at a later read", first: [["claude", 62]], next: [["claude", 62], ["pi", 9]], by: "later read", shows: "9% left" },
  { name: "an agent's plan goes away", first: [["claude", 62], ["codex", 41]], next: [["claude", 62]], by: "later read", shows: "41% left", gone: true },
];

for (const width of [320, 390, 430]) {
  for (const move of MOVES) {
    test(`/queues at width ${width}: ${move.name}, and no line moves`, async () => {
      const w = queuesWorld([{ project: "operad", queues: [queue("claude", 3, [held("261222-k4tn", "Pair again", 12)])] }]);
      const plans = (left: Left): void => {
        const usage = left.map(([id, leftPercent]) => ({ id, title: id, windows: [{ label: "5h", leftPercent }], stale: false }));
        w.card["/v1/settings/agents/usage"] = () => ({ body: { usage }, delay: 20_000 });
      };
      // After the first read of the plans and the minute it counts for.
      if (move.by === "later read") w.streams.push({ body: "", parts: [{ delay: 120_000, body: event(1, { type: "queues" }) }] });
      plans(move.by === "first read" ? move.next : move.first);
      const app = await openChat(w, undefined, width);
      await command(app, "/queues");
      await app.waitFor("id:card-row:operad/claude:261222-k4tn");
      if (move.by !== "first read") {
        await app.waitFor("text:62% left", { timeout: 25_000 });
        plans(move.next);
      }
      if (move.by === "opening again") {
        await app.press("id:card-close");
        await app.waitFor("id:command-card", { state: "gone" });
        await command(app, "/queues");
        await app.waitFor("id:card-row:operad/claude:261222-k4tn");
      }
      const places = () => PLACES.map((id) => app.layout(id));
      const before = places();
      await app.waitFor(`text:${move.shows}`, { timeout: 150_000, ...(move.gone === true ? { state: "gone" as const } : {}) });
      expect(places()).toEqual(before);
    });
  }
}
