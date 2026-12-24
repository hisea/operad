// Headless tests of Tasks, Projects, Bots and Settings (`nsh test pages.test.tsx`): the filters and their groups, Done
// read in parts, a project's page, a bot's chat, the theme and leaving the server, in the four themes
// and in Chinese. The server is a stand-in (./stand-in.ts) and the keychain a map.
import { expect, test, type App } from "nsh/test";
import { openPhone } from "./test-app";
import appConfig from "./nsh.json";
import { type PhoneTab } from "../../desktop/src/logic/phonetabs";
import { PART } from "../../desktop/src/logic/phonetasks";
import { event, makeStandIn, OTHER_SERVER, routes, SERVER, TOKEN, type StandIn } from "./stand-in";
import { bot, chat, message, task, taskDetail } from "../../desktop/test/fixtures";
import type { LinkProgressState, TaskState, TaskSummary } from "../../desktop/src/api/operad-api";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const MINUTE = 60_000;

interface Options {
  readonly theme?: string;
  readonly language?: string;
  readonly languages?: string[];
  readonly keychain?: Map<string, string>;
  readonly other?: StandIn;
}

function openApp(w: StandIn, options: Options = {}): Promise<App> {
  return openPhone("./tab-check.tsx", w, {
    ...(options.keychain === undefined ? {} : { keychain: options.keychain }),
    clock: { time: NOW },
    storage: {
      settings: JSON.stringify({ address: SERVER }),
      ...(options.theme === undefined ? {} : { theme: options.theme }),
      ...(options.language === undefined ? {} : { language: options.language }),
    },
    network: { ...routes(w), ...(options.other === undefined ? {} : routes(options.other, OTHER_SERVER)) },
    languages: options.languages,
  });
}

/** Chooses a tab of the system's bar by its place in the app's own order. */
async function goTo(app: App, tab: PhoneTab): Promise<void> {
  await app.press(`id:go:${tab}`);
}

const row = (id: string, state: TaskState, title: string, extra: Partial<TaskSummary> = {}): TaskSummary =>
  task(id, { title, state, model: "anthropic/opus", updatedAt: NOW - 5 * MINUTE, ...extra });

/** The Active filter of the Tasks board: two pending, two working, two queued. */
function withActive(w: StandIn): void {
  w.tasks = [
    row("t1", "pending", "Desktop on nsh: the native module", { reason: "waiting for acceptance" }),
    row("t2", "pending", "Telegram: send a long report as one message", { reason: "checks failed", owner: { type: "bot", id: "b1" }, updatedAt: NOW - 6 * MINUTE }),
    row("t3", "working", "Phone: pair again after a token is revoked", { step: "work", updatedAt: NOW - 7 * MINUTE }),
    row("t4", "working", "Review of Desktop on nsh", { step: "review", reviewOf: "t1", updatedAt: NOW - 8 * MINUTE }),
    row("t5", "queued", "Desktop on nsh: shell, pairing, pages, inbox", { reason: "waiting for t1", updatedAt: NOW - 9 * MINUTE }),
    row("t6", "queued", "Desktop on nsh: the chat page", { reason: "waiting for t5", updatedAt: NOW - 10 * MINUTE }),
    row("d1", "done", "A task that is done", { updatedAt: NOW - 3 * 60 * MINUTE }),
    row("c1", "closed", "A task that was closed", { updatedAt: NOW - 48 * 60 * MINUTE }),
  ];
  w.details["t2"] = taskDetail(task("t2", { state: "pending" }), { check: { passed: false, current: true } });
}

const startsWith = (app: App, text: string): boolean => app.texts().some((line) => line.startsWith(text));
const titles = (app: App, prefix: string): string[] => app.texts().filter((line) => line.startsWith(prefix));

test("Tasks opens on Active: Pending, Working and Queued with their counts, a row's icon, title and second line, and no review as a row", async () => {
  const w = makeStandIn();
  withActive(w);
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("text:Desktop on nsh: the native module");
  expect(app.texts()).toContain("Tasks");
  // Active is the chosen filter and the first of three.
  expect(app.shows("id:filter:active")).toBe(true);
  expect(app.shows("id:filter:done")).toBe(true);
  expect(app.shows("id:filter:closed")).toBe(true);
  expect(startsWith(app, "Pending")).toBe(true);
  expect(startsWith(app, "Working")).toBe(true);
  expect(startsWith(app, "Queued")).toBe(true);
  expect(app.shows("id:group:pending")).toBe(true);
  expect(app.shows("id:group:working")).toBe(true);
  expect(app.shows("id:group:queued")).toBe(true);
  // Rows, but not the review of a task that is in the list, and not the done or closed tasks.
  expect(app.shows("text:Phone: pair again after a token is revoked")).toBe(true);
  expect(app.shows("text:Review of Desktop on nsh")).toBe(false);
  expect(app.shows("text:A task that is done")).toBe(false);
  // The second line is the model with what the state says.
  expect(app.texts()).toContain("opus, waiting for acceptance");
  expect(app.texts()).toContain("opus, waiting for t1");
  await app.waitFor("id:icon:state-failed");
  expect(app.count("id:icon:state-failed")).toBe(1);
  expect(app.count("id:icon:state-pending")).toBe(1);
  // The read asked for the three states of Active and no others.
  expect(w.taskQueries).toContain("?state=pending&state=working&state=queued");
});

test("Done and Closed show their own tasks, and a filter chosen again shows its last answer at once", async () => {
  const w = makeStandIn();
  withActive(w);
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("text:Desktop on nsh: the native module");
  expect(app.accessibility("id:filter:active")?.selected).toBe(true);
  await app.press("id:filter:done");
  await app.waitFor("text:A task that is done");
  expect(app.accessibility("id:filter:done")?.selected).toBe(true);
  expect(app.shows("text:Desktop on nsh: the native module")).toBe(false);
  expect(app.texts()).toContain("opus, 3h ago");
  // Active again: its last answer is shown at once, while the read that this press begins has not ended.
  w.tasksHook = (query) => (query.getAll("state").includes("pending") ? { delay: 60_000, body: { tasks: [] } } : undefined);
  await app.press("id:filter:active");
  expect(app.shows("text:Desktop on nsh: the native module")).toBe(true);
  expect(app.shows("text:A task that is done")).toBe(false);
  await app.press("id:filter:closed");
  await app.waitFor("text:A task that was closed");
  expect(app.texts()).toContain("opus, 2d ago");
});

