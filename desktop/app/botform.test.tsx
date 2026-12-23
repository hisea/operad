// `nsh test`: the New bot page and a bot's settings in the app (the plus in the sidebar, the rows, what is sent, where a
// refusal stands), in a light and a dark theme, in Chinese and at 640px. The server is stubbed route by route; the app's
// clock is manual: a wait moves it, no test waits in real time.
import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";
import { MOTION_MS } from "../src/logic/motion";

const HOME = "/Users/p";
const SETTINGS = `${HOME}/Library/Application Support/operad-desktop/desktop.json`;
const SERVE = `${HOME}/.operad/serve.json`;
const LOCAL = "http://127.0.0.1:8766";
const REMOTE = "http://10.0.0.5:8766";

const OPTIONS = {
  agents: [
    { name: "claude", access: ["plan", "edits", "full"], efforts: ["low", "medium", "high"], skills: true, models: ["opus", "sonnet"], typed: false },
    { name: "codex", access: ["full"], efforts: ["low", "high"], skills: true, models: ["gpt-5"], typed: false },
    { name: "pi", access: ["plan", "edits", "full"], efforts: [], skills: true, models: [], typed: true },
  ],
  folder: `${HOME}/.operad/bots`,
  skills: [
    { name: "better-colors", description: "Builds and checks color systems", path: `${HOME}/.agents/skills/better-colors` },
    { name: "better-layout", description: "Sets grouping and alignment", path: `${HOME}/.agents/skills/better-layout` },
    { name: "writing", description: "Writes interface copy", path: `${HOME}/.agents/skills/writing` },
  ],
};

const BOT = { id: "research", name: "Research", agent: "claude", chat: "chat-research", folder: `${HOME}/.operad/bots/research`, access: "edits", skillPaths: [] as string[] };

interface World {
  readonly files: Map<string, string>;
  readonly items: Map<string, string>;
  bots: Record<string, unknown>[];
  options: unknown;
  /** The options route answers after this many milliseconds of the app's clock. */
  optionsDelay: number;
  optionsReads: number;
  /** What each route got, in order. */
  readonly made: unknown[];
  readonly changed: { readonly id: string; readonly body: Record<string, unknown> }[];
  readonly removed: string[];
  /** The bots a review was started of. */
  readonly reviewed: string[];
  review: () => StubResponse;
  /** The bots Dreaming was started of. */
  readonly dreamt: string[];
  dream: () => StubResponse;
  /** The answers: a function, or a refusal as [status, message, field]. */
  make: (body: Record<string, unknown>) => StubResponse;
  change: (id: string, body: Record<string, unknown>) => StubResponse;
  remove: (id: string) => StubResponse;
  changeStreams: StubResponse[];
  /** What the person picks in the system's file dialog; the form never opens it. */
  readonly pickOptions: unknown[];
}

function world(): World {
  const w: World = {
    files: new Map([[SERVE, JSON.stringify({ url: LOCAL })]]),
    items: new Map([[LOCAL, "t-local"]]),
    bots: [],
    options: OPTIONS,
    optionsDelay: 0,
    optionsReads: 0,
    made: [],
    changed: [],
    removed: [],
    reviewed: [],
    review: () => ({ status: 202, body: { started: true } }),
    dreamt: [],
    dream: () => ({ status: 202, body: { started: true } }),
    make: (body) => {
      const bot = { id: String(body["name"]).toLowerCase(), name: body["name"], agent: body["agent"], chat: `chat-${String(body["name"]).toLowerCase()}`, ...body };
      w.bots = [...w.bots, bot];
      return { status: 201, body: bot };
    },
    change: (id, body) => {
      const found = w.bots.find((bot) => bot["id"] === id);
      const next = { ...found, ...Object.fromEntries(Object.entries(body).map(([key, value]) => [key, value === null ? undefined : value])) };
      w.bots = w.bots.map((bot) => (bot["id"] === id ? next : bot));
      return { body: next };
    },
    remove: (id) => {
      const found = w.bots.find((bot) => bot["id"] === id);
      w.bots = w.bots.filter((bot) => bot["id"] !== id);
      return { body: found };
    },
    changeStreams: [],
    pickOptions: [],
  };
  w.files.set(SETTINGS, JSON.stringify({ askedService: true }));
  return w;
}

/** A refusal as the server sends it. */
const refused = (message: string, field?: string, status = 409): StubResponse => ({ status, body: field === undefined ? { message } : { message, field } });

function routes(w: World, origin: string = LOCAL): Record<string, (request: StubRequest) => StubResponse> {
  const lastPart = (request: StubRequest): string => decodeURIComponent(request.url.split("/").at(-1) ?? "");
  return {
    [`GET ${origin}/v1/projects`]: () => ({ body: { projects: [] } }),
    [`GET ${origin}/v1/bots`]: () => ({ body: { bots: w.bots } }),
    [`POST ${origin}/v1/bots`]: (request) => {
      const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
      w.made.push(body);
      return w.make(body);
    },
    // A bot's page: a new bot has nothing on it yet.
    [`GET ${origin}/v1/bots/*/page`]: () => ({ body: { main: { working: false, waiting: false }, topics: [], closedTopics: 0, tasks: [], scheduled: [] } }),
    [`GET ${origin}/v1/bots/*`]: (request) => {
      if (lastPart(request) === "options") {
        w.optionsReads += 1;
        return { body: w.options, delay: w.optionsDelay };
      }
      return { body: w.bots.find((bot) => bot["id"] === lastPart(request)) ?? { message: "no such bot" } };
    },
    [`PATCH ${origin}/v1/bots/*`]: (request) => {
      const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
      w.changed.push({ id: lastPart(request), body });
      return w.change(lastPart(request), body);
    },
    [`POST ${origin}/v1/bots/*/dreaming`]: (request) => {
      w.dreamt.push(decodeURIComponent(request.url.split("/").at(-2) ?? ""));
      return w.dream();
    },
    [`POST ${origin}/v1/bots/*/review`]: (request) => {
      w.reviewed.push(decodeURIComponent(request.url.split("/").at(-2) ?? ""));
      return w.review();
    },
    [`DELETE ${origin}/v1/bots/*`]: (request) => {
      w.removed.push(lastPart(request));
      return w.remove(lastPart(request));
    },
    [`GET ${origin}/v1/inbox`]: () => ({ body: { items: [] } }),
    [`GET ${origin}/v1/tasks*`]: () => ({ body: { tasks: [] } }),
    [`GET ${origin}/v1/settings/agents/usage`]: () => ({ body: { usage: [] } }),
    [`GET ${origin}/v1/events`]: () => {
      const next = w.changeStreams.length > 1 ? w.changeStreams.shift() : w.changeStreams[0];
      return next ?? { status: 404, body: { message: "there is no such stream" } };
    },
    [`GET ${origin}/v1/chats/*/events`]: () => ({ body: "", open: true }),
    [`GET ${origin}/v1/chats/*`]: (request) => ({
      body: { id: lastPart(request), kind: "bot", owner: "research", agent: "claude", messages: [], questions: [], answered: [], lastEventId: "1" },
    }),
  };
}

interface Launch {
  readonly width?: number;
  readonly colorScheme?: "light" | "dark";
  readonly languages?: string[];
  /** Another server the app can be paired with; it takes any token. */
  readonly remote?: World;
}

async function launch(w: World, options: Launch = {}) {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: options.width ?? 1280,
    height: 900,
    colorScheme: options.colorScheme ?? "light",
    clock: {},
    ...(options.languages === undefined ? {} : { localeSettings: { languages: options.languages } }),
    network: { ...routes(w), ...(options.remote === undefined ? {} : routes(options.remote, REMOTE)) },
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
      "nsh-keychain": {
        "Keychain.get": (_service: string, account: string) => w.items.get(account) ?? null,
        "Keychain.set": (_service: string, account: string, token: string) => void w.items.set(account, token),
        "Keychain.delete": () => undefined,
      },
      "nsh/desktop": { "Tray.set": () => undefined, "Menu.popup": () => Promise.resolve() },
    },
  });
  app.onPick((request) => {
    w.pickOptions.push(request);
    return null;
  });
  return app;
}

type Opened = Awaited<ReturnType<typeof launch>>;

const frame = (app: Opened, id: string) => {
  const box = app.layout(id);
  if (box === null) throw new Error(`no view ${id}`);
  return box;
};

/** Opens the New bot page by the plus, with the window in `options`. */
async function newBotPage(w: World, options: Launch = {}): Promise<Opened> {
  const app = await launch(w, options);
  await app.waitFor("id:new-bot");
  await app.press("id:new-bot");
  await app.waitFor("id:bot-fields");
  return app;
}

const THEMES = [
  { scheme: "light", lift: "#ffffffff", pri: "#1a1a1eff", hov: "#dadae1ff", now: "#35569eff", errbg: "#fcefefff", err: "#c3242cff" },
  { scheme: "dark", lift: "#212126ff", pri: "#ededf0ff", hov: "#222228ff", now: "#8faef0ff", errbg: "#3a2023ff", err: "#f58086ff" },
] as const;

// The name of the control that has the keyboard focus, found by its ring (`now`), among `ids`.
function focusedOf(app: Opened, ids: readonly string[]): string | undefined {
  return ids.find((id) => (app.viewStyle(`id:${id}`)?.boxShadow ?? []).some((shadow) => shadow.color.startsWith("#35569e")));
}

const CONTROLS = ["field:name", "agent", "model", "effort", "access:plan", "access:edits", "access:full", "change-folder", "field:find-skill", "skill:better-colors", "skill:better-layout", "skill:writing", "add-folder", "cancel", "create"];

// --- the sidebar's plus ---------------------------------------------------------------------------------------------

test("the plus stands at the right of the Bots heading: 22px, with a bot or none, with the group closed and in the 72px sidebar; it does not toggle the group", async () => {
  const none = await launch(world());
  await none.waitFor("id:new-bot");
  const heading = frame(none, "id:group-heading:bots");
  const plus = frame(none, "id:new-bot");
  expect(plus).toMatchObject({ width: 22, height: 22 });
  expect(plus.x).toBeGreaterThanOrEqual(heading.x + heading.width);
  expect(plus.y + plus.height / 2).toBe(heading.y + heading.height / 2);
  expect(none.accessibility("id:new-bot")).toMatchObject({ label: "New bot" });
  expect(none.count("id:new-bot")).toBe(1);

  const some = world();
  some.bots = [BOT];
  const withBot = await launch(some);
  await withBot.waitFor("id:nav:bot:research");
  expect(withBot.shows("id:new-bot")).toBe(true);
  // Closed, the heading keeps its plus.
  await withBot.press("id:group-heading:bots");
  expect(withBot.accessibility("id:group-heading:bots")?.expanded).toBe(false);
  expect(withBot.shows("id:nav:bot:research")).toBe(false);
  expect(withBot.shows("id:new-bot")).toBe(true);
  // A press on the plus opens the page and leaves the group as it is.
  await withBot.press("id:new-bot");
  await withBot.waitFor("id:bot-new");
  expect(withBot.accessibility("id:group-heading:bots")?.expanded).toBe(false);

  const narrow = await launch(some, { width: 700 });
  await narrow.waitFor("id:new-bot");
  expect(narrow.shows("id:group-heading:bots")).toBe(false);
  expect(narrow.accessibility("id:new-bot")).toMatchObject({ label: "New bot" });
  await narrow.press("id:new-bot");
  await narrow.waitFor("id:bot-new");
  expect(narrow.shows("id:bot-fields")).toBe(true);
});

