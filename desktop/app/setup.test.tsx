// `nsh test`: the first run's page (Get started) and the section Agents of
// Settings, in the app. The server is stubbed route by route; the app's clock is
// manual: a wait moves it, no test waits in real time.
import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";
import { bot } from "../test/fixtures";
import { FIRST_PAGE_LIMIT_MS } from "../src/logic/keeprunning";

const HOME = "/Users/p";
const SETTINGS = `${HOME}/Library/Application Support/operad-desktop/desktop.json`;
const SERVE = `${HOME}/.operad/serve.json`;
const LOCAL = "http://127.0.0.1:8766";
const REMOTE = "http://10.0.0.5:8766";

const INSTALL = (name: string): string => `curl -fsSL https://example.test/${name}.sh | sh`;

type State = "logged-in" | "needs-login" | "not-installed" | "checking" | "unknown";

/** An agent as the server answers it; without a state it is an older server's. */
function agent(name: string, state?: State) {
  return {
    name,
    sessions: 1,
    wallTimeSecs: 3600,
    stallSecs: 600,
    usage: [],
    ...(state === undefined
      ? {}
      : { state, installed: state !== "not-installed", loginCommand: `${name} login`, installCommand: INSTALL(name), installUrl: "https://example.test" }),
  };
}

const READY = [agent("claude", "logged-in"), agent("pi", "needs-login"), agent("codex", "needs-login"), agent("grok", "not-installed"), agent("agy", "checking")];
const NONE = [agent("claude", "not-installed"), agent("codex", "not-installed"), agent("pi", "needs-login")];

interface World {
  readonly files: Map<string, string>;
  agents: unknown[];
  git: { installed: boolean; installCommand?: string };
  /** The read of the agents fails with this status. */
  agentsStatus?: number;
  /** How long the read of the agents takes, on the app's clock. */
  agentsDelay?: number;
  agentReads: number;
  bots: unknown[];
  projects: unknown[];
  /** The stream of the agents' changes. */
  watch: StubResponse;
  /** The bodies sent to start a terminal, and what was made. */
  readonly started: string[];
  terminals: Record<string, unknown>[];
}

function world(agents: unknown[] = READY): World {
  return {
    files: new Map([
      [SERVE, JSON.stringify({ url: LOCAL })],
      [SETTINGS, JSON.stringify({ askedService: true })],
    ]),
    agents,
    git: { installed: true },
    agentReads: 0,
    bots: [],
    projects: [],
    watch: { body: "", open: true },
    started: [],
    terminals: [],
  };
}

function routes(w: World, origin: string): Record<string, (request: StubRequest) => StubResponse> {
  return {
    [`GET ${origin}/v1/projects`]: () => ({ body: { projects: w.projects } }),
    [`GET ${origin}/v1/bots`]: () => ({ body: { bots: w.bots } }),
    [`GET ${origin}/v1/bots/options`]: () => ({ body: { agents: [], folder: `${HOME}/.operad/bots`, skills: [] } }),
    [`GET ${origin}/v1/inbox`]: () => ({ body: { items: [] } }),
    [`GET ${origin}/v1/tasks*`]: () => ({ body: { tasks: [] } }),
    [`GET ${origin}/v1/events`]: () => ({ body: "", open: true }),
    [`GET ${origin}/v1/settings/agents/watch`]: () => w.watch,
    [`GET ${origin}/v1/settings/agents/usage`]: () => ({ body: { usage: [] } }),
    [`GET ${origin}/v1/settings/agents`]: () => {
      w.agentReads += 1;
      const delay = w.agentsDelay ?? 0;
      return w.agentsStatus === undefined ? { delay, body: { agents: w.agents, git: w.git } } : { status: w.agentsStatus, delay, body: { message: "no" } };
    },
    [`GET ${origin}/v1/terminals`]: () => ({ body: { terminals: w.terminals } }),
    [`POST ${origin}/v1/terminals`]: (request) => {
      w.started.push(request.body ?? "");
      const made = { id: "x1", folder: HOME, command: (JSON.parse(request.body ?? "{}") as { command: string }).command, cols: 80, rows: 24, state: "running", startedAt: 2 };
      w.terminals = [{ ...made, id: "x0", command: "", startedAt: 1 }, made];
      return { status: 201, body: made };
    },
    [`GET ${origin}/v1/terminals/*/events`]: () => ({ body: "", open: true }),
    [`POST ${origin}/v1/terminals/*`]: () => ({ body: {} }),
  };
}

