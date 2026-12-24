// `nsh test`: the list of commands (boards Commands, CommandsFilter, CommandsWiki, CommandsNone), in the app. The
// server is stubbed route by route; the app's clock is manual: a wait moves it, no test waits in real time.
import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";
import light from "../themes/light.tokens.json";
import { MENU_HOVER, MENU_ON } from "../src/logic/menurow";
import { bot, chat, task } from "../test/fixtures";

const HOME = "/Users/p";
const SETTINGS = `${HOME}/Library/Application Support/operad-desktop/desktop.json`;
const SERVE = `${HOME}/.operad/serve.json`;
const LOCAL = "http://127.0.0.1:8766";
const REMOTE = "http://10.0.0.5:8766";

interface World {
  readonly files: Map<string, string>;
  /** Every request, as `GET /v1/bots`, with its query. */
  readonly calls: string[];
  /** The notes by name the server says it has. */
  notes: { path: string; name: string; marks: number[] }[];
  /** How long the answer to whether there is a wiki takes. */
  findDelay: number;
  /** The server has no wiki, and refuses the question. */
  noWiki: boolean;
  /** What a search of the notes' text answers, by the words searched. */
  search: (q: string) => StubResponse;
  bots: unknown[];
  projects: unknown[];
  tasks: unknown[];
  topics: Record<string, unknown[]>;
  /** What the app typed into the terminal. */
  readonly typed: string[];
  terminals: unknown[];
}

const PAIRING = { path: "a/agent-memory.md", name: "agent-memory", title: "Agent memory", snippet: "A checkpoint is written before the context is compressed." };

function world(): World {
  return {
    files: new Map([
      [SERVE, JSON.stringify({ url: LOCAL })],
      [SETTINGS, JSON.stringify({ askedService: true })],
    ]),
    calls: [],
    findDelay: 0,
    noWiki: false,
    notes: [{ path: "a/agent-memory.md", name: "agent-memory", marks: [] }],
    search: () => ({ body: { notes: [PAIRING] } }),
    bots: [bot({ name: "Research", chat: "bot-b1" })],
    projects: [{ id: "p1", name: "meridian", chat: "project-p1" }],
    tasks: [
      task("261201-aaaa", { title: "pairing one", state: "pending", updatedAt: 4 }),
      task("261202-bbbb", { title: "pairing two", state: "working", updatedAt: 3 }),
      task("261203-cccc", { title: "pairing three", state: "queued", updatedAt: 2 }),
      task("261204-dddd", { title: "pairing four", state: "done", updatedAt: 1 }),
    ],
    topics: { b1: [{ chat: "bot-b1.topic-1", bot: "b1", title: "Reading list", lastAt: 1, fromTelegram: false, closed: true }] },
    typed: [],
    terminals: [{ id: "x1", folder: HOME, command: "bash", cols: 80, rows: 24, state: "running", startedAt: 1 }],
  };
}