for (const theme of THEMES) {
  test(`${theme.scheme}: the plus stands out under the pointer and with the keyboard focus`, async () => {
    const app = await launch(world(), { colorScheme: theme.scheme });
    await app.waitFor("id:new-bot");
    expect(app.viewStyle("id:new-bot")?.backgroundColor ?? "").not.toBe(theme.hov);
    expect(app.viewStyle("id:new-bot")?.boxShadow ?? []).toHaveLength(0);
    await app.hover("id:new-bot");
    expect(app.viewStyle("id:new-bot")?.backgroundColor).toBe(theme.hov);
    await app.hover("id:nav:tasks");
    // The sidebar's toggle, Inbox, Tasks, Terminal, Wiki, the Bots heading, then the plus.
    for (let stop = 0; stop < 7; stop += 1) await app.keyboard.press("tab");
    const ring = app.viewStyle("id:new-bot")?.boxShadow ?? [];
    expect(ring.length).toBeGreaterThan(0);
    expect(ring.every((layer) => layer.color === theme.now)).toBe(true);
    expect(app.viewStyle("id:new-bot")?.backgroundColor).toBe(theme.hov);
    await app.keyboard.press("enter");
    await app.waitFor("id:bot-new");
  });
}

test("the plus opens New bot on the sheet, in the place of the page, with no dialog", async () => {
  const w = world();
  const app = await launch(w);
  await app.waitFor("id:new-bot");
  await app.press("id:new-bot");
  await app.waitFor("id:bot-new");
  expect(app.dialogs()).toHaveLength(0);
  const sheet = frame(app, "id:bot-new");
  const sidebar = frame(app, "id:sidebar");
  expect(sheet.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
  expect(app.accessibility("id:nav:inbox")?.selected).toBe(false);
  expect(app.texts()).toContain("New bot");
  expect(w.optionsReads).toBe(1);
});

// --- the page ---------------------------------------------------------------------------------------------------------

for (const theme of THEMES) {
  test(`${theme.scheme}: the rows as drawn: name, agent, model, effort, access, folder and skills in 680px cards, Cancel and Create at the foot`, async () => {
    const app = await newBotPage(world(), { colorScheme: theme.scheme });
    const column = frame(app, "id:bot-column");
    expect(column.width).toBe(680);
    const order = ["row:name", "row:agent", "row:model", "row:effort", "section:access", "section:folder", "section:skills"].map((id) => frame(app, `id:${id}`).y);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The identity card: rows 52 high; the name field 280 by 32, the pills 190 by 30.
    expect(frame(app, "id:row:name").height).toBe(52);
    expect(frame(app, "id:field:name")).toMatchObject({ width: 280, height: 32 });
    for (const id of ["agent", "model", "effort"]) expect(frame(app, `id:${id}`)).toMatchObject({ width: 190, height: 30 });
    expect(app.viewStyle("id:section:identity")?.backgroundColor).toBe(theme.lift);
    expect(app.viewStyle("id:section:identity")?.cornerRadii).toEqual([16, 16, 16, 16]);
    // Access: three levels, Edit its folder chosen.
    expect(app.accessibility("role:radiogroup")).toMatchObject({ label: "Access" });
    expect(app.accessibility("id:access:plan")).toMatchObject({ checked: "false" });
    expect(app.accessibility("id:access:edits")).toMatchObject({ checked: "true" });
    expect(app.accessibility("id:access:full")).toMatchObject({ checked: "false" });
    expect(frame(app, "id:access:edits").height).toBe(58);
    // The folder is a line of mono with Change….
    expect(app.texts()).toContain("~/.operad/bots/");
    expect(frame(app, "id:change-folder").height).toBe(26);
    // The foot: 60 high, Cancel and Create at its right, Create not active without a name, in the well.
    expect(frame(app, "id:bot-foot").height).toBe(60);
    expect(frame(app, "id:create").x).toBeGreaterThan(frame(app, "id:cancel").x);
    expect(app.enabled("id:create")).toBe(false);
    expect(app.viewStyle("id:create")?.backgroundColor).not.toBe(theme.pri);
    await app.type("id:name", "Research");
    expect(app.enabled("id:create")).toBe(true);
    expect(app.viewStyle("id:create")?.backgroundColor).toBe(theme.pri);
  });
}

test("what can be chosen is what the options route says, read when the page opens: the agents, each agent's models and efforts", async () => {
  const w = world();
  const app = await newBotPage(w);
  expect(w.optionsReads).toBe(1);
  await app.press("id:agent");
  expect(app.texts().slice(-3)).toEqual(["claude", "codex", "pi"]);
  expect(app.spanStyle("text:Agent").fontSize).toBe(14);
  // A menu item: 8 above and below its word and 10 at its sides, in a popup with 6 inside.
  const item = frame(app, "role:option >> nth=0");
  expect(item.height).toBe(34);
  // The agent's mark is at the item's 10, its name 8 after the mark.
  expect(frame(app, "role:option >> nth=0 >> id:agent-mark:claude")).toMatchObject({ x: item.x + 10, width: 14, height: 14 });
  expect(frame(app, "role:option >> nth=0 >> text:claude").x - item.x).toBe(10 + 14 + 8);
  expect(frame(app, "role:listbox").x - frame(app, "id:agent").x).toBe(6);
  await app.press("text:claude >> nth=1");
  await app.press("id:model");
  expect(app.texts().slice(-3)).toEqual(["Default", "opus", "sonnet"]);
  await app.press("text:sonnet");
  expect(app.accessibility("id:model")?.value).toBe("sonnet");
  await app.press("id:effort");
  expect(app.texts().slice(-4)).toEqual(["Default", "low", "medium", "high"]);
  await app.press("text:medium");
  expect(app.accessibility("id:effort")?.value).toBe("medium");
  expect(w.optionsReads).toBe(1);
});

test("Settings: the model choice shows the agent's display name and sends the stored value", async () => {
  const w = world();
  const [claude, ...rest] = OPTIONS.agents;
  if (claude === undefined) throw new Error("no claude");
  w.options = {
    ...OPTIONS,
    agents: [
      {
        ...claude,
        modelOptions: [
          { value: "opus", displayName: "Opus 5.6" },
          { value: "sonnet", displayName: "Sonnet 5.6" },
        ],
      },
      ...rest,
    ],
  };
  const app = await settingsPage(w, {}, { ...THE_BOT, model: "opus" });
  expect(app.accessibility("id:model")?.value).toBe("Opus 5.6");
  await app.press("id:model");
  expect(app.texts()).toContain("Opus 5.6");
  expect(app.texts()).toContain("Sonnet 5.6");
  await app.press("text:Sonnet 5.6");
  await app.waitUntil(() => w.changed.length === 1);
  expect(w.changed[0]).toEqual({ id: "research", body: { model: "sonnet" } });
});

test("a model and an effort the bot has that the agent no longer offers are still shown as chosen, after the offered ones", async () => {
  const app = await settingsPage(world(), {}, { ...THE_BOT, model: "haiku-old", effort: "max" });
  expect(app.accessibility("id:model")?.value).toBe("haiku-old");
  expect(app.accessibility("id:effort")?.value).toBe("max");
  await app.press("id:model");
  expect(app.texts().slice(-4)).toEqual(["Default", "opus", "sonnet", "haiku-old"]);
});

test("a different agent: a model, an effort or a level it does not know goes back to Default; the efforts and models follow the agent", async () => {
  const w = world();
  const app = await newBotPage(w);
  await app.press("id:model");
  await app.press("text:opus");
  await app.press("id:effort");
  await app.press("text:high");
  await app.press("id:access:plan");
  expect(app.accessibility("id:access:plan")?.checked).toBe("true");
  await app.press("id:agent");
  await app.press("text:codex");
  // The list that closes goes with its fade (the rules of motion): it stays that long, taking no press.
  await app.clock?.runFor(MOTION_MS.popupOut);
  // opus is not codex's: Default; high is: it stays; plan is not carried: the level goes to the one codex has.
  expect(app.accessibility("id:model")?.value).toBe("Default");
  expect(app.accessibility("id:effort")?.value).toBe("high");
  expect(app.accessibility("id:access:full")?.checked).toBe("true");
  await app.press("id:effort");
  expect(app.texts().slice(-3)).toEqual(["Default", "low", "high"]);
  await app.press("text:low");
  await app.press("id:model");
  expect(app.texts().slice(-2)).toEqual(["Default", "gpt-5"]);
  await app.press("text:gpt-5");
  await app.press("id:agent");
  await app.press("text:claude");
  // gpt-5 is not claude's: Default again.
  expect(app.accessibility("id:model")?.value).toBe("Default");
});

test("an agent with no efforts shows no Effort row, and one whose models the server cannot list takes a typed model in the same row", async () => {
  const w = world();
  const app = await newBotPage(w);
  expect(app.shows("id:row:effort")).toBe(true);
  await app.press("id:agent");
  await app.press("text:pi");
  expect(app.shows("id:row:effort")).toBe(false);
  expect(app.shows("id:effort")).toBe(false);
  // The model is a field now, in the row of Model, as wide as the pill was.
  expect(app.accessibility("id:model")).toMatchObject({ label: "Model" });
  expect(frame(app, "id:field:model").width).toBe(190);
  expect(frame(app, "id:field:model").y).toBeGreaterThan(frame(app, "id:row:model").y);
  expect(frame(app, "id:field:model").y).toBeLessThan(frame(app, "id:row:model").y + frame(app, "id:row:model").height);
  await app.type("id:name", "Scout");
  await app.type("id:model", "deepseek-v4.1-flash");
  await app.press("id:create");
  await app.waitUntil(() => w.made.length === 1);
  expect(w.made[0]).toEqual({ name: "Scout", agent: "pi", model: "deepseek-v4.1-flash", access: "edits", skillPaths: [] });
});

test("an agent that carries only full access: the other levels cannot be chosen, and one line says why, with the agent's own name", async () => {
  const w = world();
  const app = await newBotPage(w);
  expect(app.shows("id:only-full")).toBe(false);
  await app.press("id:agent");
  await app.press("text:codex");
  expect(app.texts()).toContain("codex works only with full access.");
  expect(app.accessibility("id:access:full")).toMatchObject({ checked: "true", disabled: false });
  expect(app.accessibility("id:access:plan")).toMatchObject({ checked: "false", disabled: true });
  expect(app.accessibility("id:access:edits")).toMatchObject({ checked: "false", disabled: true });
  expect(app.enabled("id:access:plan")).toBe(false);
  expect(app.accessibility("id:access:full")?.checked).toBe("true");
  await app.type("id:name", "Coder");
  await app.press("id:create");
  await app.waitUntil(() => w.made.length === 1);
  expect(w.made[0]).toMatchObject({ agent: "codex", access: "full" });
});

test("Create sends the draft and opens the bot's chat; the sidebar lists the bot", async () => {
  const w = world();
  const app = await newBotPage(w);
  await app.type("id:name", "  Scout ");
  await app.press("id:access:full");
  await app.press("id:create");
  await app.waitFor("id:settings:scout");
  expect(w.made).toEqual([{ name: "Scout", agent: "claude", access: "full", skillPaths: [] }]);
  expect(app.shows("id:bot-new")).toBe(false);
  await app.waitFor("id:nav:bot:scout");
  expect(app.accessibility("id:nav:bot:scout")?.selected).toBe(true);
});

test("Return in the name creates the bot too, and Create is asked of the server once while it waits", async () => {
  const w = world();
  w.make = (body) => ({ status: 201, body: { id: "x", name: body["name"], agent: "claude", chat: "chat-x" }, delay: 2_000 });
  const app = await newBotPage(w);
  await app.type("id:name", "X");
  await app.submit("id:name");
  await app.submit("id:name");
  expect(app.enabled("id:create")).toBe(false);
  await app.clock?.runFor(3_000);
  await app.waitFor("id:settings:x");
  expect(w.made).toHaveLength(1);
});

test("Cancel goes back to where the person was: the inbox, a page of Tasks, a bot's page", async () => {
  const w = world();
  w.bots = [BOT];
  const app = await launch(w);
  await app.waitFor("id:nav:bot:research");
  await app.press("id:new-bot");
  await app.waitFor("id:bot-new");
  await app.press("id:cancel");
  expect(app.shows("id:bot-new")).toBe(false);
  expect(app.accessibility("id:nav:inbox")?.selected).toBe(true);
  await app.press("id:nav:tasks");
  await app.press("id:new-bot");
  await app.press("id:cancel");
  expect(app.accessibility("id:nav:tasks")?.selected).toBe(true);
  await app.press("id:nav:bot:research");
  await app.press("id:new-bot");
  await app.press("id:cancel");
  expect(app.accessibility("id:nav:bot:research")?.selected).toBe(true);
  expect(app.shows("id:settings:research")).toBe(true);
  // The plus again, while the page is open, is the same page, and Cancel still goes back to the bot's page.
  await app.press("id:new-bot");
  await app.press("id:new-bot");
  await app.press("id:cancel");
  expect(app.accessibility("id:nav:bot:research")?.selected).toBe(true);
});

test("an agent's list that arrives while the page is open is offered in the Model row, and what was typed stays", async () => {
  const w = world();
  const claude = (models: readonly string[]) => ({ ...OPTIONS, agents: [{ name: "claude", access: ["plan", "edits", "full"], efforts: [], skills: true, models, typed: models.length === 0 }] });
  w.options = claude([]);
  w.changeStreams = [{ body: "", open: true, parts: [{ delay: 5_000, body: `id: 1\ndata: ${JSON.stringify({ type: "agents" })}\n\n` }] }];
  const app = await newBotPage(w);
  await app.type("id:name", "Draft name");
  w.options = claude(["opus", "sonnet"]);
  await app.clock?.runFor(30_000);
  await app.waitUntil(() => w.optionsReads === 2);
  await app.press("id:model");
  expect(app.texts().slice(-3)).toEqual(["Default", "opus", "sonnet"]);
  expect(app.value("id:name")).toBe("Draft name");
});

test("what was typed stays while the page is open, also when the lists change under it", async () => {
  const w = world();
  w.changeStreams = [{ body: `id: 1\ndata: ${JSON.stringify({ type: "bot", bot: "scout" })}\n\n`, open: true }];
  const app = await newBotPage(w);
  await app.type("id:name", "Draft name");
  await app.press("id:agent");
  await app.press("text:codex");
  await app.press("id:effort");
  await app.press("text:low");
  w.bots = [{ id: "scout", name: "Scout", agent: "claude", chat: "chat-scout" }];
  await app.clock?.runFor(30_000);
  await app.waitFor("id:nav:bot:scout");
  expect(app.value("id:name")).toBe("Draft name");
  expect(app.accessibility("id:agent")?.value).toBe("codex");
  expect(app.accessibility("id:effort")?.value).toBe("low");
  expect(app.shows("id:bot-new")).toBe(true);
  expect(w.optionsReads).toBe(1);
});

test("an answer that comes after the page was left is dropped: options read late, and a Create answered late", async () => {
  const w = world();
  w.optionsDelay = 5_000;
  const app = await launch(w);
  await app.waitFor("id:new-bot");
  await app.press("id:new-bot");
  await app.press("id:cancel");
  await app.clock?.runFor(6_000);
  expect(app.shows("id:bot-new")).toBe(false);
  expect(app.shows("id:bot-fields")).toBe(false);
  expect(app.accessibility("id:nav:inbox")?.selected).toBe(true);

  const slow = world();
  slow.make = (body) => ({ status: 201, body: { id: "late", name: body["name"], agent: "claude", chat: "chat-late" }, delay: 5_000 });
  const second = await newBotPage(slow);
  await second.type("id:name", "Late");
  await second.press("id:create");
  await second.press("id:cancel");
  await second.clock?.runFor(6_000);
  // The bot was made, but the app did not follow the answer to the page of its chat.
  expect(slow.made).toHaveLength(1);
  expect(second.shows("id:settings:late")).toBe(false);
  expect(second.accessibility("id:nav:inbox")?.selected).toBe(true);
});

const THE_BOT = { ...BOT };

/** Opens Settings of the bot Research from the bar of its chat. */
async function settingsPage(w: World, options: Launch = {}, bot: Record<string, unknown> = THE_BOT): Promise<Opened> {
  w.bots = [{ ...bot }];
  const app = await launch(w, options);
  await app.waitFor("id:nav:bot:research");
  await app.press("id:nav:bot:research");
  // In a narrow window the page of the bot is its list first; the sheet with Settings opens from the Chat button.
  await app.waitUntil(() => app.shows("id:settings:research") || app.shows("id:open-owner:research"));
  if (!app.shows("id:settings:research")) await app.press("id:open-owner:research");
  await app.waitFor("id:settings:research");
  await app.press("id:settings:research");
  await app.waitFor("id:bot-fields");
  return app;
}

test("a bot's settings read their choices again when an agent's list arrives", async () => {
  const w = world();
  const withModels = (models: readonly string[]) => ({
    ...OPTIONS,
    agents: OPTIONS.agents.map((agent) => (agent.name === "claude" ? { ...agent, models } : agent)),
  });
  w.options = withModels(["opus"]);
  w.changeStreams = [{ body: "", open: true, parts: [{ delay: 5_000, body: `id: 1\ndata: ${JSON.stringify({ type: "agents" })}\n\n` }] }];
  const app = await settingsPage(w);
  expect(w.optionsReads).toBe(1);
  w.options = withModels(["opus", "sonnet-2"]);
  await app.clock?.runFor(6_000);
  await app.waitUntil(() => w.optionsReads === 2);
  await app.press("id:model");
  expect(app.texts()).toContain("sonnet-2");
});

test("a refusal stands under its own field, with the server's name for it in the owner's words; the draft stays and a change of the field clears it", async () => {
  const w = world();
  w.make = () => refused('there is already a bot named "Scout"', "name");
  const app = await newBotPage(w);
  await app.type("id:name", "Scout");
  await app.press("id:agent");
  await app.press("text:pi");
  await app.press("id:create");
  await app.waitFor("id:problem:name");
  expect(app.texts()).toContain("A bot with this name exists.");
  // Under its field: the line is inside the Name row, below the field, and nothing stands above the buttons.
  const row = frame(app, "id:row:name");
  const line = frame(app, "id:problem:name");
  expect(line.y).toBeLessThan(row.y + row.height + 1);
  expect(app.shows("id:form-problem") && frame(app, "id:form-problem").height > 0).toBe(false);
  // The field is marked, and the line is announced and tied to it.
  expect(app.viewStyle("id:field:name")?.backgroundColor).toBe("#fcefefff");
  expect(app.accessibility("id:problem:name")).toMatchObject({ role: "alert", name: "A bot with this name exists." });
  expect(app.accessibility("id:name")?.description).toBe("A bot with this name exists.");
  // The draft is kept.
  expect(app.value("id:name")).toBe("Scout");
  expect(app.accessibility("id:agent")?.value).toBe("pi");
  await app.type("id:name", "2");
  expect(app.texts()).not.toContain("A bot with this name exists.");
  expect(app.accessibility("id:name")?.description ?? "").toBe("");
});

test("an agent this computer does not have is said with the agent's own name; a folder another bot uses in the owner's words; any other refusal in the server's words", async () => {
  const w = world();
  w.make = () => refused('this server does not run an agent named "codex"', "agent", 404);
  const app = await newBotPage(w);
  await app.type("id:name", "Scout");
  await app.press("id:agent");
  await app.press("text:codex");
  await app.press("id:create");
  await app.waitFor("id:problem:agent");
  expect(app.texts()).toContain("codex is not installed on this computer.");
  w.make = () => refused('bot "Other" uses this folder', "folder");
  await app.press("id:create");
  await app.waitFor("id:problem:folder");
  expect(app.texts()).toContain("Another bot uses this folder.");
  w.make = () => refused("effort high is not one of low", "effort", 400);
  await app.press("id:create");
  await app.waitFor("id:problem:effort");
  expect(app.texts()).toContain("effort high is not one of low");
});

test("a refusal with no field of its own stands above the buttons; the draft is kept", async () => {
  const w = world();
  w.make = () => refused("the server cannot write there", undefined, 500);
  const app = await newBotPage(w);
  await app.type("id:name", "Scout");
  await app.press("id:create");
  await app.waitFor("id:form-problem");
  expect(app.texts()).toContain("the server cannot write there");
  expect(app.accessibility("text:the server cannot write there")?.role).toBe("alert");
  const line = frame(app, "id:form-problem");
  expect(line.y + line.height).toBeLessThanOrEqual(frame(app, "id:bot-foot").y);
  // Its words stand 32 in, on the edge of the header and the foot.
  expect(frame(app, "text:the server cannot write there").x - frame(app, "id:bot-foot").x).toBe(32);
  expect(app.value("id:name")).toBe("Scout");
  expect(app.shows("id:bot-new")).toBe(true);
});

test("skills: name and one line, none ticked first, filtered by the name typed, with the count of the ticked", async () => {
  const w = world();
  const app = await newBotPage(w);
  for (const name of ["better-colors", "better-layout", "writing"]) {
    expect(app.accessibility(`id:skill:${name}`)).toMatchObject({ role: "checkbox", checked: "false", label: name });
  }
  expect(app.texts()).toContain("Builds and checks color systems");
  await app.press("id:skill:writing");
  await app.press("id:skill:better-colors");
  expect(app.accessibility("id:skill:writing")?.checked).toBe("true");
  expect(app.texts()).toContain("2 / 3");
  await app.type("id:find-skill", "lay");
  expect(app.shows("id:skill:better-layout")).toBe(true);
  expect(app.shows("id:skill:writing")).toBe(false);
  expect(app.shows("id:skill:better-colors")).toBe(false);
  // The ticks stay under the filter and go to the server as the paths.
  await app.type("id:name", "Scout");
  await app.press("id:create");
  await app.waitUntil(() => w.made.length === 1);
  expect(w.made[0]).toMatchObject({ skillPaths: [`${HOME}/.agents/skills/writing`, `${HOME}/.agents/skills/better-colors`] });
});

test("skills: the one the server marks for a new bot is ticked, and unticked it is not sent", async () => {
  const w = world();
  const path = "/Applications/operad/skills/start-project";
  w.options = { ...OPTIONS, skills: [{ name: "start-project", description: "Starts a project", path, newBots: true }, ...OPTIONS.skills] };
  const app = await newBotPage(w);
  expect(app.accessibility("id:skill:start-project")?.checked).toBe("true");
  expect(app.accessibility("id:skill:writing")?.checked).toBe("false");
  await app.press("id:skill:start-project");
  expect(app.accessibility("id:skill:start-project")?.checked).toBe("false");
  await app.type("id:name", "Scout");
  await app.press("id:create");
  await app.waitUntil(() => w.made.length === 1);
  expect(w.made[0]).toMatchObject({ skillPaths: [] });
});

test("Add a folder… asks for a path in a field, the system file chooser is not used", async () => {
  const w = world();
  const app = await newBotPage(w);
  expect(app.shows("id:skill-folder")).toBe(false);
  await app.press("id:add-folder");
  await app.waitFor("id:skill-folder");
  expect(w.pickOptions).toEqual([]);
  expect(app.accessibility("id:skill-folder")).toMatchObject({ label: "Add a folder…" });
});

test("the list of skills scrolls with the page: Cancel and Create stay at the foot", async () => {
  const w = world();
  w.options = { ...OPTIONS, skills: Array.from({ length: 40 }, (_, index) => ({ name: `skill-${String(index).padStart(2, "0")}`, description: "One line", path: `${HOME}/.agents/skills/skill-${index}` })) };
  const app = await newBotPage(w, { width: 1280 });
  const foot = frame(app, "id:bot-foot").y;
  const before = frame(app, "id:skill:skill-39").y;
  expect(before).toBeGreaterThan(foot);
  await app.scroll("id:bot-scroll", 100000);
  expect(frame(app, "id:skill:skill-39").y).toBeLessThan(foot);
  expect(frame(app, "id:bot-foot").y).toBe(foot);
  expect(frame(app, "id:create").y).toBeGreaterThanOrEqual(foot);
});

test("Settings: from the bar of the bot's chat, the same page with no Create and the bot's values; Cancel is not there", async () => {
  const w = world();
  const app = await settingsPage(w);
  expect(app.shows("id:bot-settings")).toBe(true);
  expect(app.shows("id:create")).toBe(false);
  expect(app.value("id:name")).toBe("Research");
  expect(app.accessibility("id:agent")?.value).toBe("claude");
  expect(app.accessibility("id:access:edits")?.checked).toBe("true");
  // The place of the later groups is between Skills and Remove, empty; Remove is the last row.
  expect(frame(app, "id:section:remove").y).toBeGreaterThan(frame(app, "id:section:skills").y);
  // The new-chat line stands with the Agent row before the agent is changed.
  expect(app.texts()).toContain("Changing the agent keeps the chat going. The bot keeps its memory and is given the recent messages.");
});

test("Settings: a choice takes effect at once, a name when the field is left or Return is pressed, a typed model likewise", async () => {
  const w = world();
  const app = await settingsPage(w);
  await app.press("id:access:full");
  expect(w.changed).toEqual([{ id: "research", body: { access: "full" } }]);
  await app.press("id:effort");
  await app.press("text:high");
  await app.waitUntil(() => w.changed.length === 2);
  expect(w.changed[1]).toEqual({ id: "research", body: { effort: "high" } });
  await app.type("id:name", "2");
  expect(w.changed).toHaveLength(2);
  await app.submit("id:name");
  await app.waitUntil(() => w.changed.length === 3);
  expect(w.changed[2]).toEqual({ id: "research", body: { name: "Research2" } });
  await app.press("id:agent");
  await app.press("text:pi");
  await app.waitUntil(() => w.changed.length === 4);
  expect(w.changed[3]?.body).toMatchObject({ agent: "pi" });
  await app.type("id:model", "deepseek");
  expect(w.changed).toHaveLength(4);
  await app.submit("id:model");
  await app.waitUntil(() => w.changed.length === 5);
  expect(w.changed[4]?.body).toEqual({ model: "deepseek" });
});

test("Settings: a refused change puts the old value back and says why under its field", async () => {
  const w = world();
  const app = await settingsPage(w);
  w.change = () => refused('there is already a bot named "Taken"', "name");
  await app.type("id:name", "X");
  await app.submit("id:name");
  await app.waitFor("id:problem:name");
  expect(app.value("id:name")).toBe("Research");
  expect(app.texts()).toContain("A bot with this name exists.");
  w.change = () => refused("full access is not allowed here", "access", 400);
  await app.press("id:access:full");
  await app.waitFor("id:problem:access");
  expect(app.accessibility("id:access:edits")?.checked).toBe("true");
  expect(app.accessibility("id:access:full")?.checked).toBe("false");
  expect(app.texts()).toContain("full access is not allowed here");
});

test("Remove is the last row and asks in place; after it the app leaves the bot's pages and the sidebar loses the bot", async () => {
  const w = world();
  const app = await settingsPage(w);
  expect(frame(app, "id:remove").y).toBeGreaterThan(frame(app, "id:add-folder").y);
  expect(w.removed).toEqual([]);
  await app.press("id:remove");
  expect(app.texts()).toContain("Remove this bot? Its folder stays on this computer.");
  expect(app.accessibility("id:remove-ask")?.role).toBe("alertdialog");
  expect(w.removed).toEqual([]);
  await app.press("id:remove-cancel");
  expect(app.shows("id:remove")).toBe(true);
  expect(w.removed).toEqual([]);
  await app.press("id:remove");
  await app.press("id:remove-confirm");
  await app.waitUntil(() => w.removed.length === 1);
  expect(w.removed).toEqual(["research"]);
  await app.waitFor("id:nav:inbox");
  expect(app.shows("id:bot-settings")).toBe(false);
  expect(app.shows("id:nav:bot:research")).toBe(false);
});

test("Remove refused: the reason stands in the row and the page stays", async () => {
  const w = world();
  const app = await settingsPage(w);
  w.remove = () => refused("the bot is busy", undefined, 409);
  await app.press("id:remove");
  await app.press("id:remove-confirm");
  await app.waitFor("id:remove-problem");
  expect(app.texts()).toContain("the bot is busy");
  expect(app.shows("id:bot-settings")).toBe(true);
});

test("Chinese: the words of the page are the approved ones", async () => {
  const w = world();
  const app = await newBotPage(w, { languages: ["zh-Hans"] });
  for (const word of ["新建 Bot", "先问我", "添加文件夹…", "取消", "新建"]) expect(app.texts()).toContain(word);
  expect(app.accessibility("id:create")?.name).toBe("新建");
  w.make = () => refused('there is already a bot named "Scout"', "name");
  await app.type("id:name", "Scout");
  await app.press("id:create");
  await app.waitFor("id:problem:name");
  expect(app.texts()).toContain("已有同名的 Bot。");
});

test("640px: the page fits the window, the rows keep their width and Create stays at the foot", async () => {
  const w = world();
  const app = await newBotPage(w, { width: 640 });
  const fields = frame(app, "id:bot-column");
  expect(fields.width).toBeLessThanOrEqual(640);
  expect(frame(app, "id:create").x + frame(app, "id:create").width).toBeLessThanOrEqual(640);
  expect(frame(app, "id:bot-foot").width).toBeLessThanOrEqual(640);
  for (const id of ["field:name", "agent", "access:full", "skill:writing"]) {
    const box = frame(app, `id:${id}`);
    expect(box.x + box.width).toBeLessThanOrEqual(640);
  }
});

test("keyboard: every row is reached by Tab in the reading order, each control has the name of its label, the choices move by the arrow keys", async () => {
  const w = world();
  const app = await newBotPage(w);
  expect(app.accessibility("id:name")?.label).toBe("Name");
  expect(app.accessibility("id:agent")?.label).toBe("Agent");
  expect(app.accessibility("id:model")?.label).toBe("Model");
  expect(app.accessibility("id:effort")?.label).toBe("Effort");
  expect(app.accessibility("id:access:plan")?.label).toBe("Ask first");
  expect(app.accessibility("id:find-skill")?.label).toBe("Find a skill");
  // Tab from the window's start: the sidebar first, then the page in reading order. A ring shows on the controls
  // that draw one on the view found here; the pills, Change… and Add a folder… are the unnamed stops between.
  const seen: string[] = [];
  for (let step = 0; step < 24; step += 1) {
    await app.keyboard.press("Tab");
    seen.push(focusedOf(app, CONTROLS) ?? "?");
  }
  const start = seen.indexOf("field:name");
  expect(start).toBeGreaterThanOrEqual(0);
  expect(seen.slice(start, start + 13)).toEqual(["field:name", "?", "?", "?", "access:edits", "?", "field:find-skill", "skill:better-colors", "skill:better-layout", "skill:writing", "?", "cancel", "?"]);
  // The radio group: an arrow key moves the choice.
  for (let step = 0; step < 30 && focusedOf(app, CONTROLS) !== "access:edits"; step += 1) await app.keyboard.press("Tab");
  expect(focusedOf(app, CONTROLS)).toBe("access:edits");
  await app.keyboard.press("ArrowDown");
  expect(app.accessibility("id:access:full")?.checked).toBe("true");
  await app.keyboard.press("ArrowUp");
  expect(app.accessibility("id:access:edits")?.checked).toBe("true");
});

test("New bot: Change… opens a path field, Return puts the folder in the row, and Create sends it; an empty path goes back to the bot's own folder", async () => {
  const w = world();
  const app = await newBotPage(w);
  expect(app.shows("id:folder")).toBe(false);
  await app.press("id:change-folder");
  await app.waitFor("id:folder");
  expect(app.accessibility("id:folder")).toMatchObject({ label: "Folder" });
  await app.clear("id:folder");
  await app.type("id:folder", `${HOME}/Work/notes`);
  await app.submit("id:folder");
  expect(app.shows("id:folder")).toBe(false);
  expect(app.texts()).toContain("~/Work/notes");
  // Leaving the field with an empty line puts the default back.
  await app.press("id:change-folder");
  await app.waitFor("id:folder");
  await app.type("id:folder", " ");
  await app.press("id:cancel");
  await app.press("id:new-bot");
  await app.waitFor("id:bot-fields");
  await app.type("id:name", "Scout");
  await app.press("id:change-folder");
  await app.clear("id:folder");
  await app.type("id:folder", `${HOME}/Work/notes`);
  await app.press("id:create");
  await app.waitUntil(() => w.made.length === 1);
  expect(w.made[0]).toMatchObject({ name: "Scout", folder: `${HOME}/Work/notes` });
});

test("New bot: Change… opens the field with the line's text, ~ and the slash included, and the caret at its end with nothing selected", async () => {
  const w = world();
  const app = await newBotPage(w);
  expect(app.texts()).toContain("~/.operad/bots/");
  await app.press("id:change-folder");
  await app.waitFor("id:folder");
  expect(app.value("id:folder")).toBe("~/.operad/bots/");
  // A Backspace takes the one character before the caret: with the caret at the end and nothing selected, only the slash goes.
  await app.keyboard.press("Backspace");
  expect(app.value("id:folder")).toBe("~/.operad/bots");
  await app.type("id:folder", "/scout");
  expect(app.value("id:folder")).toBe("~/.operad/bots/scout");
});

test("New bot: the default folder left as it is, with or without its slash, or an emptied field, sends no folder; a longer one is sent as typed with ~ written out", async () => {
  const w = world();
  const app = await newBotPage(w);
  await app.type("id:name", "Scout");
  await app.press("id:change-folder");
  await app.submit("id:folder");
  expect(app.shows("id:folder")).toBe(false);
  expect(app.texts()).toContain("~/.operad/bots/");
  await app.press("id:change-folder");
  await app.keyboard.press("Backspace");
  await app.submit("id:folder");
  expect(app.texts()).toContain("~/.operad/bots/");
  await app.press("id:change-folder");
  await app.clear("id:folder");
  await app.submit("id:folder");
  expect(app.texts()).toContain("~/.operad/bots/");
  await app.press("id:create");
  await app.waitUntil(() => w.made.length === 1);
  expect(Object.keys(w.made[0] ?? {})).not.toContain("folder");

  const other = world();
  const second = await newBotPage(other);
  await second.type("id:name", "Scout");
  await second.press("id:change-folder");
  await second.type("id:folder", "scout");
  await second.submit("id:folder");
  expect(second.texts()).toContain("~/.operad/bots/scout");
  await second.press("id:create");
  await second.waitUntil(() => other.made.length === 1);
  expect(other.made[0]).toMatchObject({ folder: `${HOME}/.operad/bots/scout` });
});

test("New bot: a folder already chosen is what the field starts with", async () => {
  const w = world();
  const app = await newBotPage(w);
  await app.press("id:change-folder");
  await app.type("id:folder", "Work");
  await app.submit("id:folder");
  await app.press("id:change-folder");
  expect(app.value("id:folder")).toBe("~/.operad/bots/Work");
});

test("Settings: leaving the field as it is sends nothing, and the same folder written with ~ or out in full changes nothing", async () => {
  const w = world();
  const app = await settingsPage(w);
  await app.press("id:change-folder");
  await app.submit("id:folder");
  expect(w.changed).toEqual([]);
  await app.press("id:change-folder");
  await app.clear("id:folder");
  await app.type("id:folder", "~/.operad/bots/research");
  await app.submit("id:folder");
  expect(w.changed).toEqual([]);
  await app.press("id:change-folder");
  await app.type("id:folder", "/deeper");
  await app.submit("id:folder");
  await app.waitUntil(() => w.changed.length === 1);
  expect(w.changed[0]).toEqual({ id: "research", body: { folder: `${HOME}/.operad/bots/research/deeper` } });
});

test("New bot: a path typed in the folder field is kept when the field is left, not only on Return", async () => {
  const w = world();
  const app = await newBotPage(w);
  await app.press("id:change-folder");
  await app.clear("id:folder");
  await app.type("id:folder", `${HOME}/Work/other`);
  await app.press("id:agent");
  await app.waitUntil(() => !app.shows("id:folder"));
  expect(app.texts()).toContain("~/Work/other");
});

test("New bot: a refused folder stands under Folder, is tied to Change…, and the typed path stays", async () => {
  const w = world();
  w.make = () => refused('bot "Other" uses this folder', "folder");
  const app = await newBotPage(w);
  await app.type("id:name", "Scout");
  await app.press("id:change-folder");
  await app.clear("id:folder");
  await app.type("id:folder", `${HOME}/Work/notes`);
  await app.submit("id:folder");
  await app.press("id:create");
  await app.waitFor("id:problem:folder");
  expect(app.texts()).toContain("Another bot uses this folder.");
  expect(app.texts()).toContain("~/Work/notes");
  expect(app.accessibility("id:change-folder")?.description).toBe("Another bot uses this folder.");
});

test("Settings: Change… sends the folder when the field is left, and a refused folder puts the old one back with the reason", async () => {
  const w = world();
  const app = await settingsPage(w);
  expect(app.texts()).toContain("~/.operad/bots/research");
  await app.press("id:change-folder");
  await app.waitFor("id:folder");
  expect(app.value("id:folder")).toBe("~/.operad/bots/research");
  w.change = () => refused('this folder is inside the folder of bot "Other"', "folder");
  await app.type("id:folder", "/x");
  await app.submit("id:folder");
  await app.waitFor("id:problem:folder");
  expect(w.changed.at(-1)).toEqual({ id: "research", body: { folder: `${HOME}/.operad/bots/research/x` } });
  expect(app.texts()).toContain("~/.operad/bots/research");
  expect(app.texts()).toContain("Another bot uses this folder.");
  expect(app.accessibility("id:change-folder")?.description).toBe("Another bot uses this folder.");
  w.change = (id, body) => ({ body: { ...THE_BOT, id, ...body } });
  await app.press("id:change-folder");
  await app.type("id:folder", "2");
  await app.submit("id:folder");
  await app.waitUntil(() => w.changed.length === 2);
  expect(app.shows("id:problem:folder") && app.texts().includes("Another bot uses this folder.")).toBe(false);
});

test("Add a folder…: a path is typed, Return adds it as a folder of skills, Create sends it with the ticked ones, and the field is gone", async () => {
  const w = world();
  const app = await newBotPage(w);
  await app.press("id:add-folder");
  await app.waitFor("id:skill-folder");
  await app.type("id:skill-folder", `${HOME}/more/skills`);
  await app.submit("id:skill-folder");
  expect(app.shows("id:skill-folder")).toBe(false);
  expect(app.shows("id:add-folder")).toBe(true);
  // The path is a skill folder of its own: a row named by its last part, in a group of its parent.
  expect(app.texts()).toContain("~/more");
  expect(app.shows("id:skill:skills")).toBe(true);
  // The same path again adds nothing.
  await app.press("id:add-folder");
  await app.type("id:skill-folder", `${HOME}/more/skills`);
  await app.submit("id:skill-folder");
  await app.press("id:skill:writing");
  await app.type("id:name", "Scout");
  await app.press("id:create");
  await app.waitUntil(() => w.made.length === 1);
  expect(w.made[0]).toMatchObject({ skillPaths: [`${HOME}/more/skills`, `${HOME}/.agents/skills/writing`] });
});

test("a refusal on Skills is tied to Add a folder…, the skills and the finder", async () => {
  const w = world();
  w.make = () => refused("the skill folder has no SKILL.md", "skillPaths");
  const app = await newBotPage(w);
  await app.type("id:name", "Scout");
  await app.press("id:create");
  await app.waitFor("id:problem:skills");
  expect(app.texts()).toContain("the skill folder has no SKILL.md");
  for (const id of ["add-folder", "skill:writing", "find-skill"]) {
    expect(app.accessibility(`id:${id}`)?.description).toBe("the skill folder has no SKILL.md");
  }
});

test("Remove with the keyboard: the focus goes to Cancel, Cancel puts it back on Remove, and a refusal is tied to the confirming button", async () => {
  const w = world();
  const app = await settingsPage(w);
  const ids = ["remove", "remove-cancel", "remove-confirm"];
  for (let step = 0; step < 60 && focusedOf(app, ids) !== "remove"; step += 1) await app.keyboard.press("Tab");
  expect(focusedOf(app, ids)).toBe("remove");
  await app.keyboard.press("Enter");
  await app.waitFor("id:remove-ask");
  await app.waitUntil(() => focusedOf(app, ids) === "remove-cancel");
  await app.keyboard.press("Enter");
  await app.waitFor("id:remove");
  await app.waitUntil(() => focusedOf(app, ids) === "remove");
  expect(w.removed).toEqual([]);
  w.remove = () => refused("the bot is busy", undefined, 409);
  await app.press("id:remove");
  await app.press("id:remove-confirm");
  await app.waitFor("id:remove-problem");
  expect(app.accessibility("id:remove-confirm")?.description).toBe("the bot is busy");
  expect(app.accessibility("id:remove-ask")?.description).toBe("the bot is busy");
});

// --- the review of 261220-4dy5 ------------------------------------------------------------------------------------------

test("a rename in Settings: the sidebar, the bar of Settings and, after Back, the bot's page and its Back label say the new name", async () => {
  const w = world();
  const app = await settingsPage(w);
  await app.type("id:name", "2");
  await app.submit("id:name");
  await app.waitUntil(() => w.changed.length === 1);
  expect(w.changed[0]).toEqual({ id: "research", body: { name: "Research2" } });
  await app.waitUntil(() => app.texts().includes("Research2") && !app.texts().includes("Research"));
  // The bar of Settings and the sidebar have the new name; the old one is nowhere.
  expect(app.accessibility("id:back")?.name).toBe("Back: Research2");
  expect(app.shows("id:nav:bot:research")).toBe(true);
  expect(app.texts().filter((text) => text === "Research2").length).toBeGreaterThanOrEqual(2);
  await app.press("id:back");
  await app.waitFor("id:settings:research");
  expect(app.texts()).not.toContain("Research");
  expect(app.texts().filter((text) => text === "Research2").length).toBeGreaterThanOrEqual(2);
});

test("640px: Back from Settings, opened from the bot's chat, goes to the chat again, not to the list of tasks", async () => {
  const w = world();
  const app = await settingsPage(w, { width: 640 });
  await app.press("id:back");
  await app.waitFor("id:draft");
  expect(app.shows("id:bot-fields")).toBe(false);
  // The bot's page is its chat: there is no Back, its name opens the list, and Settings is on the bar.
  expect(app.shows("id:back")).toBe(false);
  expect(app.shows("id:bot-name")).toBe(true);
  expect(app.shows("id:settings:research")).toBe(true);
});

test("a rename Back: Settings opened from the page that was opened with the old name goes back with the name of the list", async () => {
  const w = world();
  const app = await settingsPage(w);
  await app.type("id:name", "X");
  await app.submit("id:name");
  await app.waitUntil(() => app.texts().includes("ResearchX"));
  await app.press("id:back");
  await app.waitFor("id:settings:research");
  // The bar of the bot's page: its name, from the list.
  expect(app.texts()).toContain("ResearchX");
  expect(app.texts()).not.toContain("Research");
  await app.press("id:settings:research");
  await app.waitFor("id:bot-settings");
  expect(app.accessibility("id:back")?.name).toBe("Back: ResearchX");
});

test("Memory: Reflect automatically with its line, a switch that sends the change at once, and Reflect now", async () => {
  const w = world();
  const app = await settingsPage(w);
  await app.waitFor("id:section:memory");
  expect(app.texts()).toContain("Memory");
  expect(app.texts()).toContain("Reflect automatically");
  expect(app.texts()).toContain("Reflecting reads the recent chats and proposes what to remember. At most 4 times a day.");
  expect(app.texts()).toContain("Reflect now");
  expect(app.texts()).not.toContain("Review automatically");
  expect(app.texts()).not.toContain("Review now");
  expect(app.accessibility("id:review-switch")).toMatchObject({ role: "switch", label: "Reflect automatically", checked: "false" });
  await app.press("id:review-switch");
  await app.waitUntil(() => w.changed.length === 1);
  expect(w.changed).toEqual([{ id: "research", body: { autoReview: true } }]);
  await app.waitUntil(() => app.accessibility("id:review-switch")?.checked === "true");
  await app.press("id:review-now");
  await app.waitUntil(() => w.reviewed.length === 1);
  expect(w.reviewed).toEqual(["research"]);
  w.review = () => refused("Bots cannot reflect on this server.");
  await app.press("id:review-now");
  await app.waitFor("id:problem:memory");
  expect(app.texts()).toContain("Bots cannot reflect on this server.");
  expect(app.accessibility("id:review-switch")?.description).toBe("Bots cannot reflect on this server.");
});

test("Memory: Dreaming with its line, off at first, a switch that sends the change at once, and Dream now", async () => {
  const w = world();
  const app = await settingsPage(w);
  await app.waitFor("id:row:dreaming");
  expect(app.texts()).toContain("Dreaming");
  expect(app.texts()).toContain("Once a night at 03:30, Dreaming looks at the bot's memory and proposes how to tidy it.");
  expect(app.texts()).toContain("Dream now");
  expect(app.accessibility("id:dreaming-switch")).toMatchObject({ role: "switch", label: "Dreaming", checked: "false" });
  await app.press("id:dreaming-switch");
  await app.waitUntil(() => w.changed.length === 1);
  expect(w.changed).toEqual([{ id: "research", body: { dreaming: true } }]);
  await app.waitUntil(() => app.accessibility("id:dreaming-switch")?.checked === "true");
  expect(app.accessibility("id:review-switch")?.checked).toBe("false");
  await app.press("id:dream-now");
  await app.waitUntil(() => w.dreamt.length === 1);
  expect(w.dreamt).toEqual(["research"]);
  expect(w.reviewed).toEqual([]);
  // A refusal shows under Dreaming, not under Reflect automatically.
  w.dream = () => refused("Answer what Dreaming proposed before it runs again.");
  await app.press("id:dream-now");
  await app.waitFor("id:problem:dreaming");
  expect(app.shows("id:problem:memory")).toBe(false);
  expect(app.accessibility("id:dreaming-switch")?.description).toBe("Answer what Dreaming proposed before it runs again.");
});

test("Memory in Chinese: 梦境整理 with its line, and 立即整理", async () => {
  const w = world();
  const app = await settingsPage(w, { languages: ["zh-Hans"] });
  await app.waitFor("id:row:dreaming");
  expect(app.texts()).toContain("梦境整理");
  expect(app.texts()).toContain("每天凌晨 3:30 看一遍 Bot 的记忆，提议怎么整理。");
  expect(app.texts()).toContain("立即整理");
});

test("Memory in Chinese: 记忆, 自动回顾 with its line, and 立即回顾", async () => {
  const w = world();
  const app = await settingsPage(w, { languages: ["zh-Hans"] });
  await app.waitFor("id:section:memory");
  expect(app.texts()).toContain("记忆");
  expect(app.texts()).toContain("自动回顾");
  expect(app.texts()).toContain("回顾会读最近的对话，提议该记住什么。每天最多 4 次。");
  expect(app.texts()).toContain("立即回顾");
});

test("the refusal of a changed agent, model, effort or access is the description of its own control", async () => {
  const w = world();
  const app = await settingsPage(w);
  w.change = (_id, body) => refused(`refused ${Object.keys(body).join(",")}`, Object.keys(body)[0], 400);
  await app.press("id:effort");
  await app.press("text:high");
  await app.waitFor("id:problem:effort");
  expect(app.accessibility("id:effort")?.description).toBe("refused effort");
  await app.press("id:model");
  await app.press("text:opus");
  await app.waitFor("id:problem:model");
  expect(app.accessibility("id:model")?.description).toBe("refused model");
  await app.press("id:access:full");
  await app.waitFor("id:problem:access");
  // The group gives its description to each of its choices.
  for (const level of ["plan", "edits", "full"]) expect(app.accessibility(`id:access:${level}`)?.description).toBe("refused access");
  await app.press("id:agent");
  await app.press("text:pi");
  await app.waitFor("id:problem:agent");
  expect(app.accessibility("id:agent")?.description).toBe("refused agent");
});

test("the choice lists move by the arrow keys: Down and Up go through the items, Return chooses, Escape leaves the choice as it was", async () => {
  const w = world();
  const app = await newBotPage(w);
  await app.press("id:agent");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("Enter");
  expect(app.accessibility("id:agent")?.value).toBe("codex");
  await app.press("id:agent");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("ArrowUp");
  await app.keyboard.press("ArrowUp");
  await app.keyboard.press("Enter");
  expect(app.accessibility("id:agent")?.value).toBe("claude");
  await app.press("id:model");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("Enter");
  expect(app.accessibility("id:model")?.value).toBe("sonnet");
  await app.press("id:effort");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("Escape");
  expect(app.accessibility("id:effort")?.value).toBe("Default");
});

for (const theme of THEMES) {
  test(`${theme.scheme}: Settings and its end: the rows of the page, then Remove as the last row and its question`, async () => {
    const w = world();
    const app = await settingsPage(w, { colorScheme: theme.scheme });
    expect(app.shows("id:create")).toBe(false);
    expect(app.viewStyle("id:section:identity")?.backgroundColor).toBe(theme.lift);
    expect(app.viewStyle("id:field:name")?.backgroundColor).not.toBe(theme.lift);
    await app.scroll("id:bot-scroll", 100000);
    const remove = frame(app, "id:section:remove");
    expect(remove.y + remove.height).toBeLessThanOrEqual(frame(app, "id:bot-scroll").y + frame(app, "id:bot-scroll").height);
    expect(app.spanStyle("id:remove >> text:Remove").color).toBe(theme.err);
    await app.press("id:remove");
    expect(app.viewStyle("id:remove-confirm")?.backgroundColor).not.toBe(theme.lift);
    expect(app.texts()).toContain("Remove this bot? Its folder stays on this computer.");
    // A refused change shows in the colour of an error on the field.
    await app.scroll("id:bot-scroll", -100000);
    w.change = () => refused('there is already a bot named "Taken"', "name");
    await app.type("id:name", "X");
    await app.submit("id:name");
    await app.waitFor("id:problem:name");
    expect(app.viewStyle("id:field:name")?.backgroundColor).toBe(theme.errbg);
    expect(app.spanStyle("text:A bot with this name exists.").color).toBe(theme.err);
  });
}

test("Chinese: Settings and its end state are in the owner's words", async () => {
  const w = world();
  const app = await settingsPage(w, { languages: ["zh-Hans"] });
  expect(app.texts()).toContain("设置");
  expect(app.texts()).toContain("更换 Agent 后对话会继续，Bot 的记忆会保留，并会看到最近的消息。");
  expect(app.shows("id:create")).toBe(false);
  await app.scroll("id:bot-scroll", 100000);
  expect(app.accessibility("id:remove")?.name).toBe("移除");
  await app.press("id:remove");
  expect(app.texts()).toContain("移除这个 Bot？它的文件夹会留在这台电脑上。");
  expect(app.accessibility("id:remove-cancel")?.name).toBe("取消");
  w.remove = () => refused("the bot is busy", undefined, 409);
  await app.press("id:remove-confirm");
  await app.waitFor("id:remove-problem");
  expect(app.texts()).toContain("the bot is busy");
});

test("640px: Settings, its end and the question of Remove fit the window", async () => {
  const w = world();
  const app = await settingsPage(w, { width: 640 });
  const inside = (id: string): void => {
    const box = frame(app, `id:${id}`);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(640);
  };
  for (const id of ["bot-column", "field:name", "agent", "access:full", "change-folder", "add-folder"]) inside(id);
  await app.scroll("id:bot-scroll", 100000);
  inside("remove");
  await app.press("id:remove");
  for (const id of ["remove-ask", "remove-cancel", "remove-confirm"]) inside(id);
  expect(frame(app, "id:remove-confirm").x).toBeGreaterThan(frame(app, "id:remove-cancel").x);
  w.remove = () => refused("the bot is busy and cannot be taken away right now, try again when it is done with what it is doing", undefined, 409);
  await app.press("id:remove-confirm");
  await app.waitFor("id:remove-problem");
  inside("remove-problem");
  expect(frame(app, "id:remove-problem").y).toBeGreaterThanOrEqual(frame(app, "id:remove-cancel").y + frame(app, "id:remove-cancel").height);
});

test("Add a folder… is the folder of one skill: a folder that holds several is refused at the Skills field, with the server's reason, and the path goes", async () => {
  const w = world();
  w.make = () => refused("the folder has more than one skill: ~/more", "skillPaths");
  const app = await newBotPage(w);
  await app.type("id:name", "Scout");
  await app.press("id:add-folder");
  await app.type("id:skill-folder", `${HOME}/more`);
  await app.submit("id:skill-folder");
  // The row has the folder's name and no line of description.
  expect(app.shows("id:skill:more")).toBe(true);
  expect(app.texts()).not.toContain("");
  await app.press("id:create");
  await app.waitFor("id:problem:skills");
  expect(app.texts()).toContain("the folder has more than one skill: ~/more");
  expect(app.accessibility("id:add-folder")?.description).toBe("the folder has more than one skill: ~/more");
  expect(app.value("id:name")).toBe("Scout");
  expect(w.made[0]).toMatchObject({ skillPaths: [`${HOME}/more`] });
});

test("Settings: an added skill folder the server refuses is taken out again, with its reason under Skills", async () => {
  const w = world();
  const app = await settingsPage(w);
  w.change = () => refused("the folder has more than one skill: ~/more", "skillPaths");
  await app.press("id:add-folder");
  await app.type("id:skill-folder", `${HOME}/more`);
  await app.submit("id:skill-folder");
  await app.waitFor("id:problem:skills");
  expect(app.texts()).toContain("the folder has more than one skill: ~/more");
  expect(app.shows("id:skill:more")).toBe(false);
  expect(w.changed.at(-1)).toEqual({ id: "research", body: { skillPaths: [`${HOME}/more`] } });
});

test("a skill the server describes has its description, one it does not describe has no empty line under its name", async () => {
  const w = world();
  w.options = { ...OPTIONS, skills: [...OPTIONS.skills, { name: "bare", description: "", path: `${HOME}/.agents/skills/bare` }] };
  const app = await newBotPage(w);
  expect(app.texts()).toContain("Writes interface copy");
  expect(app.shows("id:skill:bare")).toBe(true);
  expect(app.texts().filter((text) => text.trim() === "")).toEqual([]);
  expect(app.texts()).toContain("bare");
});

for (const scale of [100, 125]) {
  test(`the sidebar group at ${scale}%: the heading, the plus, the line and the first item keep their places`, async () => {
    const w = world();
    w.bots = [{ ...BOT }];
    w.files.set(SETTINGS, JSON.stringify({ askedService: true, scale }));
    const app = await launch(w);
    await app.waitFor("id:nav:bot:research");
    const k = scale / 100;
    const near = (value: number, wanted: number): void => expect(Math.abs(value - wanted)).toBeLessThanOrEqual(1);
    const heading = frame(app, "id:group-heading:bots");
    const plus = frame(app, "id:new-bot");
    const item = frame(app, "id:nav:bot:research");
    const lead = frame(app, "id:branch-lead:bots");
    const group = frame(app, "id:group:bots");
    near(heading.height, 30 * k);
    near(plus.width, 22 * k);
    near(plus.height, 22 * k);
    // The plus is centred on the heading and ends 4 short of the group's right edge.
    near(plus.y + plus.height / 2, heading.y + heading.height / 2);
    near(group.x + group.width - (plus.x + plus.width), 4 * k);
    // The first item is 1 below the heading and the line starts at the heading, through that 1.
    near(item.y - (heading.y + heading.height), 1 * k);
    near(lead.y, heading.y + heading.height);
    near(lead.height, 1 * k);
    expect(plus.x).toBeGreaterThan(heading.x + heading.width * 0.5);
  });
}

test("the plus is ink under the pointer and with the keyboard focus, weak otherwise", async () => {
  const app = await launch(world());
  await app.waitFor("id:new-bot");
  expect(app.shows("id:new-bot:ink")).toBe(false);
  await app.hover("id:new-bot");
  expect(app.shows("id:new-bot:ink")).toBe(true);
  await app.hover("id:nav:tasks");
  expect(app.shows("id:new-bot:ink")).toBe(false);
  for (let stop = 0; stop < 7; stop += 1) await app.keyboard.press("tab");
  expect(app.shows("id:new-bot:ink")).toBe(true);
  await app.keyboard.press("tab");
  expect(app.shows("id:new-bot:ink")).toBe(false);
});

test("a bot renamed elsewhere: its page, its list and the sidebar say the name of the present list, not the one the page was opened with", async () => {
  const w = world();
  w.bots = [{ ...BOT }];
  w.changeStreams = [{ body: "", open: true, parts: [{ delay: 5_000, body: `id: 1\ndata: ${JSON.stringify({ type: "bot", bot: "research" })}\n\n` }] }];
  const app = await launch(w);
  await app.waitFor("id:nav:bot:research");
  await app.press("id:nav:bot:research");
  await app.waitFor("id:settings:research");
  w.bots = [{ ...BOT, name: "Renamed" }];
  await app.clock?.runFor(6_000);
  await app.waitUntil(() => !app.texts().includes("Research"));
  expect(app.texts().filter((text) => text === "Renamed").length).toBeGreaterThanOrEqual(2);
  // Settings from that page, and Back from it, keep the name.
  await app.press("id:settings:research");
  await app.waitFor("id:bot-settings");
  expect(app.accessibility("id:back")?.name).toBe("Back: Renamed");
  await app.press("id:back");
  await app.waitFor("id:settings:research");
  expect(app.texts()).not.toContain("Research");
});

// --- another server while a page is open -----------------------------------------------------------------------------------

const REMOTE_OPTIONS = {
  agents: [{ name: "remote-agent", access: ["plan", "edits", "full"], efforts: ["low"], skills: true, models: ["remote-model"], typed: false }],
  folder: "/Users/p/.operad/bots",
  skills: [{ name: "remote-skill", description: "Only on the other server", path: "/Users/p/.agents/skills/remote-skill" }],
};
const REMOTE_BOT = { id: "remote-bot", name: "Remote bot", agent: "remote-agent", chat: "chat-remote-bot", folder: "/Users/p/.operad/bots/remote-bot", access: "edits", skillPaths: [] as string[] };

/** The other server: its own bots and options, as another computer would answer. */
function otherServer(): World {
  const other = world();
  other.options = REMOTE_OPTIONS;
  other.bots = [{ ...REMOTE_BOT }];
  return other;
}

/** Leaves the page by the server's page and pairs the other server. */
async function pairOther(app: Opened): Promise<void> {
  await app.press("id:nav:server");
  await app.waitFor("id:link");
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=good`);
  await app.press("id:pair-button");
  await app.waitFor("id:nav:bot:remote-bot");
}

test("another server paired while New bot waits for its options: the old answer is dropped and the page reads the new server's", async () => {
  const w = world();
  w.optionsDelay = 8_000;
  const other = otherServer();
  const app = await launch(w, { remote: other });
  await app.waitFor("id:new-bot");
  await app.press("id:new-bot");
  await app.waitFor("id:bot-new");
  expect(app.shows("id:bot-fields")).toBe(false);
  await pairOther(app);
  await app.clock?.runFor(10_000);
  // The old server's options came in after the pairing and show nowhere.
  await app.press("id:new-bot");
  await app.waitFor("id:bot-fields");
  expect(other.optionsReads).toBe(1);
  expect(app.accessibility("id:agent")?.value).toBe("remote-agent");
  await app.press("id:agent");
  expect(app.texts().slice(-1)).toEqual(["remote-agent"]);
  expect(app.texts()).toContain("remote-skill");
  expect(app.texts()).not.toContain("better-colors");
});

test("another server paired while Create waits: the old server's answer opens nothing and lists no bot, and a new bot is made on the new server", async () => {
  const w = world();
  w.make = (body) => ({ status: 201, body: { id: "scout", name: body["name"], agent: "claude", chat: "chat-scout" }, delay: 8_000 });
  const other = otherServer();
  const app = await newBotPage(w, { remote: other });
  await app.type("id:name", "Scout");
  await app.press("id:create");
  expect(w.made).toHaveLength(1);
  await pairOther(app);
  await app.clock?.runFor(10_000);
  expect(app.shows("id:settings:scout")).toBe(false);
  expect(app.shows("id:nav:bot:scout")).toBe(false);
  expect(app.shows("id:bot-new")).toBe(false);
  expect(app.texts()).not.toContain("Scout");
  // The new server has the page it asks for, and Create there is the new server's.
  await app.press("id:new-bot");
  await app.waitFor("id:bot-fields");
  await app.type("id:name", "Other");
  await app.press("id:create");
  await app.waitUntil(() => other.made.length === 1);
  expect(other.made[0]).toMatchObject({ name: "Other", agent: "remote-agent" });
  expect(w.made).toHaveLength(1);
});

test("another server paired while a change of Settings waits: the old answer changes nothing, and Settings of the new server's bot shows that bot", async () => {
  const w = world();
  w.change = (id, body) => ({ body: { ...THE_BOT, id, ...body }, delay: 8_000 });
  const other = otherServer();
  const app = await settingsPage(w, { remote: other });
  await app.press("id:access:full");
  expect(w.changed).toHaveLength(1);
  await pairOther(app);
  await app.clock?.runFor(10_000);
  expect(app.shows("id:bot-settings")).toBe(false);
  expect(app.shows("id:nav:bot:research")).toBe(false);
  expect(other.changed).toEqual([]);
  expect(app.texts()).not.toContain("Research");
  await app.press("id:nav:bot:remote-bot");
  await app.waitFor("id:settings:remote-bot");
  await app.press("id:settings:remote-bot");
  await app.waitFor("id:bot-fields");
  expect(app.value("id:name")).toBe("Remote bot");
  expect(app.accessibility("id:agent")?.value).toBe("remote-agent");
  expect(app.accessibility("id:access:edits")?.checked).toBe("true");
  expect(other.changed).toEqual([]);
});

test("another server paired while Remove waits: the old server's answer does not take the app away from the page it is on", async () => {
  const w = world();
  w.remove = (id) => ({ body: { ...THE_BOT, id }, delay: 8_000 });
  const other = otherServer();
  const app = await settingsPage(w, { remote: other });
  await app.press("id:remove");
  await app.press("id:remove-confirm");
  await app.waitUntil(() => w.removed.length === 1);
  await app.press("id:nav:server");
  await app.waitFor("id:link");
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=good`);
  await app.press("id:pair-button");
  await app.waitFor("id:nav:bot:remote-bot");
  await app.press("id:nav:tasks");
  await app.waitFor("id:nav:tasks");
  await app.clock?.runFor(10_000);
  // The late answer would have gone to the inbox; the page stays the one the person chose.
  expect(app.accessibility("id:nav:tasks")?.selected).toBe(true);
  expect(app.accessibility("id:nav:inbox")?.selected).toBe(false);
  expect(app.shows("id:nav:bot:remote-bot")).toBe(true);
});