interface Launch {
  /** Routes that stand in place of the world's own. */
  readonly network?: Record<string, (request: StubRequest) => StubResponse>;
  readonly width?: number;
  readonly colorScheme?: "light" | "dark";
  readonly languages?: string[];
}

async function launch(w: World, options: Launch = {}) {
  return await open("./App.tsx", {
    platform: "macos",
    width: options.width ?? 1280,
    height: 900,
    colorScheme: options.colorScheme ?? "light",
    clock: {},
    ...(options.languages === undefined ? {} : { localeSettings: { languages: options.languages } }),
    network: { ...routes(w, LOCAL), ...routes(w, REMOTE), ...options.network },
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
        "Keychain.get": () => "t-local",
        "Keychain.set": () => undefined,
        "Keychain.delete": () => undefined,
      },
      "nsh/desktop": { "Tray.set": () => undefined, "Menu.popup": () => Promise.resolve() },
    },
  });
}

type Opened = Awaited<ReturnType<typeof launch>>;

async function shown(w: World, options: Launch = {}) {
  const app = await launch(w, options);
  await app.waitFor("id:setup");
  return app;
}

const settings = (w: World): Record<string, unknown> => JSON.parse(w.files.get(SETTINGS) ?? "{}") as Record<string, unknown>;

/** The control the keyboard stands on: the one with the ring in the `now` colour. */
const focused = (app: Opened, ids: readonly string[]): string | undefined =>
  ids.find((id) => (app.viewStyle(`id:${id}`)?.boxShadow ?? []).some((shadow) => shadow.color.startsWith("#35569e")));

/** Waits until the app has read what it needs to decide, and shows that no page came. */
async function staysAway(app: Opened) {
  await app.waitFor("id:nav:inbox");
  await app.wait(1_000);
  expect(app.shows("id:setup")).toBe(false);
}

test("one agent is ready: a row for each in the boards' order, with what each needs, and the first bot's card", async () => {
  const app = await shown(world());
  const texts = app.texts();
  const at = (word: string): number => texts.indexOf(word);
  expect(["Claude", "Codex", "pi", "Grok", "Antigravity"].map(at)).toEqual(["Claude", "Codex", "pi", "Grok", "Antigravity"].map(at).sort((a, b) => a - b));
  for (const word of ["Get started", "Skip", "operad uses each agent's own login. It keeps no password and no key.", "Logged in", "Comes with operad", "Not installed", "Checking", "Run this in Terminal, then come back.", "A bot is a chat with an agent that keeps its memory.", "Then ask the bot to add a project: give it the folder."]) {
    expect(texts).toContain(word);
  }
  expect(app.shows("id:agent:codex:log-in")).toBe(true);
  expect(app.shows("id:agent:pi:log-in")).toBe(true);
  expect(app.shows("id:agent:claude:log-in")).toBe(false);
  // Not installed: a command to copy, and no button that runs it.
  expect(app.shows("id:agent:grok:run:copy")).toBe(true);
  expect(app.shows("id:agent:grok:log-in")).toBe(false);
  expect(app.shows("id:setup-git")).toBe(false);
  expect(app.shows("id:setup-bot")).toBe(true);
  expect(app.shows("id:setup-new-bot")).toBe(false);
  expect(app.layout("id:setup-column")?.width).toBe(640);
  expect(app.shows("id:sidebar")).toBe(true);
});

test("no agent is logged in and git is missing: New bot cannot be pressed and says why, and git has its command", async () => {
  const w = world(NONE);
  w.git = { installed: false, installCommand: "xcode-select --install" };
  const app = await shown(w);
  expect(app.texts()).toContain("Log in to one agent first.");
  expect(app.texts()).toContain("git is not installed on this computer.");
  expect(app.texts()).toContain("macOS offers to install its command line tools when you run this.");
  expect(app.enabled("id:setup-new-bot")).toBe(false);
  await app.press("id:setup-git:run:copy");
  expect(app.clipboard()).toBe("xcode-select --install");
  await app.press("id:agent:claude:run:copy");
  expect(app.clipboard()).toBe(INSTALL("claude"));
  expect(w.started).toEqual([]);
});