function routes(w: World, origin: string): Record<string, (request: StubRequest) => StubResponse> {
  const noted = (handler: (request: StubRequest) => StubResponse) => (request: StubRequest) => {
    w.calls.push(`${request.method} ${request.url.slice(origin.length)}`);
    return handler(request);
  };
  const list: Record<string, (request: StubRequest) => StubResponse> = {
    [`GET ${origin}/v1/projects`]: () => ({ body: { projects: w.projects } }),
    [`GET ${origin}/v1/bots`]: () => ({ body: { bots: w.bots } }),
    [`GET ${origin}/v1/inbox`]: () => ({ body: { items: [] } }),
    [`GET ${origin}/v1/tasks*`]: () => ({ body: { tasks: w.tasks } }),
    [`GET ${origin}/v1/scheduled`]: () => ({ body: { scheduled: [] } }),
    [`GET ${origin}/v1/events`]: () => ({ body: "", open: true }),
    [`GET ${origin}/v1/bots/*/topics`]: (request) => ({ body: { topics: w.topics[request.url.split("/").at(-2) ?? ""] ?? [] } }),
    [`GET ${origin}/v1/wiki/find*`]: () =>
      w.noWiki ? { status: 409, body: { error: "this server has no wiki" } } : { delay: w.findDelay, body: { notes: w.notes } },
    [`GET ${origin}/v1/wiki/search*`]: (request) => w.search(new URL(request.url).searchParams.get("q") ?? ""),
    [`GET ${origin}/v1/wiki`]: () => ({ body: { notes: w.notes.map(({ path, name }) => ({ path, name })) } }),
    [`GET ${origin}/v1/wiki/note*`]: () => ({ body: { path: PAIRING.path, name: PAIRING.name, title: "Agent memory", tags: [], text: "The note.", links: [], linkedFrom: [] } }),
    [`GET ${origin}/v1/terminals`]: () => ({ body: { terminals: w.terminals } }),
    [`GET ${origin}/v1/terminals/*/events`]: () => ({ body: `data: ${JSON.stringify({ type: "output", data: "ready$ " })}\n\n`, open: true }),
    [`POST ${origin}/v1/terminals/*`]: (request) => {
      if (request.url.endsWith("/input")) w.typed.push((JSON.parse(request.body ?? "{}") as { data: string }).data);
      return { body: {} };
    },
    [`GET ${origin}/v1/chats/*/events`]: () => ({ body: "", open: true }),
    [`GET ${origin}/v1/chats/*`]: (request) => ({ body: chat({ id: decodeURIComponent(request.url.split("/").at(-1) ?? "") }) }),
    [`GET ${origin}/v1/bots/*/page`]: () => ({ body: { main: { chat: "bot-b1", working: false, waiting: false }, tasks: [], topics: [], scheduled: [], closedTopics: 0 } }),
    [`GET ${origin}/v1/bots/options`]: () => ({ body: { agents: [], folder: HOME, skills: [] } }),
    [`GET ${origin}/v1/bots/*`]: () => ({ body: w.bots[0] }),
  };
  return Object.fromEntries(Object.entries(list).map(([route, handler]) => [route, noted(handler)]));
}

async function launch(w: World, options: { readonly announced?: string[] } = {}) {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
    clock: {},
    network: { ...routes(w, LOCAL), ...routes(w, REMOTE) },
    modules: {
      os: { homedir: () => HOME },
      "fs/promises": {
        readFile: (path: string) => {
          const text = w.files.get(path);
          if (text === undefined) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
          return text;
        },
        writeFile: (path: string, text: string) => void w.files.set(path, text),
        mkdir: () => undefined,
        stat: () => {
          throw Object.assign(new Error("no such file"), { code: "ENOENT" });
        },
        lstat: () => {
          throw Object.assign(new Error("no such file"), { code: "ENOENT" });
        },
        unlink: () => undefined,
        readdir: () => {
          throw Object.assign(new Error("no such folder"), { code: "ENOENT" });
        },
      },
      process: { env: {}, run: () => ({ code: 0, stdout: "t-local\n", stderr: "" }) },
      "nsh-keychain": { "Keychain.get": () => "t-local", "Keychain.set": () => undefined, "Keychain.delete": () => undefined },
      nsh: { announce: (message: string) => void options.announced?.push(message) },
      "nsh/desktop": { "Tray.set": () => undefined, "Menu.popup": () => Promise.resolve() },
    },
  });
  await app.waitFor("id:nav:inbox");
  await app.waitFor("text:meridian");
  return app;
}

type Opened = Awaited<ReturnType<typeof launch>>;

async function opened(app: Opened): Promise<void> {
  await app.keyboard.press("cmd+shift+p");
  await app.waitFor("id:commands-dialog");
}

async function closed(app: Opened): Promise<void> {
  await app.waitUntil(() => !app.shows("id:commands-dialog"));
}

const calls = (w: World, start: string): number => w.calls.filter((call) => call.startsWith(start)).length;
/** How often the whole list of tasks was read, which only the list of commands does: the pages read it by state. */
const allTasks = (w: World): number => w.calls.filter((call) => call === "GET /v1/tasks").length;
const selected = (app: Opened, key: string): boolean | undefined => app.accessibility(`id:command:${key}`)?.selected;