test("Done is taken in parts: the heading counts all of them, rows are made only near the screen, and more come as the list is scrolled", async () => {
  const w = makeStandIn();
  w.tasks = Array.from({ length: 450 }, (_, at) => row(`d${at}`, "done", `Done task ${at}`, { updatedAt: NOW - (at + 1) * MINUTE }));
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.press("id:filter:done");
  await app.waitFor("text:Done task 0");
  expect(app.texts()).toContain("Done  450");
  expect(app.count("id:group:done")).toBe(1);
  const first = titles(app, "Done task ").length;
  expect(first).toBeGreaterThan(5);
  expect(first).toBeLessThan(40);
  expect(app.shows("text:Done task 100")).toBe(false);
  expect(w.taskQueries.filter((query) => query === "?state=done")).toHaveLength(1);
  // Scrolled to the end of what was taken, the list takes the next part.
  for (let step = 0; step < 6; step += 1) await app.scroll("id:tasks-list", 1_500);
  const far = Math.max(...titles(app, "Done task ").map((line) => Number(line.slice("Done task ".length))));
  // Rows past the first part are made, the first rows are gone, and the heading stays at the top.
  expect(far).toBeGreaterThan(PART);
  expect(app.shows("text:Done task 0")).toBe(false);
  expect(app.texts()).toContain("Done  450");
  expect(titles(app, "Done task ").length).toBeLessThan(40);
});

const personSays = (id: string, text: string) => message(id, text, { from: "person", time: NOW - 10 * MINUTE });
const agentSays = (id: string, text: string) => message(id, text, { time: NOW - 5 * MINUTE });

// The chats of the stand-in's project p1 and bot b1, and of each task in its list.
function withChats(w: StandIn): void {
  w.chats["chat-p1"] = chat({ id: "chat-p1", kind: "project", owner: "p1", messages: [personSays("m1", "桌面端改用 nsh"), agentSays("m2", "Four tasks, each waiting for the one it needs.")], lastEventId: "1" });
  w.chats["chat-b1"] = chat({ messages: [personSays("m3", "Anything tomorrow morning?"), agentSays("m4", "A review at ten.")], lastEventId: "1" });
  for (const entry of w.tasks) {
    const id = String(entry["id"]);
    w.chats[`chat-${id}`] = chat({ id: `chat-${id}`, kind: "task", owner: id, task: entry, messages: [personSays(`m-${id}`, `Work on ${id}`)], lastEventId: "1" });
    w.details[id] ??= taskDetail(entry);
  }
}

test("a change of a task reads the filter in view again and no other; a read that ends after another server was paired shows nothing", async () => {
  const w = makeStandIn();
  withActive(w);
  w.streams.push({
    body: "",
    parts: [
      { body: event(1, { type: "task", task: "t1", owner: { type: "project", id: "p1" } }), delay: 5_000 },
      { body: event(2, { type: "task", task: "t1", owner: { type: "project", id: "p1" } }), delay: 1_000 },
    ],
  });
  const other = makeStandIn();
  other.projects = [{ id: "q1", name: "Elsewhere", chat: "chat-q1" }];
  other.tasks = [row("o1", "working", "The other server's task")];
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  const app = await openApp(w, { keychain, other });
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("text:Desktop on nsh: the native module");
  const active = (): number => w.taskQueries.filter((query) => query === "?state=pending&state=working&state=queued").length;
  const before = active();
  if (app.clock === null) throw new Error("the test needs a clock");
  w.tasks = w.tasks.map((entry) => (entry["id"] === "t1" ? { ...entry, title: "Desktop on nsh: renamed", updatedAt: NOW } : entry));
  await app.clock.runFor(5_000);
  await app.waitFor("text:Desktop on nsh: renamed");
  expect(active()).toBe(before + 1);
  // Done was never in view: it was not read for the change.
  expect(w.taskQueries.some((query) => query === "?state=done")).toBe(false);
  // The next read of the first server is slow; the person pairs another server meanwhile.
  w.tasksHook = () => ({ delay: 60_000, body: { tasks: [row("late", "working", "Late task of the first server")] } });
  await app.clock.runFor(1_000);
  await app.waitUntil(() => w.taskQueries.length > before + 1);
  // The first server is left (Unpair) with that read still on its way.
  await goTo(app, "settings");
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  await app.type("id:address", OTHER_SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:inbox");
  expect(app.shows("text:Desktop on nsh: renamed")).toBe(false);
  await goTo(app, "tasks");
  await app.waitFor("text:The other server's task");
  await app.clock.runFor(120_000);
  expect(app.shows("text:Late task of the first server")).toBe(false);
  expect(app.shows("text:Desktop on nsh: renamed")).toBe(false);
});

test("Projects lists each project with what waits on it; a project opens on its tasks, and the way back from a task comes to them", async () => {
  const w = makeStandIn();
  withActive(w);
  withChats(w);
  w.projects = [
    { id: "p1", name: "operad", chat: "chat-p1" },
    { id: "p2", name: "atlas", chat: "chat-p2" },
  ];
  w.inbox = () => ({ body: { items: [{ kind: "task", task: row("t1", "pending", "Desktop on nsh: the native module") }, { kind: "task", task: row("t9", "pending", "Another waits", { owner: { type: "project", id: "p1" } }) }] } });
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "projects");
  await app.waitFor("id:owner:project:p1");
  expect(app.texts()).toContain("Projects");
  expect(app.texts()).toContain("operad");
  expect(app.texts()).toContain("atlas");
  expect(app.texts()).toContain("2");
  expect(app.count("id:count:p1")).toBe(1);
  expect(app.count("id:count:p2")).toBe(0);
  await app.press("id:owner:project:p1");
  await app.waitFor("text:Desktop on nsh: the native module");
  // The way back says Projects; the title is the project's name; there is no chat and no tabs.
  expect(app.accessibility("id:back")?.label).toContain("Projects");
  expect(app.shows("id:page-title")).toBe(true);
  expect(app.texts()).toContain("operad");
  expect(app.shows("id:tab:chat")).toBe(false);
  expect(app.shows("id:draft")).toBe(false);
  expect(app.shows("id:tabs")).toBe(false);
  expect(w.taskQueries).toContain("?project=p1&state=pending&state=working&state=queued");
  // The task of the bot b1 is not a task of the project.
  expect(app.shows("text:Telegram: send a long report as one message")).toBe(false);
  await app.press("id:row:t3");
  await app.waitFor("id:task-id");
  await app.press("id:back");
  await app.waitFor("text:Desktop on nsh: the native module");
  await app.press("id:back");
  await app.waitFor("id:owner:project:p1");
});