for (const theme of THEMES) {
  test(`${theme.scheme}: New bot with a refusal: the field and its line in the error colours, the line above the buttons for a refusal of no field`, async () => {
    const w = world();
    w.make = () => refused('there is already a bot named "Scout"', "name");
    const app = await newBotPage(w, { colorScheme: theme.scheme });
    await app.type("id:name", "Scout");
    await app.press("id:create");
    await app.waitFor("id:problem:name");
    expect(app.viewStyle("id:field:name")?.backgroundColor).toBe(theme.errbg);
    expect(app.spanStyle("text:A bot with this name exists.").color).toBe(theme.err);
    w.make = () => refused("the server cannot write there", undefined, 500);
    await app.press("id:create");
    await app.waitFor("id:form-problem");
    expect(app.spanStyle("text:the server cannot write there").color).toBe(theme.err);
    expect(app.texts()).not.toContain("A bot with this name exists.");
  });
}

test("640px: a refusal under its field, and one above the buttons, fit the window", async () => {
  const w = world();
  w.make = () => refused('there is already a bot named "Scout"', "name");
  const app = await newBotPage(w, { width: 640 });
  await app.type("id:name", "Scout");
  await app.press("id:create");
  await app.waitFor("id:problem:name");
  const line = frame(app, "id:problem:name");
  expect(line.x).toBeGreaterThanOrEqual(0);
  expect(line.x + line.width).toBeLessThanOrEqual(640);
  w.make = () => refused("the server cannot write there and this line is long enough that it has to wrap in a narrow window of 640 pixels", undefined, 500);
  await app.press("id:create");
  await app.waitFor("id:form-problem");
  const form = frame(app, "id:form-problem");
  expect(form.x + form.width).toBeLessThanOrEqual(640);
  expect(form.y + form.height).toBeLessThanOrEqual(frame(app, "id:bot-foot").y);
});