test("an agent whose state cannot be told has no state word, has Log in and counts as usable", async () => {
  const app = await shown(world([agent("claude", "unknown")]));
  expect(app.enabled("id:setup-new-bot")).toBe(true);
  expect(app.shows("id:agent:claude:state")).toBe(false);
  expect(app.shows("id:agent:claude:log-in")).toBe(true);
});

test("radian is not asked for on the page, not counted, and stands in Settings when the server lists it", async () => {
  const w = world([agent("claude", "needs-login"), agent("radian", "unknown")]);
  const app = await shown(w);
  expect(app.shows("id:agent:radian")).toBe(false);
  expect(app.texts().join("\n")).not.toContain("radian");
  expect(app.enabled("id:setup-new-bot")).toBe(false);
  await app.press("id:nav:settings");
  await app.press("id:section:agents:item");
  await app.waitFor("id:agent:radian");
});

test("Log in runs the agent's own command on the Terminal page, and the row changes when the login is done", async () => {
  const w = world();
  const app = await shown(w);
  await app.press("id:agent:codex:log-in");
  await app.waitFor("id:tab:x1");
  expect(w.started.map((body) => (JSON.parse(body) as { command: string }).command)).toEqual(["codex login"]);
  // The terminal of the login is the one on the screen, not an older one.
  await app.waitFor("id:screen:x1");
  w.agents = [agent("codex", "needs-login")];
  w.watch = { body: "", open: true, parts: [{ delay: 100, body: `data: ${JSON.stringify({ type: "agents" })}\n\n` }] };
  await app.press("id:nav:inbox");
  await app.waitFor("id:agent:codex:log-in");
  expect(app.enabled("id:setup-new-bot")).toBe(false);
  w.agents = [agent("codex", "logged-in")];
  await app.wait(100);
  await app.waitFor("id:setup-create");
  expect(app.shows("id:agent:codex:log-in")).toBe(false);
  expect(app.texts()).toContain("Logged in");
});

const PI_LOGIN = "/a/bun /a/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js auth login anthropic";
const OWN_PI = [{ ...agent("pi", "needs-login"), loginCommand: PI_LOGIN }];

test("the login of operad's own pi is shown short under its name and on its tab, and runs whole", async () => {
  const w = world(OWN_PI);
  const app = await shown(w);
  expect(app.texts()).toContain("pi auth login anthropic");
  expect(app.texts().join("\n")).not.toContain("pi-coding-agent");
  await app.press("id:agent:pi:log-in");
  await app.waitFor("id:tab:x1");
  expect(w.started.map((body) => (JSON.parse(body) as { command: string }).command)).toEqual([PI_LOGIN]);
  expect(app.texts()).toContain("pi auth login anthropic · Home folder");
  expect(app.texts().join("\n")).not.toContain("pi-coding-agent");
});

test("a command the person copies to run themselves stays whole", async () => {
  const w = world(OWN_PI);
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, address: REMOTE }));
  const app = await shown(w);
  await app.press("id:agent:pi:run:copy");
  expect(app.clipboard()).toBe(PI_LOGIN);
});

test("on a computer connected to a server elsewhere there is no Log in: the command is copied and run there", async () => {
  const w = world();
  w.files.set(SETTINGS, JSON.stringify({ askedService: true, address: REMOTE }));
  const app = await shown(w);
  expect(app.shows("id:agent:codex:log-in")).toBe(false);
  await app.press("id:agent:codex:run:copy");
  expect(app.clipboard()).toBe("codex login");
  expect(app.texts()).toContain("Run this in Terminal, then come back.");
});