test("Shift+Command+P opens the list, named operad, with the commands parted and the keys; Control+Shift+P or esc closes it", async () => {
  const w = world();
  const app = await launch(w);
  await opened(app);
  expect(app.accessibility("id:commands-dialog")?.label).toBe("operad");
  await app.waitFor("id:command:search-wiki");
  const names = ["search-wiki", "find-note", "page:inbox", "page:tasks", "page:terminal", "page:wiki", "page:settings", "new-bot"].map((key) => app.accessibility(`id:command:${key}`)?.label);
  expect(names).toEqual(["Search the wiki", "Find a note, ⌘P", "Inbox", "Tasks", "Terminal", "Wiki", "Settings", "New bot"]);
  expect(app.texts()).toContain("⇧⌘P");
  expect(app.texts()).toContain("↵ Open");
  expect(app.layout("id:command:page:inbox")?.height).toBe(36);
  expect(selected(app, "search-wiki")).toBe(true);
  // Opening asks only whether there is a wiki; no task and no topic is read.
  expect(calls(w, "GET /v1/wiki/find")).toBe(1);
  expect(allTasks(w)).toBe(0);
  await app.keyboard.press("ctrl+shift+p");
  await closed(app);
  await app.keyboard.press("ctrl+shift+p");
  await app.waitFor("id:commands-dialog");
  await app.keyboard.press("escape");
  await closed(app);
});

// The light theme's ink at a shared class's percent, as a view's background reads it.
const inkAt = (classes: string): string => `${light.color.ink.$value}${Math.round((Number(classes.split("/")[1]) / 100) * 255).toString(16).padStart(2, "0")}`.toLowerCase();

test("the chosen row has the shared highlight of a menu, and a row under the mouse the lighter one; their text steps up", async () => {
  const w = world();
  const app = await launch(w);
  await opened(app);
  await app.waitFor("id:command:search-wiki");
  const ground = (key: string) => app.viewStyle(`id:command:${key}`)?.backgroundColor?.toLowerCase();
  const color = () => app.spanStyle("id:command:find-note >> text:⌘P")?.color;
  expect(ground("search-wiki")).toBe(inkAt(MENU_ON));
  expect(ground("find-note")).toBeUndefined();
  const weak = color();
  await app.hover("id:command:find-note");
  expect(ground("find-note")).toBe(inkAt(MENU_HOVER));
  expect(color()).toBe(weak);
  await app.keyboard.press("down");
  await app.waitUntil(() => selected(app, "find-note") === true);
  expect(ground("find-note")).toBe(inkAt(MENU_ON));
  expect(ground("search-wiki")).toBeUndefined();
  expect(color()).not.toBe(weak);
});

test("the marked letters are blue, and ink on the chosen row and on a row under the mouse", async () => {
  const w = world();
  const app = await launch(w);
  await opened(app);
  await app.type("id:commands-input", "In");
  await app.waitFor("id:command:page:inbox");
  const mark = (key: string, text: string) => app.spanStyle(`id:command:${key} >> text:${text}`);
  const ink = `${light.color.ink.$value}ff`.toLowerCase();
  const chosen = () => mark("page:inbox", "In");
  const other = () => mark("page:settings", "in");
  expect(selected(app, "page:inbox")).toBe(true);
  expect([chosen()?.color?.toLowerCase(), chosen()?.underline]).toEqual([ink, true]);
  const blue = other()?.color;
  expect([blue?.toLowerCase() === ink, other()?.underline]).toEqual([false, false]);
  await app.hover("id:command:page:settings");
  expect([other()?.color?.toLowerCase(), other()?.underline]).toEqual([ink, true]);
});

test("an empty wiki is a wiki: both commands of the notes are listed", async () => {
  const w = world();
  w.notes = [];
  const app = await launch(w);
  await opened(app);
  await app.waitFor("id:command:search-wiki");
  expect(app.shows("id:command:find-note")).toBe(true);
});

test("without a wiki neither command of the notes is listed, also after there was one", async () => {
  const w = world();
  const app = await launch(w);
  await opened(app);
  await app.waitFor("id:command:search-wiki");
  await app.keyboard.press("escape");
  await closed(app);
  w.noWiki = true;
  await opened(app);
  await app.waitUntil(() => calls(w, "GET /v1/wiki/find") === 2);
  await app.wait(500);
  expect(app.shows("id:command:search-wiki")).toBe(false);
  expect(app.shows("id:command:find-note")).toBe(false);
  expect(selected(app, "page:inbox")).toBe(true);
});