/** The project's page of operad (p1), opened from Projects. */
async function openProject(change: (w: StandIn) => void = () => undefined): Promise<{ w: StandIn; app: App }> {
  const w = makeStandIn();
  withActive(w);
  withChats(w);
  w.projects = [{ id: "p1", name: "operad", chat: "chat-p1" }];
  change(w);
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "projects");
  await app.press("id:owner:project:p1");
  await app.waitFor("id:page:project");
  return { w, app };
}

test("a project's page with one bot: the button says Ask {bot} and opens the bot's chat with the text in the field, before the draft and once, and sends nothing", async () => {
  const w = makeStandIn();
  withActive(w);
  withChats(w);
  w.projects = [{ id: "p1", name: "operad", chat: "chat-p1" }];
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  // A draft already written in the bot's field.
  await goTo(app, "bots");
  await app.press("id:owner:bot:b1");
  await app.press("id:topic-row:main");
  await app.waitFor("id:draft");
  await app.type("id:draft", "is it red?");
  await app.press("id:back");
  await app.press("id:back");
  await goTo(app, "projects");
  await app.press("id:owner:project:p1");
  await app.waitFor("id:ask-bot");
  expect(app.accessibility("id:ask-bot")?.label).toBe("Ask Telegram");
  await app.press("id:page:project >> id:ask-bot");
  await app.waitFor("id:draft");
  await app.waitUntil(() => app.value("id:draft") === "About operad: is it red?");
  // The cursor is after the text, not at the draft's end.
  await app.type("id:draft", "the build: ");
  await app.waitUntil(() => app.value("id:draft") === "About operad: the build: is it red?");
  // The text goes in once.
  await app.press("id:back");
  await app.press("id:page:project >> id:ask-bot");
  await app.waitFor("id:draft");
  expect(app.value("id:draft")).toBe("About operad: the build: is it red?");
  expect(app.requests().filter((request) => request.method === "POST" && request.url.endsWith("/messages"))).toEqual([]);
});

test("a project's page with several bots: a sheet Ask a bot lists them, and the one chosen is asked", async () => {
  const { app } = await openProject((w) => {
    w.bots = [bot({ name: "Telegram" }), bot({ id: "b2", name: "Lint", chat: "chat-b2" })];
    w.chats["chat-b2"] = chat({ id: "chat-b2", kind: "bot", owner: "b2", messages: [] });
  });
  await app.waitFor("id:ask-bot");
  expect(app.accessibility("id:ask-bot")?.label).toBe("Ask a bot");
  expect(app.shows("id:ask-sheet")).toBe(false);
  await app.press("id:ask-bot");
  await app.waitFor("id:ask-sheet >> text:Ask a bot");
  await app.press("id:ask:b2");
  await app.waitFor("id:draft");
  expect(app.value("id:draft")).toBe("About operad: ");
});

test("a project's page with tasks and no bot has no button", async () => {
  const { app } = await openProject((w) => (w.bots = []));
  await app.waitFor("id:row:t1");
  expect(app.shows("id:tasks-filter")).toBe(true);
  expect(app.shows("id:ask-bot")).toBe(false);
});

test("a project with no task, and a bot: No task yet, one line and one button, with no filters", async () => {
  const { app } = await openProject((w) => (w.tasks = []));
  await app.waitFor("id:no-task >> text:No task yet");
  expect(app.shows("text:Tasks are opened by your bots. Ask one to open the first task.")).toBe(true);
  expect(app.shows("id:tasks-filter")).toBe(false);
  expect(app.shows("id:ask-bot")).toBe(false);
  const box = app.layout("id:no-task");
  const title = app.layout("id:no-task >> text:No task yet");
  const line = app.layout("id:no-task >> text:Tasks are opened by your bots. Ask one to open the first task.");
  const button = app.layout("id:ask-first");
  expect((title?.y ?? 0) - (box?.y ?? 0)).toBe(6);
  expect((line?.y ?? 0) - ((title?.y ?? 0) + (title?.height ?? 0))).toBe(4);
  expect((button?.y ?? 0) - ((line?.y ?? 0) + (line?.height ?? 0))).toBe(20);
  await app.press("id:ask-first >> text:Ask Telegram");
  await app.waitFor("id:draft");
  expect(app.value("id:draft")).toBe("About operad: ");
});

const NEW_BOT_OPTIONS = {
  agents: [
    { name: "claude", models: ["opus", "sonnet"], typed: false, efforts: ["low", "high"], access: ["plan", "edits", "full"], skills: true },
    { name: "agy", models: [], typed: true, efforts: [], access: ["full"], skills: true },
  ],
  skills: [{ path: "/Users/u/.claude/skills/review", name: "review", description: "Reads a change" }],
  folder: "/Users/u/.operad/bots",
};

/** A project with no task and no bot, its button pressed: the New bot page. */
async function openNewBot(): Promise<{ w: StandIn; app: App }> {
  const opened = await openProject((w) => {
    w.tasks = [];
    w.bots = [];
    w.botOptions = NEW_BOT_OPTIONS;
  });
  await opened.app.press("id:new-bot >> text:New bot");
  await opened.app.waitFor("id:name");
  return opened;
}