test("keyboard: Settings is reached by Tab in the reading order of its rows, Memory and the tool servers after Skills, Remove last", async () => {
  const w = world();
  const app = await settingsPage(w);
  const ids = [...CONTROLS.filter((id) => id !== "cancel" && id !== "create"), "review-switch", "dreaming-switch", "remove"];
  const seen: string[] = [];
  for (let step = 0; step < 30; step += 1) {
    await app.keyboard.press("Tab");
    seen.push(focusedOf(app, ids) ?? "?");
  }
  const start = seen.indexOf("field:name");
  expect(start).toBeGreaterThanOrEqual(0);
  expect(seen.slice(start, start + 17)).toEqual([
    "field:name",
    "?",
    "?",
    "?",
    "access:edits",
    "?",
    "field:find-skill",
    "skill:better-colors",
    "skill:better-layout",
    "skill:writing",
    // Add a folder…, then after the switches Reflect now, Dream now and Add a tool server…: a button's focus ring is not told apart here.
    "?",
    "review-switch",
    "dreaming-switch",
    "?",
    "?",
    "?",
    "remove",
  ]);
});

// --- the plus of the 72px sidebar, and Create in a narrow window ---------------------------------------------------

test("the plus of the 72px sidebar is ink under the pointer and with the keyboard focus, weak otherwise", async () => {
  const w = world();
  w.bots = [{ ...BOT }];
  const app = await launch(w, { width: 700 });
  await app.waitFor("id:new-bot");
  expect(frame(app, "id:new-bot").width).toBe(40);
  expect(app.shows("id:new-bot:ink")).toBe(false);
  await app.hover("id:new-bot");
  expect(app.shows("id:new-bot:ink")).toBe(true);
  await app.hover("id:nav:tasks");
  expect(app.shows("id:new-bot:ink")).toBe(false);
  for (let stop = 0; stop < 12 && !app.shows("id:new-bot:ink"); stop += 1) await app.keyboard.press("tab");
  expect(app.shows("id:new-bot:ink")).toBe(true);
  await app.keyboard.press("tab");
  expect(app.shows("id:new-bot:ink")).toBe(false);
});