test("the first row is told when the list opens, and +N is told by its accessible name", async () => {
  const w = world();
  w.noWiki = true;
  const announced: string[] = [];
  const app = await launch(w, { announced });
  await opened(app);
  await app.waitFor("id:command:page:inbox");
  await app.waitUntil(() => announced.length > 0);
  expect(announced.at(-1)).toBe("Inbox");
  await app.type("id:commands-input", "pairing");
  await app.waitFor("id:command:more:tasks");
  for (let at = 0; at < 3; at += 1) await app.keyboard.press("down");
  expect(announced.at(-1)).toBe(app.accessibility("id:command:more:tasks")?.label);
  expect(announced.at(-1)).toBe("Tasks +1");
});

test("typing filters and finds chats and tasks; tasks and topics are read once, at the first letter; +N shows the rest", async () => {
  const w = world();
  const app = await launch(w);
  await opened(app);
  await app.type("id:commands-input", "r");
  await app.waitFor("id:command:topic:bot-b1.topic-1");
  expect(app.accessibility("id:command:topic:bot-b1.topic-1")?.label).toBe("Reading list, Research");
  expect(app.accessibility("id:command:bot:b1")?.label).toBe("Research, Main");
  expect(app.accessibility("id:command:project:p1")?.label).toBe("meridian");
  await app.type("id:commands-input", "ing");
  await app.waitUntil(() => !app.shows("id:command:project:p1"));
  expect(allTasks(w)).toBe(1);
  expect(calls(w, "GET /v1/scheduled")).toBe(1);
  expect(calls(w, "GET /v1/bots/b1/topics")).toBe(1);
  await app.keyboard.press("escape");
  await closed(app);
  await opened(app);
  await app.type("id:commands-input", "pairing");
  await app.waitFor("id:command:task:261201-aaaa");
  expect(app.accessibility("id:command:task:261201-aaaa")?.label).toBe("pairing one, meridian, 261201-aaaa");
  expect(app.shows("id:command:task:261204-dddd")).toBe(false);
  expect(app.accessibility("id:command:more:tasks")?.label).toBe("Tasks +1");
  await app.press("id:command:more:tasks");
  await app.waitFor("id:command:task:261204-dddd");
  expect(selected(app, "task:261204-dddd")).toBe(true);
  expect(app.shows("id:command:more:tasks")).toBe(false);
});

test("an ended task opens as from Tasks, and a project, a topic and a page as from the sidebar", async () => {
  const w = world();
  const app = await launch(w);
  await opened(app);
  await app.type("id:commands-input", "261204");
  await app.waitFor("id:command:task:261204-dddd");
  await app.press("id:command:task:261204-dddd");
  await closed(app);
  await app.waitUntil(() => w.calls.some((call) => call.startsWith("GET /v1/chats/chat-261204-dddd")));
  await app.waitFor("id:back");
  // Esc closes the list only: the chat under it does not go back.
  await opened(app);
  await app.keyboard.press("escape");
  await closed(app);
  expect(app.shows("id:back")).toBe(true);
  // Its Back leads to Tasks.
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:back"));
  await app.waitUntil(() => app.accessibility("id:nav:tasks")?.selected === true);
  await opened(app);
  await app.type("id:commands-input", "meri");
  await app.keyboard.press("return");
  await closed(app);
  await app.waitUntil(() => app.accessibility("id:nav:project:p1")?.selected === true);
  await app.waitFor("id:tasks-filter");
  expect(app.spanStyle("id:title >> text:meridian").fontSize).toBe(26);
  await opened(app);
  await app.type("id:commands-input", "reading");
  await app.waitFor("id:command:topic:bot-b1.topic-1");
  await app.press("id:command:topic:bot-b1.topic-1");
  await closed(app);
  await app.waitUntil(() => w.calls.some((call) => call.startsWith("GET /v1/chats/bot-b1.topic-1")));
  await opened(app);
  await app.type("id:commands-input", "sett");
  await app.keyboard.press("return");
  await closed(app);
  await app.waitUntil(() => app.accessibility("id:nav:settings")?.selected === true);
});

test("arrows and Return: the keyboard stays in the field and the selected row is told", async () => {
  const w = world();
  const announced: string[] = [];
  const app = await launch(w, { announced });
  await opened(app);
  await app.waitFor("id:command:search-wiki");
  // The rows of the wiki came above the first one, which is told as the selection moves to them.
  announced.length = 0;
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  expect(selected(app, "page:inbox")).toBe(true);
  expect(announced).toEqual(["Find a note, ⌘P", "Inbox"]);
  await app.keyboard.press("tab");
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("up");
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  expect(selected(app, "page:tasks")).toBe(true);
  await app.keyboard.press("return");
  await closed(app);
  await app.waitUntil(() => app.accessibility("id:nav:tasks")?.selected === true);
});