test("a project with no task and no bot: the line says to make a bot, and the button opens New bot", async () => {
  const { app } = await openProject((w) => {
    w.tasks = [];
    w.bots = [];
  });
  await app.waitFor("text:Tasks are opened by your bots. Make a bot first.");
  expect(app.shows("id:ask-first")).toBe(false);
  expect(app.shows("id:ask-bot")).toBe(false);
  expect(app.accessibility("id:new-bot")?.label).toBe("New bot");
  await app.press("id:new-bot");
  await app.waitFor("id:page:bot-new >> text:New bot");
  await app.press("id:cancel");
  await app.waitFor("id:no-task");
  expect(app.shows("id:page:bot-new")).toBe(false);
});

test("New bot: Create waits for a name, sends what was chosen in the rows and opens the bot", async () => {
  const { w, app } = await openNewBot();
  w.answers["/v1/bots"] = () => {
    const made = bot({ id: "b9", name: "Research", chat: "chat-b9" });
    w.bots = [made];
    w.chats["chat-b9"] = chat({ id: "chat-b9", kind: "bot", owner: "b9", messages: [] });
    return { status: 201, body: made };
  };
  expect(app.accessibility("id:create")?.disabled).toBe(true);
  await app.type("id:name", "Research");
  await app.press("id:row:model");
  await app.press("id:choice:opus");
  await app.press("id:row:effort");
  await app.press("id:choice:high");
  await app.press("id:access:plan");
  await app.press("id:row:folder");
  // The field starts with the default folder, so what is typed goes at its end.
  await app.type("id:folder", "work");
  await app.submit("id:folder");
  await app.press("id:row:skills");
  await app.press("id:skill:review");
  await app.keyboard.press("Escape");
  await app.press("id:create");
  await app.waitFor("text:A topic is a chat of its own. Research keeps the same memory and tools in every topic.");
  expect(w.posts.filter((post) => post.path === "/v1/bots").map((post) => JSON.parse(post.body))).toEqual([
    { name: "Research", agent: "claude", model: "opus", effort: "high", access: "plan", folder: "/Users/u/.operad/bots/work", skillPaths: ["/Users/u/.claude/skills/review"] },
  ]);
  expect(app.shows("id:page:bot-new")).toBe(false);
});

test("New bot: another agent drops what it does not know, and takes a typed model", async () => {
  const { app } = await openNewBot();
  await app.press("id:row:model");
  await app.press("id:choice:opus");
  await app.press("id:row:agent");
  await app.press("id:choice:agy");
  await app.waitFor("id:row:model >> text:Default");
  await app.waitFor("text:agy works only with full access.");
  expect(app.shows("id:row:effort")).toBe(false);
  await app.press("id:row:model");
  await app.type("id:model", "flash");
  await app.submit("id:model");
  await app.waitFor("id:row:model >> text:flash");
});

test("New bot: a refusal stands under its row, and the page stays", async () => {
  const { w, app } = await openNewBot();
  w.answers["/v1/bots"] = () => ({ status: 409, body: { message: "there is already a bot named Research", field: "name" } });
  await app.type("id:name", "Research");
  await app.press("id:create");
  await app.waitFor("id:problem:name");
  expect(app.shows("id:page:bot-new")).toBe(true);
});

test("the tasks the app holds stay when a project's page is opened, and go only when the server changes", async () => {
  const w = makeStandIn();
  withActive(w);
  withChats(w);
  w.tasks.push(row("t7", "working", "Review of a task that is done", { step: "review", reviewOf: "d1" }));
  w.projects = [{ id: "p1", name: "operad", chat: "chat-p1" }];
  const other = makeStandIn();
  other.tasks = [row("t7", "working", "Review of a task that is done", { step: "review", reviewOf: "d1" })];
  const app = await openApp(w, { other });
  await app.waitFor("id:inbox");
  // The review of d1 is a row while the app does not hold d1, and stops being one once the Done list has been read.
  await goTo(app, "tasks");
  await app.waitFor("id:row:t7");
  await app.press("id:filter:done");
  await app.waitFor("id:row:d1");
  await app.press("id:filter:active");
  await app.waitFor("id:row:t1");
  expect(app.shows("id:row:t7")).toBe(false);
  // A project's page reads, and slowly. What the app holds is not cleared meanwhile, so the review is still no row.
  w.tasksHook = () => ({ delay: 60_000, body: { tasks: [] } });
  await goTo(app, "projects");
  await app.press("id:owner:project:p1");
  await app.waitUntil(() => w.taskQueries.some((query) => query.startsWith("?project=p1")));
  await app.press("id:back");
  await goTo(app, "tasks");
  expect(app.shows("id:row:t1")).toBe(true);
  expect(app.shows("id:row:t7")).toBe(false);
  // Another server's tasks are not these: d1 is not held any more, so a review of d1 there is a row again.
  await goTo(app, "settings");
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  await app.type("id:address", OTHER_SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("id:row:t7");
});

test("Bots lists each bot with its agent and opens its page, whose list says the chat's last words", async () => {
  const w = makeStandIn();
  withChats(w);
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "bots");
  await app.waitFor("id:owner:bot:b1");
  expect(app.texts()).toContain("Bots");
  expect(app.texts()).toContain("Telegram");
  expect(app.texts()).toContain("claude");
  await app.press("id:owner:bot:b1");
  await app.waitFor("id:topic-row:main >> text:A review at ten.");
  expect(app.shows("id:tab:tasks")).toBe(false);
  expect(app.shows("id:task-id")).toBe(false);
  await app.press("id:back");
  await app.waitFor("id:owner:bot:b1");
});

test("a queued task opened from Tasks offers Move to front in its More menu, and the call is made", async () => {
  const w = makeStandIn();
  withActive(w);
  withChats(w);
  w.answers["/v1/tasks/t5/move-to-front"] = () => ({ body: row("t5", "queued", "Desktop on nsh: shell, pairing, pages, inbox", { updatedAt: NOW }) });
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("id:row:t5");
  await app.press("id:row:t5");
  await app.waitFor("id:more");
  // The way back says Tasks, as the page was opened from there.
  expect(app.texts()).toContain("Tasks");
  await app.press("id:more");
  await app.press("id:more:moveToFront");
  await app.waitUntil(() => w.posts.some((post) => post.path === "/v1/tasks/t5/move-to-front"));
  await app.press("id:back");
  await app.waitFor("id:row:t5");
});