test("640px: Create opens the new bot's chat, not its list of tasks, with its name to open the list", async () => {
  const w = world();
  const app = await newBotPage(w, { width: 640 });
  await app.type("id:name", "Scout");
  await app.press("id:create");
  await app.waitFor("id:draft");
  expect(app.shows("id:bot-new")).toBe(false);
  expect(app.shows("id:open-owner:scout")).toBe(false);
  expect(app.texts()).toContain("Scout");
  expect(app.shows("id:back")).toBe(false);
  expect(app.shows("id:bot-name")).toBe(true);
});

// The text of a row of a choice's menu is centred in its row, measured: every row, both languages, every text size.
for (const [name, languages] of [["English", undefined], ["Chinese", ["zh-Hans"]]] as const) {
  for (const scale of [90, 100, 110, 125]) {
    test(`${name} at ${scale}%: the text of every row of the Model menu is centred in its row`, async () => {
      const w = world();
      w.files.set(SETTINGS, JSON.stringify({ askedService: true, scale }));
      const app = await launch(w, languages === undefined ? {} : { languages: [...languages] });
      await app.waitFor("id:new-bot");
      await app.press("id:new-bot");
      await app.press("id:model");
      const rows = app.count("role:option");
      expect(rows).toBe(3);
      const titles = app.texts().slice(-rows);
      for (let at = 0; at < rows; at += 1) {
        const row = frame(app, `role:option >> nth=${at}`);
        const title = titles[at] ?? "";
        const text = frame(app, `text:${title} >> nth=${app.count(`text:${title}`) - 1}`);
        expect(text.height).toBeLessThan(row.height);
        expect(Math.abs(text.y + text.height / 2 - (row.y + row.height / 2))).toBeLessThanOrEqual(0.5);
      }
    });
  }
}