test("Search the wiki waits for a pause, asks once, drops a late answer, and Return opens the note", async () => {
  const w = world();
  // The answer for "check" comes long after the one for "checkpoint".
  w.search = (q) => (q === "check" ? { delay: 5_000, body: { notes: [{ ...PAIRING, path: "late.md", name: "late" }] } } : { body: { notes: [PAIRING] } });
  const app = await launch(w);
  await opened(app);
  await app.waitFor("id:command:search-wiki");
  await app.keyboard.press("return");
  await app.waitUntil(() => app.accessibility("id:commands-dialog")?.label === "Search the wiki");
  expect(app.shows("id:command:page:inbox")).toBe(false);
  expect(app.shows("id:commands-empty")).toBe(false);
  await app.type("id:commands-input", "check");
  await app.wait(100);
  expect(calls(w, "GET /v1/wiki/search")).toBe(0);
  await app.wait(150);
  expect(calls(w, "GET /v1/wiki/search")).toBe(1);
  await app.type("id:commands-input", "point");
  await app.waitFor("id:command:note:a/agent-memory.md");
  expect(calls(w, "GET /v1/wiki/search")).toBe(2);
  await app.wait(6_000);
  expect(app.shows("id:command:note:late.md")).toBe(false);
  expect(app.texts()).toContain("A checkpoint is written before the context is compressed.");
  expect(allTasks(w)).toBe(0);
  await app.keyboard.press("return");
  await closed(app);
  await app.waitFor("id:note-title");
  expect(app.accessibility("id:nav:wiki")?.selected).toBe(true);
});

test("Backspace in the empty field of the wiki's search goes back to the commands; elsewhere it deletes", async () => {
  const app = await launch(world());
  await opened(app);
  await app.waitFor("id:command:search-wiki");
  await app.press("id:command:search-wiki");
  await app.type("id:commands-input", "ab");
  await app.keyboard.press("backspace");
  await app.keyboard.press("backspace");
  expect(app.accessibility("id:commands-dialog")?.label).toBe("Search the wiki");
  await app.keyboard.press("backspace");
  await app.waitFor("id:command:page:inbox");
  expect(app.accessibility("id:commands-dialog")?.label).toBe("operad");
});

test("Find a note goes to the Wiki page and opens it there", async () => {
  const app = await launch(world());
  await opened(app);
  await app.waitFor("id:command:find-note");
  await app.press("id:command:find-note");
  await closed(app);
  await app.waitFor("id:find-dialog");
  await app.type("id:find-input", "a");
  // The list of commands over it takes its place.
  await opened(app);
  await app.waitUntil(() => !app.shows("id:find-dialog"));
  await app.keyboard.press("cmd+p");
  await app.wait(500);
  expect(app.shows("id:find-dialog")).toBe(false);
});

test("nothing found says Nothing here, with esc only", async () => {
  const app = await launch(world());
  await opened(app);
  await app.type("id:commands-input", "zq");
  await app.waitFor("id:commands-empty");
  expect(app.texts()).toContain("Nothing here");
  expect(app.texts()).not.toContain("↵ Open");
  expect(app.texts()).toContain("esc");
});

test("on the Terminal page the shell does not get the combination, gets every other key, and has the keyboard again", async () => {
  const w = world();
  const app = await launch(w);
  await app.press("id:nav:terminal");
  await app.waitUntil(() => app.texts().some((line) => line.includes("ready$")));
  await app.type("id:screen:x1", "l");
  await app.waitUntil(() => w.typed.length === 1);
  await app.keyboard.press("ctrl+shift+p");
  await app.waitFor("id:commands-dialog");
  await app.type("id:commands-input", "in");
  await app.keyboard.press("escape");
  await closed(app);
  await app.keyboard.press("cmd+shift+p");
  await app.waitFor("id:commands-dialog");
  await app.keyboard.press("cmd+shift+p");
  await closed(app);
  await app.keyboard.press("ctrl+c");
  await app.keyboard.press("ctrl+p");
  await app.waitUntil(() => w.typed.length === 3);
  expect(w.typed).toEqual(["l", "\u0003", "\u0010"]);
});