test("Settings shows the server in use, the four themes as swatches that are chosen at once and kept, and Unpair leaves the server", async () => {
  const w = makeStandIn();
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  const app = await openApp(w, { keychain });
  await app.waitFor("id:inbox");
  await goTo(app, "settings");
  await app.waitFor("id:settings");
  for (const line of ["Settings", "This computer", "Address", "stand-in.local:8766", "Connected", "Theme", "Light", "Dark", "Paper", "Paper dark", "Unpair"]) expect(app.texts()).toContain(line);
  expect(app.accessibility("id:theme:light")?.checked).toBe("true");
  expect(app.accessibility("id:theme:paper")?.checked).toBe("false");
  // The swatch of a theme is drawn in that theme's own colors.
  expect(JSON.stringify(app.viewStyle("id:swatch:paper")).toLowerCase()).toContain("#fbf8f2");
  expect(JSON.stringify(app.viewStyle("id:swatch:dark")).toLowerCase()).toContain("#1c1c21");
  await app.press("id:theme:paper");
  // At once: the page itself is on the paper sheet, and the choice is kept on the phone.
  expect(JSON.stringify(app.viewStyle("id:settings")).toLowerCase()).toContain("#fbf8f2");
  expect(app.accessibility("id:theme:paper")?.checked).toBe("true");
  expect(app.accessibility("id:theme:light")?.checked).toBe("false");
  await app.waitUntil(() => app.storage()["theme"] === "paper");
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  expect(keychain.has(SERVER)).toBe(false);
  expect(app.storage()["settings"]).toBeUndefined();
  expect(app.shows("id:tabs")).toBe(false);
});

test("a saved theme is the one Settings shows chosen when the app opens", async () => {
  const app = await openApp(makeStandIn(), { theme: "paper-dark" });
  await app.waitFor("id:inbox");
  await goTo(app, "settings");
  await app.waitFor("id:settings");
  expect(app.accessibility("id:theme:paper-dark")?.checked).toBe("true");
});

test("a saved language choice wins over the phone's language when the app opens", async () => {
  for (const [language, languages, words] of [
    ["zh-Hans", ["en-US"], ["收件箱", "设置", "语言", "跟随系统"]],
    ["en", ["zh-Hans-CN"], ["Inbox", "Settings", "Language", "Follow the system"]],
  ] as const) {
    const app = await openApp(makeStandIn(), { language, languages: [...languages] });
    await app.waitFor("id:inbox");
    await app.waitFor(`text:${words[0]}`);
    await goTo(app, "settings");
    await app.waitFor("id:settings");
    for (const line of words.slice(1)) expect(app.texts()).toContain(line);
    expect(app.accessibility(`id:language:${language}`)?.checked).toBe("true");
    app.dispose();
  }
});

test("a saved language value the app does not know follows the phone's language", async () => {
  for (const [stored, languages, inbox] of [
    ["klingon", ["zh-Hans-CN"], "收件箱"],
    ["klingon", ["en-US"], "Inbox"],
    ["zh-hans", ["en-US"], "Inbox"],
    ["system ", ["zh-Hans-CN"], "收件箱"],
    ["", ["zh-Hans-CN"], "收件箱"],
  ] as const) {
    const app = await openApp(makeStandIn(), { language: stored, languages: [...languages] });
    await app.waitFor("id:inbox");
    await app.waitFor(`text:${inbox}`);
    await goTo(app, "settings");
    await app.waitFor("id:settings");
    expect(app.accessibility("id:language:system")?.checked).toBe("true");
    app.dispose();
  }
});

test("choosing 简体中文 in Settings changes the Settings page and the tab title at once, and keeps the choice", async () => {
  const app = await openApp(makeStandIn(), { languages: ["en-US"] });
  await app.waitFor("id:inbox");
  await goTo(app, "settings");
  await app.waitFor("id:settings");
  for (const line of ["Language", "Follow the system", "English", "简体中文"]) expect(app.texts()).toContain(line);
  expect(app.accessibility("id:language:system")?.checked).toBe("true");
  expect(app.accessibility("id:language:en")?.checked).toBe("false");
  expect(app.accessibility("id:language:zh-Hans")?.checked).toBe("false");
  await app.press("id:language:zh-Hans");
  // At once: the Settings page and the Settings tab's title are Chinese, and the choice is kept on the phone.
  for (const line of ["设置", "语言", "跟随系统", "English", "简体中文"]) expect(app.texts()).toContain(line);
  expect(app.texts()).not.toContain("Settings");
  expect(app.texts()).not.toContain("Language");
  expect(app.texts()).not.toContain("Follow the system");
  expect(app.accessibility("id:language:zh-Hans")?.checked).toBe("true");
  expect(app.accessibility("id:language:system")?.checked).toBe("false");
  expect(app.accessibility("id:go:settings")?.label).toBe("设置");
  expect(app.accessibility("id:go:inbox")?.label).toBe("收件箱");
  await app.waitUntil(() => app.storage()["language"] === "zh-Hans");
});

test("choosing Follow the system follows a change of the phone's language at once", async () => {
  const app = await openApp(makeStandIn(), { language: "zh-Hans", languages: ["en-US"] });
  await app.waitFor("id:inbox");
  await app.waitFor("text:收件箱");
  await goTo(app, "settings");
  await app.waitFor("id:settings");
  await app.press("id:language:system");
  await app.waitFor("text:Settings");
  await app.waitUntil(() => app.storage()["language"] === "system");
  await app.setLocaleSettings({ languages: ["zh-CN"] });
  await app.waitFor("text:设置");
  expect(app.accessibility("id:language:system")?.checked).toBe("true");
  await app.setLocaleSettings({ languages: ["en-US"] });
  await app.waitFor("text:Settings");
});