const LONG = Array.from({ length: 300 }, (_, at) => `provider/model-${String(at).padStart(3, "0")}`);

test("a long list of models scrolls inside the list at a fixed greatest height, the keys move in it, and the chosen model is in view when it opens", async () => {
  const w = world();
  w.options = { ...OPTIONS, agents: [...OPTIONS.agents, { name: "long", access: ["plan", "edits", "full"], efforts: [], skills: true, models: LONG, typed: false }] };
  w.bots = [{ ...BOT, agent: "long", model: "provider/model-250" }];
  const app = await launch(w);
  await app.waitFor("id:nav:bot:research");
  await app.press("id:nav:bot:research");
  await app.waitFor("id:settings:research");
  await app.press("id:settings:research");
  await app.waitFor("id:bot-fields");
  await app.press("id:model");
  const rows = app.texts().filter((text) => text.startsWith("provider/")).slice(1);
  // Only the rows near the view are made, and those in view stand within the greatest height of 320px.
  expect(rows.length).toBeLessThan(60);
  const inView = rows.filter((row) => row !== "provider/model-250" && frame(app, `text:${row}`).clipped !== true);
  expect(inView).toContain("provider/model-249");
  expect(inView).not.toContain("provider/model-000");
  const top = frame(app, `text:${inView[0] ?? ""}`);
  const bottom = frame(app, `text:${inView[inView.length - 1] ?? ""}`);
  expect(bottom.y + bottom.height - top.y).toBeLessThanOrEqual(320);
  await app.keyboard.press("end");
  expect(app.shows("text:provider/model-299")).toBe(true);
  await app.keyboard.press("return");
  await app.waitUntil(() => w.changed.length === 1);
  expect(w.changed[0]).toEqual({ id: "research", body: { model: "provider/model-299" } });
});