test("a switch of servers: a read of the server before that is answered afterwards leaves the new server's rows", async () => {
  const w = world([agent("claude", "needs-login")]);
  const late = JSON.stringify({ agents: [agent("claude", "logged-in")], git: w.git });
  let reads = 0;
  let remoteBots = 0;
  const app = await launch(w, {
    network: {
      [`GET ${LOCAL}/v1/settings/agents`]: () => {
        reads += 1;
        return { body: "", parts: [{ delay: 5_000, body: late }] };
      },
      [`GET ${REMOTE}/v1/bots`]: () => {
        remoteBots += 1;
        return { body: { bots: w.bots } };
      },
    },
  });
  await app.waitFor("id:nav:server");
  await app.waitUntil(() => reads > 0);
  await app.press("id:nav:server");
  await app.waitFor("id:link");
  await app.type("id:link", `operad://pair?url=${encodeURIComponent(REMOTE)}&token=good`);
  await app.press("id:pair-button");
  await app.waitUntil(() => settings(w)["address"] === REMOTE && remoteBots > 0);
  await app.press("id:nav:inbox");
  await app.waitFor("id:agent:claude:state");
  expect(app.texts()).toContain("Needs login");
  await app.clock?.runFor(5_000);
  expect(app.texts()).toContain("Needs login");
  expect(app.texts()).not.toContain("Logged in");
});

test("Skip ends the page for good on this server, and keeps the other keys", async () => {
  const w = world();
  const app = await shown(w);
  await app.press("id:setup-skip");
  await app.waitUntil(() => !app.shows("id:setup"));
  await app.waitUntil(() => settings(w)["setupDone"] !== undefined);
  expect(settings(w)).toEqual({ askedService: true, setupDone: ["local"] });
  await staysAway(await launch(w));
});

test("one press of Create makes the first bot on the agent that is logged in and opens its chat; a refusal stands in the card", async () => {
  const w = world([agent("claude", "needs-login"), agent("codex", "logged-in")]);
  const made = { id: "bot-1a2b3c", name: "Assistant", agent: "codex", chat: "bot-bot-1a2b3c" };
  const sent: string[] = [];
  const option = (name: string) => ({ name, access: ["edits"], efforts: [], skills: true, models: [], typed: true });
  const app = await shown(w, {
    network: {
      // The server tells of the new bot before it answers Create: the page with the card is gone by then.
      [`GET ${LOCAL}/v1/events`]: () => ({ body: "", open: true, parts: [{ delay: 30_000, body: `id: 1\ndata: ${JSON.stringify({ type: "bot", bot: made.id })}\n\n` }] }),
      [`GET ${LOCAL}/v1/bots/options`]: () => ({
        body: { agents: [option("claude"), option("codex")], folder: `${HOME}/.operad/bots`, skills: [{ name: "start-project", description: "Start", path: "/srv/skills/start-project", newBots: true }] },
      }),
      [`POST ${LOCAL}/v1/bots`]: (request) => {
        sent.push(request.body ?? "");
        if (sent.length === 1) return { status: 409, body: { message: "there is already a bot named Assistant", field: "name" } };
        w.bots = [made];
        return { status: 201, delay: 60_000, body: made };
      },
    },
  });
  await app.waitUntil(() => app.enabled("id:setup-create"));
  expect(app.value("id:setup-name")).toBe("Assistant");
  expect(app.shows("id:setup-agent >> text:codex")).toBe(true);
  await app.press("id:setup-create");
  await app.waitFor("id:setup-bot >> text:A bot with this name exists.");
  expect(app.accessibility("id:setup-name")?.description).toBe("A bot with this name exists.");
  await app.press("id:setup-create");
  await app.clock?.runFor(30_000);
  await app.waitFor("id:setup", { state: "gone" });
  expect(app.shows("id:bot-chat:bot-1a2b3c")).toBe(false);
  await app.clock?.runFor(60_000);
  await app.waitFor("id:bot-chat:bot-1a2b3c");
  expect(sent.map((body) => JSON.parse(body) as unknown)).toEqual(sent.map(() => ({ name: "Assistant", agent: "codex", access: "edits", skillPaths: ["/srv/skills/start-project"] })));
  await app.waitUntil(() => settings(w)["setupDone"] !== undefined);
});