for (const [id, ground] of [
  ["light", "#f9f9fb"],
  ["dark", "#1c1c21"],
  ["paper", "#fbf8f2"],
  ["paper-dark", "#231e19"],
] as const) {
  test(`Tasks, Projects, Bots and Settings in the ${id} theme are drawn on that theme's sheet`, async () => {
    const w = makeStandIn();
    withActive(w);
    const app = await openApp(w, { theme: id });
    await app.waitFor("id:inbox");
    for (const [tab, page] of [
      ["tasks", "id:page:tasks"],
      ["projects", "id:projects"],
      ["bots", "id:bots"],
      ["settings", "id:settings"],
    ] as const) {
      await goTo(app, tab);
      await app.waitFor(page);
      expect(JSON.stringify(app.viewStyle(page)).toLowerCase()).toContain(ground);
    }
    await goTo(app, "tasks");
    await app.waitFor("text:Desktop on nsh: the native module");
    expect(app.accessibility("id:filter:active")?.selected).toBe(true);
  });
}

test("Tasks, Projects and Settings in Chinese follow the phone's language", async () => {
  const w = makeStandIn();
  withActive(w);
  const app = await openApp(w, { languages: ["zh-Hans-CN"] });
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("text:Desktop on nsh: the native module");
  for (const line of ["任务", "进行中", "完成", "已关闭"]) expect(app.texts()).toContain(line);
  expect(startsWith(app, "待处理")).toBe(true);
  await goTo(app, "projects");
  await app.waitFor("id:projects");
  expect(app.texts()).toContain("项目");
  await goTo(app, "settings");
  await app.waitFor("id:settings");
  for (const line of ["设置", "这台电脑", "地址", "已连接", "主题", "浅色", "深色", "纸张", "纸张深色", "取消配对"]) expect(app.texts()).toContain(line);
});

test("a review that starts asking the person while Tasks is shown becomes a row, and leaves again when its question ends", async () => {
  const w = makeStandIn();
  withActive(w);
  const review = w.tasks.find((entry) => entry["id"] === "t4");
  // Only a question changes: the list of tasks is not read again for it, the inbox is.
  w.streams.push({
    body: "",
    parts: [
      { body: event(1, { type: "question", chat: "chat-t4" }), delay: 5_000 },
      { body: event(2, { type: "question", chat: "chat-t4" }), delay: 5_000 },
    ],
  });
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("text:Desktop on nsh: the native module");
  expect(app.shows("text:Review of Desktop on nsh")).toBe(false);
  if (app.clock === null) throw new Error("the test needs a clock");
  w.inbox = () => ({ body: { items: [{ kind: "question", chat: "chat-t4", question: { id: "q1", text: "Which one?", askedAt: NOW }, task: review }] } });
  await app.clock.runFor(5_000);
  await app.waitFor("text:Review of Desktop on nsh");
  w.inbox = () => ({ body: { items: [] } });
  await app.clock.runFor(5_000);
  await app.waitUntil(() => !app.shows("text:Review of Desktop on nsh"));
});

test("Settings while the network is down shows a hollow dot and Reconnecting…, and Connected with a filled dot once it is back", async () => {
  const w = makeStandIn();
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "settings");
  await app.waitFor("id:settings");
  expect(app.shows("id:dot:connected")).toBe(true);
  expect(app.shows("id:dot:away")).toBe(false);
  expect(app.texts()).toContain("Connected");
  await app.setNetworkState({ kind: "none" });
  await app.waitFor("id:dot:away");
  expect(app.shows("id:dot:connected")).toBe(false);
  expect(app.texts()).toContain("Reconnecting…");
  expect(app.texts()).not.toContain("Connected");
  expect(app.texts()).toContain("stand-in.local:8766");
  await app.setNetworkState({ kind: "wifi" });
  await app.waitFor("id:dot:connected");
  expect(app.texts()).toContain("Connected");
});

test("the versions stand centred under Unpair, a press copies both, and the server's line follows the connection", async () => {
  const w = makeStandIn();
  w.version = "0.7.2792";
  w.streams.push({ body: "", parts: [{ body: ": ping\n\n", delay: 10_000 }], end: true });
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "settings");
  await app.waitFor("id:version-line:1");
  const mine = `operad ${appConfig.version}`;
  expect(app.texts()).toContain(mine);
  expect(app.texts()).toContain("This computer 0.7.2792");
  const unpair = app.layout("id:well:unpair");
  const button = app.layout("id:versions");
  const page = app.layout("id:settings");
  if (unpair === null || button === null || page === null) throw new Error("the page has no place");
  expect(button.y).toBeGreaterThan(unpair.y + unpair.height);
  expect(button.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(button.x + button.width / 2 - (page.x + page.width / 2))).toBeLessThanOrEqual(0.5);
  await app.press("id:versions");
  expect(app.clipboard()).toBe(`${mine}, This computer 0.7.2792`);

  // The stream ends and opens again: the server, restarted meanwhile, is asked again.
  w.version = "0.7.2800";
  await app.clock?.runFor(60_000);
  await app.waitFor("text:This computer 0.7.2800");

  await app.setNetworkState({ kind: "none" });
  await app.waitFor("id:dot:away");
  expect(app.shows("id:version-line:1")).toBe(false);
  await app.press("id:versions");
  expect(app.clipboard()).toBe(mine);
});

test("after a change of server the line under Unpair has the new server's version", async () => {
  const w = makeStandIn();
  w.version = "0.7.2792";
  const other = makeStandIn();
  other.version = "0.7.3000";
  const app = await openApp(w, { keychain: new Map([[SERVER, TOKEN]]), other });
  await app.waitFor("id:inbox");
  await goTo(app, "settings");
  await app.waitFor("text:This computer 0.7.2792");
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  await app.type("id:address", OTHER_SERVER);
  await app.type("id:token", TOKEN);
  await app.press("id:pair-button");
  await app.waitFor("id:inbox");
  await goTo(app, "settings");
  await app.waitFor("text:This computer 0.7.3000");
  await app.press("id:versions");
  expect(app.clipboard()).toBe(`operad ${appConfig.version}, This computer 0.7.3000`);
});