test("not connected, only Settings is listed and nothing is asked", async () => {
  const w = world();
  const app = await launch(w);
  await app.setNetworkState({ kind: "none" });
  await opened(app);
  expect(app.shows("id:command:page:settings")).toBe(true);
  expect(app.shows("id:command:page:inbox")).toBe(false);
  expect(app.shows("id:command:new-bot")).toBe(false);
  await app.type("id:commands-input", "meri");
  await app.waitFor("id:commands-empty");
  expect(calls(w, "GET /v1/wiki/find")).toBe(0);
  expect(allTasks(w)).toBe(0);
});

test("after a change of server nothing of the one before is listed", async () => {
  const w = world();
  const app = await launch(w);
  await opened(app);
  await app.waitFor("id:command:search-wiki");
  await app.type("id:commands-input", "r");
  await app.waitFor("id:command:topic:bot-b1.topic-1");
  await app.keyboard.press("escape");
  await closed(app);
  await app.press("id:nav:server");
  await app.waitFor("id:server-page");
  w.notes = [];
  w.findDelay = 10_000;
  w.bots = [];
  w.projects = [{ id: "p2", name: "atlas", chat: "project-p2" }];
  w.tasks = [];
  w.topics = {};
  await app.type("id:address", REMOTE);
  await app.type("id:token", "t-remote");
  await app.press("id:pair-button");
  await app.waitFor("text:atlas");
  await opened(app);
  await app.waitUntil(() => calls(w, "GET /v1/wiki/find") === 2);
  // Before the new server has answered, the other one's wiki is not listed.
  expect(app.shows("id:command:search-wiki")).toBe(false);
  await app.wait(500);
  await app.type("id:commands-input", "r");
  await app.wait(500);
  expect(app.shows("id:command:topic:bot-b1.topic-1")).toBe(false);
  expect(app.shows("id:command:bot:b1")).toBe(false);
  expect(app.shows("id:command:project:p1")).toBe(false);
});

test("it does not open over the question whether to remove a bot", async () => {
  const w = world();
  const app = await launch(w);
  await app.press("id:nav:bot:b1");
  await app.waitFor("id:settings:b1");
  await app.press("id:settings:b1");
  await app.waitFor("id:section:remove");
  await app.press("id:remove");
  await app.waitFor("id:remove-ask");
  await app.keyboard.press("cmd+shift+p");
  await app.wait(500);
  expect(app.shows("id:commands-dialog")).toBe(false);
  await app.press("id:remove-cancel");
  await opened(app);
});

test("it does not open over the question about this computer's server", async () => {
  const w = world();
  // No server yet: "This computer" asks whether to register one, and the question stands.
  w.files.delete(SERVE);
  const app = await open("./App.tsx", {
    platform: "macos",
    clock: {},
    modules: {
      os: { homedir: () => HOME },
      "fs/promises": {
        readFile: (path: string) => {
          const text = w.files.get(path);
          if (text === undefined) throw Object.assign(new Error("no such file"), { code: "ENOENT" });
          return text;
        },
        writeFile: (path: string, text: string) => void w.files.set(path, text),
        mkdir: () => undefined,
        stat: () => {
          throw Object.assign(new Error("no such file"), { code: "ENOENT" });
        },
        lstat: () => {
          throw Object.assign(new Error("no such file"), { code: "ENOENT" });
        },
        unlink: () => undefined,
        readdir: () => {
          throw Object.assign(new Error("no such folder"), { code: "ENOENT" });
        },
      },
      process: { run: () => ({ code: 0, stdout: "", stderr: "" }) },
      "nsh/desktop": { "Tray.set": () => undefined, "Menu.popup": () => Promise.resolve() },
    },
  });
  await app.waitFor("id:this-computer");
  await app.press("id:this-computer");
  await app.waitFor("id:keep-running");
  await app.keyboard.press("cmd+shift+p");
  await app.wait(500);
  expect(app.shows("id:commands-dialog")).toBe(false);
  await app.press("id:keep-no");
  await app.waitUntil(() => !app.shows("id:keep-running"));
  await app.keyboard.press("cmd+shift+p");
  await app.waitFor("id:commands-dialog");
});