test("in Chinese the first bot's card holds 助手, and Create sends that name", async () => {
  const w = world([agent("claude", "logged-in")]);
  const made = { id: "bot-1a2b3c", name: "助手", agent: "claude", chat: "bot-bot-1a2b3c" };
  const sent: string[] = [];
  const app = await shown(w, {
    languages: ["zh-Hans-CN"],
    network: {
      [`GET ${LOCAL}/v1/bots/options`]: () => ({ body: { agents: [{ name: "claude", access: ["edits"], efforts: [], skills: true, models: [], typed: true }], folder: `${HOME}/.operad/bots`, skills: [] } }),
      [`POST ${LOCAL}/v1/bots`]: (request) => {
        sent.push(request.body ?? "");
        w.bots = [made];
        return { status: 201, body: made };
      },
    },
  });
  await app.waitUntil(() => app.enabled("id:setup-create"));
  for (const word of ["新建 Bot", "名称", "Agent", "新建"]) expect(app.shows(`id:setup-bot >> text:${word}`)).toBe(true);
  expect(app.value("id:setup-name")).toBe("助手");
  await app.press("id:setup-create");
  await app.waitFor("id:bot-chat:bot-1a2b3c");
  expect(sent.map((body) => (JSON.parse(body) as { name: string }).name)).toEqual(["助手"]);
});

test("an agent that logs in above the first while the card shows becomes the card's agent, and the typed name stays", async () => {
  const w = world([agent("claude", "needs-login"), agent("codex", "logged-in")]);
  const made = { id: "bot-1a2b3c", name: "Scout", agent: "claude", chat: "bot-bot-1a2b3c" };
  const sent: string[] = [];
  const option = (name: string, access: readonly string[]) => ({ name, access, efforts: [], skills: true, models: [], typed: true });
  w.watch = { body: "", open: true, parts: [{ delay: 10_000, body: `data: ${JSON.stringify({ type: "agents" })}\n\n` }] };
  const app = await shown(w, {
    network: {
      [`GET ${LOCAL}/v1/bots/options`]: () => ({
        body: { agents: [option("claude", ["plan", "edits", "full"]), option("codex", ["full"])], folder: `${HOME}/.operad/bots`, skills: [] },
      }),
      [`POST ${LOCAL}/v1/bots`]: (request) => {
        sent.push(request.body ?? "");
        w.bots = [made];
        return { status: 201, body: made };
      },
    },
  });
  await app.waitFor("id:setup-agent >> text:codex");
  await app.clear("id:setup-name");
  await app.type("id:setup-name", "Scout");
  w.agents = [agent("claude", "logged-in"), agent("codex", "logged-in")];
  await app.clock?.runFor(10_000);
  await app.waitFor("id:setup-agent >> text:claude");
  expect(app.value("id:setup-name")).toBe("Scout");
  await app.press("id:setup-create");
  await app.waitFor("id:bot-chat:bot-1a2b3c");
  expect((JSON.parse(sent[0] ?? "{}") as { access?: string }).access).toBe("edits");
});

test("New bot opens the New bot page, and a first bot ends the page for good", async () => {
  const w = world([agent("claude", "unknown")]);
  const app = await shown(w);
  await app.press("id:setup-new-bot");
  await app.waitFor("id:create");
  w.bots = [bot()];
  await staysAway(await launch(w));
  await app.waitUntil(() => settings(w)["setupDone"] !== undefined);
  // The bot removed again: the page stays away.
  w.bots = [];
  await staysAway(await launch(w));
});

test("a home that has a project never shows the page, and its agents are not read", async () => {
  const w = world();
  w.projects = [{ id: "p1", name: "Alpha", chat: "chat-p1", queues: ["default"], defaultQueue: "default", doneBy: "accept" }];
  await staysAway(await launch(w));
  expect(w.agentReads).toBe(0);
});

test("an older server, and a read that fails, leave the inbox; an older one has no section Agents", async () => {
  const old = world([agent("claude"), agent("codex")]);
  const app = await launch(old);
  await staysAway(app);
  await app.press("id:nav:settings");
  await app.waitFor("id:section:theme:item");
  expect(app.shows("id:section:agents:item")).toBe(false);

  const failing = world();
  failing.agentsStatus = 500;
  await staysAway(await launch(failing));
});