// --- the tool servers -------------------------------------------------------

const SECRET_VALUE = "abc123456";
const FILES_SERVER = { name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], envNames: ["API_KEY"] };

/** The server's answer to a change of the tool servers: the whole list, or the pasted ones after it; a secret keeps its name only. */
function serversChange(w: World): (id: string, body: Record<string, unknown>) => StubResponse {
  return (id, body) => {
    const found = w.bots.find((bot) => bot["id"] === id) ?? {};
    const held = (found["mcpServers"] ?? []) as Record<string, unknown>[];
    let next: Record<string, unknown>[];
    if (typeof body["addServersText"] === "string") {
      const parsed = JSON.parse(body["addServersText"]) as { mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> };
      next = [
        ...held,
        ...Object.entries(parsed.mcpServers).map(([name, entry]) => ({ name, command: entry.command, args: entry.args ?? [], envNames: Object.keys(entry.env ?? {}) })),
      ];
    } else {
      next = ((body["servers"] ?? []) as { name: string; command: string; args?: string[]; env?: { name: string }[]; off?: boolean }[]).map((server) => ({
        name: server.name,
        command: server.command,
        args: server.args ?? [],
        envNames: (server.env ?? []).map((item) => item.name),
        ...(server.off === true ? { off: true } : {}),
      }));
    }
    const bot = { ...found, mcpServers: next };
    w.bots = w.bots.map((one) => (one["id"] === id ? bot : one));
    return { body: bot };
  };
}