test("Settings of a phone whose server did not answer at the start shows the hollow dot and the address, and Unpair leaves", async () => {
  const w = makeStandIn();
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  const app = await openPhone("./tab-check.tsx", w, {
    keychain,
    clock: { time: NOW },
    network: Object.fromEntries(Object.entries(routes(w)).map(([key]) => [key, () => ({ error: "offline" })])),
  });
  await app.waitFor("id:reconnecting");
  await goTo(app, "settings");
  await app.waitFor("id:dot:away");
  expect(app.texts()).toContain("Reconnecting…");
  expect(app.texts()).toContain("stand-in.local:8766");
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  expect(keychain.has(SERVER)).toBe(false);
});

test("a pending chain that stopped at a failed link has the failed icon", async () => {
  const w = makeStandIn();
  const link = (state: LinkProgressState) => ({ kind: "work", doer: "agent", state, runs: 1, failures: state === "failed" ? 1 : 0, sentBack: 0 });
  w.tasks = [
    row("c1", "pending", "A chain stopped at a failed link", { progress: [link("passed"), link("failed"), link("later")], reason: "a link failed" }),
    row("c2", "pending", "A chain waiting for the person", { progress: [link("passed"), link("waiting")], reason: "waiting for acceptance" }),
  ];
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("id:row:c1");
  expect(app.count("id:icon:state-failed")).toBe(1);
  expect(app.count("id:icon:state-pending")).toBe(1);
});

test("the empty Tasks list keeps Nothing here: only the Inbox says Nothing waits for you", async () => {
  const w = makeStandIn();
  const app = await openApp(w);
  await app.waitFor("id:inbox");
  expect(app.texts()).toContain("Nothing waits for you");
  await goTo(app, "tasks");
  await app.waitFor("id:tasks-empty");
  expect(app.texts()).toContain("Nothing here");
});

// The control kind on the phone (owner, 2026-12-20): the chosen filter is on the lift ground with the lift ring, one hairline and nothing else in the dark themes.
for (const [theme, ground, ring, layers] of [
  ["dark", "#212126ff", "#ffffff24", 1],
  ["paper-dark", "#28231dff", "#fff0dc24", 1],
  ["light", "#ffffffff", "#14141e21", 2],
] as const) {
  test(`the chosen filter of Tasks is a control: the lift ground and the lift ring in the ${theme} theme`, async () => {
    const w = makeStandIn();
    withActive(w);
    const app = await openApp(w, { theme });
    await app.waitFor("id:inbox");
    await goTo(app, "tasks");
    await app.waitFor("id:filter:active");
    const chosen = app.viewStyle("id:filter:active");
    expect(chosen?.backgroundColor).toBe(ground);
    expect(chosen?.boxShadow?.length).toBe(layers);
    expect(chosen?.boxShadow?.[0]?.color).toBe(ring);
  });
}

test("Settings of a phone whose server gives no answer at all opens at once with the hollow dot, and Unpair leaves", async () => {
  const w = makeStandIn();
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  const app = await openPhone("./tab-check.tsx", w, {
    keychain,
    clock: { time: NOW },
    network: Object.fromEntries(Object.entries(routes(w)).map(([key]) => [key, () => ({ body: {}, delay: 3_600_000 })])),
  });
  await app.waitFor("id:inbox");
  expect(app.shows("id:pair")).toBe(false);
  await goTo(app, "settings");
  expect(app.shows("id:dot:connected")).toBe(false);
  await app.waitFor("id:dot:away");
  expect(app.texts()).toContain("stand-in.local:8766");
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  expect(keychain.has(SERVER)).toBe(false);
});

test("Settings of a phone whose server gives no answer: the tailnet node's switch works while the app waits, and Unpair still leaves", async () => {
  const w = makeStandIn();
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  let backend = "Stopped";
  let starts = 0;
  const app = await openPhone("./tab-check.tsx", w, {
    keychain,
    clock: { time: NOW },
    network: Object.fromEntries(Object.entries(routes(w)).map(([key]) => [key, () => ({ body: {}, delay: 3_600_000 })])),
    modules: {
      "nsh-tailnet": {
        "Tailnet.isLinked": () => true,
        "Tailnet.start": () => {
          starts += 1;
          backend = "NeedsLogin";
          return { proxyUrl: "http://127.0.0.1:49999", secret: "s" };
        },
        "Tailnet.status": () => ({ backendState: backend, authUrl: "https://login.tailscale.com/a/x", tailnet: null, error: null }),
        "Tailnet.stop": () => void (backend = "Stopped"),
        "Tailnet.logOut": () => void (backend = "Stopped"),
        "Tailnet.dropSession": () => undefined,
      },
    },
  });
  await app.waitFor("id:inbox");
  await goTo(app, "settings");
  await app.waitFor("id:dot:away");
  expect(app.texts()).toContain("Stopped");
  // The request of the first check still hangs: the switch of the node answers all the same.
  await app.press("id:tailnet-switch");
  await app.waitFor("text:Needs login");
  expect(starts).toBe(1);
  expect(app.accessibility("id:tailnet-switch")?.checked).toBe("true");
  expect(app.texts()).not.toContain("Stopped");
  await app.press("id:unpair");
  await app.waitFor("id:pair");
  expect(keychain.has(SERVER)).toBe(false);
});

test("Tasks, Projects and Bots of a phone whose server gives no answer say Reconnecting… once the first attempt takes long, and are not blank", async () => {
  const w = makeStandIn();
  const app = await openPhone("./tab-check.tsx", w, {
    clock: { time: NOW },
    network: Object.fromEntries(Object.entries(routes(w)).map(([key]) => [key, () => ({ body: {}, delay: 3_600_000 })])),
  });
  await app.waitFor("id:inbox");
  await app.clock?.runFor(1_000);
  const lines = (): number => app.texts().filter((text) => text === "Reconnecting…").length;
  for (const tab of ["tasks", "projects", "bots"] as const) {
    await goTo(app, tab);
    expect(lines()).toBe(1);
  }
});