/** Tabs from the page's start to Skip, the one button of the page with no shadow of its own to hide the ring from this. */
async function tabToSkip(app: Opened) {
  for (let step = 0; step < 40 && focused(app, ["setup-skip"]) === undefined; step += 1) await app.keyboard.press("Tab");
  expect(focused(app, ["setup-skip"])).toBe("setup-skip");
}

test("the keyboard goes from Skip to each Log in, Copy and the bot's name in turn, and a screen reader hears which agent each is for", async () => {
  const app = await shown(world());
  expect(app.accessibility("id:agent:codex:log-in")?.label).toBe("Log in Codex");
  expect(app.accessibility("id:agent:grok:run:copy")?.label).toBe(`Copy ${INSTALL("grok")}`);
  await tabToSkip(app);
  // Codex, pi, then Grok's Copy.
  for (let step = 0; step < 3; step += 1) await app.keyboard.press("Tab");
  await app.keyboard.press("Enter");
  expect(app.clipboard()).toBe(INSTALL("grok"));
  await app.keyboard.press("Tab");
  await app.keyboard.press("x");
  expect(app.value("id:setup-name")).toContain("x");

  const second = world();
  const other = await shown(second);
  await tabToSkip(other);
  await other.keyboard.press("Tab");
  await other.keyboard.press("Enter");
  await other.waitFor("id:screen:x1");
  expect(second.started.map((body) => (JSON.parse(body) as { command: string }).command)).toEqual(["codex login"]);
});

test("in Chinese, dark and narrow the page has its words, and a row's state stands under its name", async () => {
  const w = world(NONE);
  w.git = { installed: false, installCommand: "xcode-select --install" };
  const app = await shown(w, { languages: ["zh-Hans-CN"], colorScheme: "dark", width: 640 });
  for (const word of ["开始使用", "跳过", "operad 用的是各个 Agent 自己的登录，不保存密码，也不保存 key。", "Agent", "未安装", "需要登录", "随 operad 自带", "在终端里运行这条命令，然后回到这里。", "这台电脑没有安装 git。", "运行这条命令时，macOS 会提示安装命令行工具。", "请先登录一个 Agent。", "然后让 Bot 添加一个项目：把文件夹告诉它。"]) {
    expect(app.texts()).toContain(word);
  }
  const state = app.layout("id:agent:claude:state");
  const copy = app.layout("id:agent:claude:run:copy");
  expect(state !== null && copy !== null && state.y > copy.y).toBe(true);
});

test("Settings has the section Agents with the same card, and Log in from it opens the Terminal page", async () => {
  const w = world();
  w.bots = [bot()];
  const app = await launch(w);
  await app.waitFor("id:nav:settings");
  await app.press("id:nav:settings");
  await app.waitFor("id:section:agents:item");
  await app.press("id:section:agents:item");
  await app.waitFor("id:agent-card");
  expect(app.texts()).toContain("operad uses each agent's own login. It keeps no password and no key.");
  await app.press("id:agent:codex:log-in");
  await app.waitFor("id:screen:x1");
});

// A home the app was never opened on: it asks first, and after the yes stays until Get started can be shown.
for (const read of [
  { what: "the agents are read", status: undefined, delay: 2_000, setup: true },
  { what: "the limit, when the agents cannot be read", status: 500, delay: 0, setup: false },
]) {
  test(`after Yes on the first open the dialog stays until ${read.what}`, async () => {
    const w = world();
    w.files.delete(SETTINGS);
    w.files.delete(SERVE);
    w.agentsDelay = read.delay;
    if (read.status !== undefined) w.agentsStatus = read.status;
    const app = await launch(w);
    await app.press("id:keep-yes");
    // The install has answered; the server it started is written now.
    w.files.set(SERVE, JSON.stringify({ url: LOCAL }));
    await app.wait(50);
    await app.waitFor("id:nav:inbox");
    // Connected, and still busy shortly before what ends it.
    await app.wait((read.setup ? read.delay : FIRST_PAGE_LIMIT_MS) - 1_000);
    expect(app.shows("id:keep-dot")).toBe(true);
    await app.waitUntil(() => !app.shows("id:keep-running"));
    expect(app.shows("id:setup")).toBe(read.setup);
  });
}