/** Settings of the bot Research, which has the server files. */
async function serversPage(w: World): Promise<Opened> {
  w.change = serversChange(w);
  const app = await launch(w);
  await app.waitFor("id:nav:bot:research");
  await app.press("id:nav:bot:research");
  await app.waitFor("id:settings:research");
  await app.press("id:settings:research");
  await app.waitFor("id:section:servers");
  return app;
}

function withFiles(): World {
  const w = world();
  w.bots = [{ ...THE_BOT, mcpServers: [FILES_SERVER] }];
  return w;
}

test("Settings: Tool servers stand between Skills and Remove, each row with its name, its command and the names of its secrets", async () => {
  const w = withFiles();
  const app = await serversPage(w);
  await app.waitFor("id:server:files");
  expect(app.shows("id:section:servers >> text:Tool servers")).toBe(true);
  expect(frame(app, "id:section:skills").y).toBeLessThan(frame(app, "id:section:servers").y);
  expect(frame(app, "id:section:servers").y).toBeLessThan(frame(app, "id:section:remove").y);
  expect(app.shows("id:server:files >> text:files")).toBe(true);
  expect(app.shows("id:server:files >> text:npx -y @scope/files@1.2.3")).toBe(true);
  expect(app.shows("id:server:files >> text:API_KEY")).toBe(true);
  expect(app.accessibility("id:server-switch:files")).toMatchObject({ role: "switch", label: "files", checked: "true" });
  expect(app.accessibility("id:server-remove:files")?.label).toBe("Remove files");
});

test("Settings: a bot with no tool server says so, in Chinese too", async () => {
  const w = world();
  const app = await settingsPage(w, { languages: ["zh-Hans"] });
  await app.waitFor("id:section:servers");
  expect(app.shows("id:section:servers >> text:工具服务")).toBe(true);
  expect(app.shows("id:servers-empty")).toBe(true);
  expect(app.shows("id:add-server >> text:添加工具服务…")).toBe(true);
});

test("Settings: the switch turns a server off and on, each time with the whole list and its secret by name only", async () => {
  const w = withFiles();
  const app = await serversPage(w);
  await app.waitFor("id:server-switch:files");
  await app.press("id:server-switch:files");
  await app.waitUntil(() => w.changed.length === 1);
  expect(w.changed[0]).toEqual({
    id: "research",
    body: { servers: [{ name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], env: [{ name: "API_KEY" }], off: true }] },
  });
  await app.waitUntil(() => app.accessibility("id:server-switch:files")?.checked === "false");
  await app.press("id:server-switch:files");
  await app.waitUntil(() => w.changed.length === 2);
  expect(w.changed[1]?.body).toEqual({ servers: [{ name: "files", command: "npx", args: ["-y", "@scope/files@1.2.3"], env: [{ name: "API_KEY" }] }] });
  await app.waitUntil(() => app.accessibility("id:server-switch:files")?.checked === "true");
});

test("Settings: Remove takes a server out of the list", async () => {
  const w = withFiles();
  const app = await serversPage(w);
  await app.waitFor("id:server-remove:files");
  await app.press("id:server-remove:files");
  await app.waitUntil(() => w.changed.length === 1);
  expect(w.changed[0]?.body).toEqual({ servers: [] });
  await app.waitFor("id:servers-empty");
  expect(app.shows("id:server:files")).toBe(false);
});

test("Add a tool server…: a name and a command line with a secret are added, the field closes, and the secret is never shown", async () => {
  const w = withFiles();
  const app = await serversPage(w);
  await app.press("id:add-server");
  await app.waitFor("id:server-name");
  expect(app.accessibility("id:server-confirm")?.disabled).toBe(true);
  await app.type("id:server-name", "notes");
  await app.type("id:server-command", `NOTES_KEY=${SECRET_VALUE} uvx notes-server==0.4.1`);
  await app.press("id:server-confirm");
  await app.waitUntil(() => w.changed.length === 1);
  expect(w.changed[0]?.body).toEqual({
    addServersText: JSON.stringify({ mcpServers: { notes: { command: "uvx", args: ["notes-server==0.4.1"], env: { NOTES_KEY: SECRET_VALUE } } } }),
  });
  await app.waitFor("id:server:notes");
  expect(app.shows("id:server-add")).toBe(false);
  expect(app.shows("id:server:notes >> text:NOTES_KEY")).toBe(true);
  expect(app.texts().some((text) => text.includes(SECRET_VALUE))).toBe(false);
});

test("Add a tool server…: pasted mcpServers JSON needs no name and is sent as it is; a refusal stands under the servers and the text stays", async () => {
  const w = withFiles();
  const app = await serversPage(w);
  await app.waitFor("id:server:files");
  const line = 'server "web" is at a web address: that is not supported, give a command that runs on this computer';
  w.change = () => refused(line, "mcpServers");
  await app.press("id:add-server");
  await app.waitFor("id:server-command");
  const pasted = `{"mcpServers": {"web": {"url": "https://example.com/mcp"}}}`;
  await app.type("id:server-command", pasted);
  await app.waitUntil(() => !app.shows("id:server-name"));
  await app.submit("id:server-command");
  await app.waitFor("id:problem:servers");
  expect(w.changed.at(-1)?.body).toEqual({ addServersText: pasted });
  expect(app.texts()).toContain(line);
  expect(app.value("id:server-command")).toBe(pasted);
  expect(app.accessibility("id:server-switch:files")?.description).toBe(line);
  await app.press("id:server-cancel");
  expect(app.shows("id:server-add")).toBe(false);
  expect(app.shows("id:add-server")).toBe(true);
});

for (const language of ["en-US", "zh-CN"] as const) {
  test(`${language}: the Agent select has its agent's mark before the name, and its open list one before each, and the pill's follows the choice`, async () => {
    const app = await newBotPage(world(), { languages: [language] });
    await app.waitFor("id:agent >> id:agent-mark:claude");
    const mark = frame(app, "id:agent >> id:agent-mark:claude");
    expect([mark.width, mark.height]).toEqual([14, 14]);
    expect(frame(app, "id:agent >> text:claude").x - mark.x).toBe(14 + 8);
    await app.press("id:agent");
    for (const agent of ["claude", "codex", "pi"]) expect(app.shows(`id:choice:${agent} >> id:agent-mark:${agent}`)).toBe(true);
    await app.press("text:codex >> nth=0");
    await app.waitFor("id:agent >> id:agent-mark:codex");
    expect(app.shows("id:agent >> id:agent-mark:claude")).toBe(false);
  });
}