// 261220-pefe: the filter's track and the steps line, as on the desktop (boards dff17e21).
test("the Tasks filter's track is 2 around its pills, radius 24, and an inbox row's step bars are 4 apart", async () => {
  const w = makeStandIn();
  withActive(w);
  w.inbox = () => ({ body: { items: [{ kind: "task", task: row("t1", "working", "Desktop on nsh: the native module", { step: "check" }) }] } });
  const app = await openApp(w);
  await app.waitFor("id:steps:t1");
  const bar = app.layout("id:steps:t1 >> id:bar:done >> nth=0");
  const next = app.layout("id:steps:t1 >> id:bar:done >> nth=1");
  expect((next?.x ?? 0) - ((bar?.x ?? 0) + (bar?.width ?? 0))).toBe(4);
  await goTo(app, "tasks");
  await app.waitFor("id:filter:active");
  const track = app.layout("id:tasks-filter");
  const pill = app.layout("id:filter:active");
  expect([(pill?.x ?? 0) - (track?.x ?? 0), (pill?.y ?? 0) - (track?.y ?? 0), track?.height]).toEqual([2, 2, 48]);
  expect(app.viewStyle("id:tasks-filter")?.cornerRadii).toEqual([24, 24, 24, 24]);
});

test("an inbox row has a bar for each step the server says its task has", async () => {
  const w = makeStandIn();
  withActive(w);
  w.inbox = () => ({
    body: {
      items: [
        { kind: "task", task: row("t1", "working", "A bot's note", { step: "work", steps: ["work"], owner: { type: "bot", id: "b1" } }) },
        { kind: "task", task: row("t2", "working", "No checks", { step: "work", steps: ["work", "merge"] }) },
      ],
    },
  });
  const app = await openApp(w);
  await app.waitFor("id:steps:t2");
  const bars = (id: string) => ["done", "now", "todo"].map((bar) => app.count(`id:steps:${id} >> id:bar:${bar}`));
  expect(bars("t1")).toEqual([0, 1, 0]);
  expect(bars("t2")).toEqual([0, 1, 1]);
});

// 261221-qhd6: the server's waiting reasons in the language of the phone.
test("a task's waiting reason comes from its server code, and an unknown code shows the server's English", async () => {
  const w = makeStandIn();
  w.tasks = [
    row("t1", "pending", "Failed", {
      reason: "check failed 3 times: boom",
      reasonLine: { code: "check-failed", text: "check failed 3 times: boom", times: 3, detail: "boom" },
    }),
    row("t2", "queued", "Future", { reason: "a future reason", reasonLine: { code: "future-reason", text: "a future reason" } }),
    row("t3", "pending", "Conflict", {
      reason: "The task conflicts with the latest main. Merge the latest main into the task branch, resolve the conflict, and continue.",
      reasonLine: {
        code: "task-conflicts",
        text: "The task conflicts with the latest main. Merge the latest main into the task branch, resolve the conflict, and continue.",
        branch: "main",
      },
    }),
  ];
  const app = await openApp(w, { languages: ["zh-CN"] });
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("id:row:t1");
  expect(app.texts().some((text) => text.includes("失败 3 次：boom"))).toBe(true);
  expect(app.texts().some((text) => text.includes("a future reason"))).toBe(true);
  expect(app.texts().some((text) => text.includes("任务与最新的 main 冲突。"))).toBe(true);
  expect(app.texts().some((text) => text.includes("check failed 3 times: boom"))).toBe(false);
});

// 261221-y2et: the gaps around the filters' track, under the Tasks title and under a project's.
test("the Tasks filter stands 10 under the title as under a project's, with 12 to the first heading or the empty line", async () => {
  const w = makeStandIn();
  withActive(w);
  withChats(w);
  w.tasks = [...w.tasks, row("t9", "pending", "A task of the project", { owner: { type: "project", id: "p1" } })];
  w.scheduled = [];
  w.projects = [{ id: "p1", name: "operad", chat: "chat-p1" }];
  const app = await openApp(w);
  const top = (selector: string): number => app.layout(selector)?.y ?? Number.NaN;
  const bottom = (selector: string): number => top(selector) + (app.layout(selector)?.height ?? Number.NaN);
  await app.waitFor("id:inbox");
  await goTo(app, "tasks");
  await app.waitFor("id:row:t1");
  expect(top("id:tasks-filter") - bottom("id:page-title")).toBe(10);
  expect(top("id:group:pending") - bottom("id:tasks-filter")).toBe(12);
  // The first heading has no room of its own above it (its line, then 4 to the row); a later one keeps its 14.
  expect([app.layout("id:group:pending")?.height, app.layout("id:group:working")?.height]).toEqual([26, 40]);

  await goTo(app, "projects");
  await app.press("id:owner:project:p1");
  await app.waitFor("id:row:t9");
  expect(top("id:tasks-filter") - bottom("id:page:project >> id:page-title")).toBe(10);
  expect(top("id:page:project >> id:group:pending") - bottom("id:page:project >> id:tasks-filter")).toBe(12);
  await app.press("id:page:project >> id:filter:scheduled");
  await app.waitFor("id:tasks-empty");
});

test("a task that changed files only the person accepts is short in the Inbox and Tasks, and names the files when opened", async () => {
  const reason = "changes files only the person accepts: docs/adr/0002-core-boundary.md";
  const w = makeStandIn();
  const waiting = row("t1", "pending", "Keep the core fixed", { reason });
  w.inbox = () => ({ body: { items: [{ kind: "task", task: waiting }] } });
  w.tasks = [waiting];
  withChats(w);
  const app = await openApp(w);
  await app.waitFor("id:row:task:t1");
  expect(app.texts()).toContain("waiting for you to accept the task");
  expect(app.texts().some((line) => line.includes("docs/adr"))).toBe(false);
  await goTo(app, "tasks");
  await app.waitFor("text:Keep the core fixed");
  expect(app.texts()).toContain("opus, waiting for you to accept the task");
  expect(app.texts().some((line) => line.includes("docs/adr"))).toBe(false);
  await app.press("text:Keep the core fixed");
  await app.waitFor("id:state-line:t1");
  expect(app.texts()).toContain(`Pending, ${reason}`);
});
