// Headless tests of the measures of the phone (`nsh test phonelook.test.tsx`), 261220-x8zf: where the menu of the three
// dots stands, the left edges of Settings, Log out, the text size (its steps, what is kept, no text wider than its box
// at 150 %), the id in the row of a task, and the lists that leave a running review out. The server is a stand-in
// (./stand-in.ts) and the keychain a map; positions are measured, not only looked for.
import { expect, open, test, type App } from "nsh/test";
import { swatchNameClass } from "./settings";
import { makeStandIn, routes, SERVER, TOKEN, type StandIn } from "./stand-in";
import { chat, message, task, taskDetail } from "../../desktop/test/fixtures";
import type { TaskDetail } from "../../desktop/src/api/operad-api";

const SERVICE = "io.operad.ios";
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const MINUTE = 60_000;
const WIDTH = 390;
const HEIGHT = 844;
/** The window of an iPhone with its safe area. */
const SAFE = { top: 47, bottom: 34, left: 0, right: 0 };

interface Options {
  readonly theme?: string;
  readonly languages?: string[];
  readonly storage?: Record<string, string>;
  readonly fontScale?: number;
  readonly entry?: "./App.tsx" | "./tab-check.tsx";
  // The phone's tailnet node: off (the default), running, or waiting for a login.
  readonly node?: "running" | "login";
}

function openApp(w: StandIn, options: Options = {}): Promise<App> {
  const keychain = new Map<string, string>([[SERVER, TOKEN]]);
  return open(options.entry ?? "./tab-check.tsx", {
    platform: "ios",
    width: WIDTH,
    height: HEIGHT,
    safeArea: SAFE,
    clock: { time: NOW },
    ...(options.fontScale === undefined ? {} : { fontScale: options.fontScale }),
    storage: { settings: JSON.stringify({ address: SERVER }), ...(options.node === undefined ? {} : { "tailnet.enabled": "1" }), ...(options.theme === undefined ? {} : { theme: options.theme }), ...options.storage },
    network: routes(w),
    ...(options.languages === undefined ? {} : { localeSettings: { languages: options.languages } }),
    modules: {
      "nsh-tailnet": {
        "Tailnet.isLinked": () => true,
        "Tailnet.start": () => ({ proxyUrl: "http://127.0.0.1:49999", secret: "s" }),
        "Tailnet.status": () =>
          options.node === "running"
            ? { backendState: "Running", authUrl: null, tailnet: "example.ts.net", error: null }
            : { backendState: "NeedsLogin", authUrl: "https://login.tailscale.com/a/x", tailnet: null, error: null },
        "Tailnet.stop": () => undefined,
        "Tailnet.logOut": () => undefined,
        "Tailnet.dropSession": () => undefined,
      },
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

// The popup has no testID of its own: it is the view whose frame is the popup's, found by its place.
function popupStyle(app: App, at: Frame): ReturnType<App["viewStyle"]> {
  for (let id = 1; id < 600; id += 1) {
    const frame = app.layout(`view:${id}`);
    if (frame !== null && frame.x === at.x && frame.y === at.y && frame.width === at.width && frame.height === at.height) return app.viewStyle(`view:${id}`);
  }
  return null;
}

function frameOf(app: App, selector: string): { x: number; y: number; width: number; height: number } {
  const found = app.layout(selector);
  if (found === null) throw new Error(`${selector} is not on screen`);
  return found;
}

const detailOf = (id: string, extra: Partial<TaskDetail> = {}): TaskDetail => taskDetail(task(id, { title: `Task ${id}` }), extra);

/** A pending task t1 with its chat, in the Inbox: More has Close in it. */
function pendingTask(w: StandIn): void {
  const summary = task("t1", { title: "Task t1", state: "pending", step: "work", model: "anthropic/sonnet", updatedAt: NOW - MINUTE });
  w.chats["chat-t1"] = chat({
    id: "chat-t1",
    kind: "task",
    owner: "t1",
    task: summary,
    messages: [message("m1", "Do the work", { from: "person", time: NOW - 10 * MINUTE })],
  });
  w.details["t1"] = detailOf("t1", { ...summary, check: { passed: true, current: true }, links: [] });
  w.inbox = () => ({ body: { items: [{ kind: "task", task: summary }] } });
}

// The ground of a popup (`menu`) and the ring of its `pop` shadow, in each theme: the dark ones are a step above `lift`.
const MENU_LOOK: Readonly<Record<string, { readonly ground: string; readonly ring: string }>> = {
  light: { ground: "#ffffffff", ring: "#14141e14" },
  dark: { ground: "#27272dff", ring: "#ffffff1f" },
  paper: { ground: "#fffdf9ff", ring: "#3c281414" },
  "paper-dark": { ground: "#2f2922ff", ring: "#fff0dc1f" },
};

for (const theme of ["light", "dark", "paper", "paper-dark"]) {
  for (const fontScale of [1, 1.25]) {
    test(`the menu of the three dots opens below them, on their right edge, inside the window: ${theme}, text ${fontScale * 100}%`, async () => {
      const w = makeStandIn();
      pendingTask(w);
      const app = await openApp(w, { theme, fontScale, entry: "./App.tsx" });
      await app.waitFor("id:row:task:t1");
      await app.press("id:row:task:t1");
      await app.waitFor("id:more");
      const button = frameOf(app, "id:more");
      await app.press("id:more");
      await app.waitFor("id:more:close");
      const inner = frameOf(app, "id:more-menu");
      // The popup is the wrapper with the 6 of padding around it.
      const menu = { x: inner.x - 6, y: inner.y - 6, width: inner.width + 12, height: inner.height + 12 };
      // Below the button, its right edge on the button's, all of it inside the safe area of the window.
      expect(menu.y).toBeGreaterThanOrEqual(button.y + button.height - 1);
      expect(Math.abs(menu.x + menu.width - (button.x + button.width))).toBeLessThanOrEqual(1);
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(WIDTH);
      expect(menu.y).toBeGreaterThanOrEqual(SAFE.top);
      expect(menu.y + menu.height).toBeLessThanOrEqual(HEIGHT - SAFE.bottom);
      // A row is at least 44 high.
      expect(frameOf(app, "id:more:close").height).toBeGreaterThanOrEqual(44);
      // The popup itself is styled: radius 16 and the pop shadow, so the shadow is not cut inside it.
      const look = popupStyle(app, menu);
      // The popup lies on the `menu` ground, not on `lift`: in the dark themes it is a step above `lift`, and the ring of `pop` is its edge.
      expect(look?.backgroundColor).toBe(MENU_LOOK[theme]?.ground);
      if (theme.endsWith("dark") || theme === "dark") expect(look?.backgroundColor).not.toBe(app.viewStyle("id:task-page")?.backgroundColor);
      expect(look?.cornerRadii).toEqual([16, 16, 16, 16]);
      expect(look?.boxShadow?.length).toBe(2);
      expect(look?.boxShadow?.[0]?.color).toBe(MENU_LOOK[theme]?.ring);
      // A press outside closes it and does nothing else: the Done button under the press is not pressed.
      const outside = await app.press("id:done").then(
        () => "",
        (error: unknown) => /reaches `(view:\d+)`/.exec(String(error))?.[1] ?? "",
      );
      // The press does not reach Done: what is drawn over it takes it, and the menu closes.
      expect(outside).not.toBe("");
      await app.press(outside);
      await app.waitUntil(() => !app.shows("id:more:close"));
      expect(w.posts).toEqual([]);
    });
  }
}

type Frame = { x: number; y: number; width: number; height: number };
interface Node {
  readonly type: string;
  readonly testID?: string | null;
  readonly frame: Frame;
  readonly children: readonly Node[];
}

// Every view of a testID that is on screen, in tree order.
function allOf(app: App, id: string): Frame[] {
  const found: Frame[] = [];
  const walk = (nodes: readonly Node[]): void => {
    for (const node of nodes) {
      if (node.testID === id) found.push(node.frame);
      walk(node.children);
    }
  };
  walk(app.layoutTree() as readonly Node[]);
  return found;
}

async function toSettings(app: App): Promise<void> {
  await app.waitFor("id:inbox");
  await app.press("id:go:settings");
  await app.waitFor("id:settings");
}

const bottom = (frame: Frame): number => frame.y + frame.height;

test("Settings has three left edges: 12 for the wells and the swatches, 20 for the title and the headings, 32 for the text of rows and the caption", async () => {
  const w = makeStandIn();
  const app = await openApp(w);
  await toSettings(app);
  const edges = (selectors: readonly string[]): number[] => selectors.map((selector) => frameOf(app, selector).x);
  expect(edges(["id:well:computer", "id:well:language", "id:themes", "id:theme:light", "id:app-icons", "id:well:fonts", "id:well:tailnet", "id:well:unpair"])).toEqual([12, 12, 12, 12, 12, 12, 12, 12]);
  expect(edges(["id:page-title", "id:heading:computer", "id:heading:language", "id:heading:theme", "id:heading:appIcon", "id:heading:fonts", "id:heading:tailnet"])).toEqual([20, 20, 20, 20, 20, 20, 20]);
  expect(edges(["text:Address", "text:Size", "id:dot:node-stopped", "id:tailnet-caption", "text:Unpair"])).toEqual([32, 32, 32, 32, 32]);
  // A well and the swatches run the same width, 12 from each side.
  expect(frameOf(app, "id:well:computer").width).toBe(WIDTH - 24);
  expect(frameOf(app, "id:themes").width).toBe(WIDTH - 24);
  const last = frameOf(app, "id:theme:paper-dark");
  expect(last.x + last.width).toBe(WIDTH - 12);
});

test("the hairline between two rows starts and ends at the text's edges, 32 from each side", async () => {
  const w = makeStandIn();
  const app = await openApp(w);
  await toSettings(app);
  const lines = allOf(app, "hairline");
  expect(lines.length).toBeGreaterThanOrEqual(2);
  for (const line of lines) {
    expect(line.x).toBe(32);
    expect(line.x + line.width).toBe(WIDTH - 32);
  }
});

test("8 between a heading and what is under it, the same for a well and for the swatches; 28 between groups", async () => {
  const w = makeStandIn();
  const app = await openApp(w);
  await toSettings(app);
  const heading = (name: string): Frame => frameOf(app, `id:heading:${name}`);
  expect(frameOf(app, "id:well:computer").y - bottom(heading("computer"))).toBe(8);
  expect(frameOf(app, "id:well:language").y - bottom(heading("language"))).toBe(8);
  expect(frameOf(app, "id:theme:light").y - bottom(heading("theme"))).toBe(8);
  expect(frameOf(app, "id:app-icons").y - bottom(heading("appIcon"))).toBe(8);
  expect(frameOf(app, "id:well:fonts").y - bottom(heading("fonts"))).toBe(8);
  expect(frameOf(app, "id:well:tailnet").y - bottom(heading("tailnet"))).toBe(8);
  expect(heading("language").y - bottom(frameOf(app, "id:well:computer"))).toBe(28);
  expect(heading("theme").y - bottom(frameOf(app, "id:well:language"))).toBe(28);
  expect(heading("appIcon").y - bottom(frameOf(app, "id:themes"))).toBe(28);
  expect(heading("fonts").y - bottom(frameOf(app, "id:app-icons"))).toBe(28);
  expect(heading("tailnet").y - bottom(frameOf(app, "id:well:fonts"))).toBe(28);
  expect(frameOf(app, "id:well:unpair").y - bottom(frameOf(app, "id:tailnet-caption"))).toBe(28);
});

const frameIsIn = (inner: Frame, outer: Frame): boolean => inner.x >= outer.x - 1 && inner.x + inner.width <= outer.x + outer.width + 1;

// Every text on screen lies inside the box around it and inside the window; none lies over another.
function textProblems(app: App): string[] {
  const problems: string[] = [];
  const texts: { readonly id: string; readonly frame: Frame }[] = [];
  const walk = (nodes: readonly (Node & { readonly hidden?: boolean })[], parent: Frame | undefined): void => {
    for (const node of nodes) {
      if (node.hidden === true) continue;
      if (node.type === "text" && node.frame.width > 0) {
        const name = node.testID ?? `text@${node.frame.x},${node.frame.y}`;
        if (parent !== undefined && !frameIsIn(node.frame, parent)) problems.push(`${name} is wider than its box`);
        if (node.frame.x + node.frame.width > WIDTH + 1) problems.push(`${name} leaves the window`);
        texts.push({ id: name, frame: node.frame });
      }
      walk(node.children, node.frame);
    }
  };
  walk(app.layoutTree() as readonly (Node & { readonly hidden?: boolean })[], undefined);
  for (const [at, one] of texts.entries()) {
    for (const other of texts.slice(at + 1)) {
      const across = Math.min(one.frame.x + one.frame.width, other.frame.x + other.frame.width) - Math.max(one.frame.x, other.frame.x);
      const down = Math.min(bottom(one.frame), bottom(other.frame)) - Math.max(one.frame.y, other.frame.y);
      if (across > 1 && down > 1) problems.push(`${one.id} is over ${other.id}`);
    }
  }
  return problems;
}

const TEXT_SIZES: readonly { readonly label: string; readonly fontScale: number; readonly storage: Record<string, string> }[] = [
  { label: "90 % chosen", fontScale: 1, storage: { scale: "90" } },
  { label: "125 % chosen", fontScale: 1, storage: { scale: "125" } },
  { label: "the largest system size, 150 %", fontScale: 1.5, storage: {} },
  { label: "125 % chosen over the largest system size", fontScale: 1.5, storage: { scale: "125" } },
];

for (const size of TEXT_SIZES) {
  test(`at ${size.label} no text of Settings, Tasks, a task's chat and the Inbox is wider than its box or over another`, async () => {
    const w = makeStandIn();
    const long = "A long title that goes on and on so that it needs more than one line of the phone's width";
    pendingTask(w);
    w.tasks = [
      task("261220-cge6", { title: long, state: "working", step: "work", model: "anthropic/opus", updatedAt: NOW - MINUTE }),
      task("t3", { title: "Short", state: "pending", reason: "waiting for acceptance", updatedAt: NOW - MINUTE }),
    ];
    const app = await openApp(w, { fontScale: size.fontScale, storage: size.storage, node: "running" });
    await app.waitFor("id:inbox");
    await app.waitFor("id:row:task:t1");
    expect(textProblems(app)).toEqual([]);
    await app.press("id:go:tasks");
    await app.waitFor("id:row:261220-cge6");
    expect(textProblems(app)).toEqual([]);
    await app.press("id:go:settings");
    await app.waitFor("id:settings");
    await app.waitFor("id:dot:node-running");
    expect(textProblems(app)).toEqual([]);
    await app.press("id:go:inbox");
    await app.press("id:row:task:t1");
    await app.waitFor("id:task-page");
    await app.waitFor("text:Do the work");
    expect(textProblems(app)).toEqual([]);
  });
}

test("the node's states are Stopped, Needs login and Running with their dots, and in Chinese the words stay", async () => {
  const stopped = await openApp(makeStandIn());
  await toSettings(stopped);
  expect(stopped.texts()).toContain("Stopped");
  expect(stopped.shows("id:dot:node-stopped")).toBe(true);
  const hollow = stopped.viewStyle("id:dot:node-stopped");
  expect(hollow?.backgroundColor ?? null).toBeNull();
  expect(hollow?.borderColors?.[0]).toBe("#5b5b65ff");
  const login = await openApp(makeStandIn(), { node: "login" });
  await toSettings(login);
  await login.waitFor("id:dot:node-login");
  expect(login.texts()).toContain("Needs login");
  expect(login.viewStyle("id:dot:node-login")?.backgroundColor).toBe("#9c5600ff");
  const running = await openApp(makeStandIn(), { node: "running" });
  await toSettings(running);
  await running.waitFor("id:dot:node-running");
  expect(running.texts()).toContain("Running");
  expect(running.viewStyle("id:dot:node-running")?.backgroundColor).toBe("#1d7a4bff");
  const chinese = await openApp(makeStandIn(), { node: "running", languages: ["zh-Hans"] });
  await toSettings(chinese);
  await chinese.waitFor("id:dot:node-running");
  expect(chinese.texts()).toContain("运行中");
});

test("Log out is shown only while the node runs: not when it is stopped or waits for a login", async () => {
  const stopped = await openApp(makeStandIn());
  await toSettings(stopped);
  expect(stopped.shows("id:tailnet-logout")).toBe(false);
  const login = await openApp(makeStandIn(), { node: "login" });
  await toSettings(login);
  await login.waitFor("id:tailnet-login");
  expect(login.shows("id:tailnet-logout")).toBe(false);
  const running = await openApp(makeStandIn(), { node: "running" });
  await toSettings(running);
  await running.waitFor("id:tailnet-logout");
  expect(running.texts()).toContain("Log out");
});

test("Log out stays while a login is kept: after the node ran and was switched off, until Log out forgets it; a phone that never logged in has none", async () => {
  const app = await openApp(makeStandIn(), { node: "running" });
  await toSettings(app);
  await app.waitFor("id:tailnet-logout");
  await app.press("id:tailnet-switch");
  await app.waitFor("id:dot:node-stopped");
  expect(app.shows("id:tailnet-logout")).toBe(true);
  // A new start of the app that has the kept mark shows it with the node off.
  const again = await openApp(makeStandIn(), { storage: { "tailnet.login": "1" } });
  await toSettings(again);
  expect(again.shows("id:dot:node-stopped")).toBe(true);
  expect(again.shows("id:tailnet-logout")).toBe(true);
  await again.press("id:tailnet-logout");
  await again.waitUntil(() => !again.shows("id:tailnet-logout"));
  expect(again.storage()["tailnet.login"]).toBeUndefined();
});

// The height of the page's title says the text size in force: 34 at 100 %, line heights in px following the scale.
const titleHeight = (app: App): number => frameOf(app, "id:page-title").height;
// What the Size row says. Language has a "Follow the system" of its own, so the page's texts do not tell the two apart.
const sizeShown = (app: App): string => app.accessibility("id:text-size-value")?.name ?? "";

test("the text size: System first, each step from the one next to what is shown, both ends dimmed, and System goes back", async () => {
  const app = await openApp(makeStandIn(), { fontScale: 1.5 });
  await toSettings(app);
  const value = (): string => sizeShown(app);
  expect(value()).toBe("Follow the system");
  expect(app.shows("id:text-system")).toBe(false);
  expect(app.accessibility("id:text-smaller")?.name).toBe("Smaller");
  expect(app.accessibility("id:text-larger")?.name).toBe("Larger");
  const big = titleHeight(app);
  // From the iPhone's own, a button starts at the step next to 100.
  await app.press("id:text-larger");
  expect(value()).toBe("110%");
  expect(app.storage()["scale"]).toBe("110");
  expect(titleHeight(app)).toBeLessThan(big);
  await app.press("id:text-larger");
  expect(value()).toBe("125%");
  expect(app.accessibility("id:text-larger")?.disabled).toBe(true);
  expect(Math.round((app.viewStyle("id:text-larger")?.opacity ?? 0) * 100)).toBe(45);
  expect(app.storage()["scale"]).toBe("125");
  for (const step of ["110%", "100%", "90%"]) {
    await app.press("id:text-smaller");
    expect(value()).toBe(step);
  }
  expect(app.accessibility("id:text-smaller")?.disabled).toBe(true);
  expect(Math.round((app.viewStyle("id:text-smaller")?.opacity ?? 0) * 100)).toBe(45);
  expect(app.storage()["scale"]).toBe("90");
  // Every button is at least 44 by 44.
  for (const id of ["id:text-smaller", "id:text-larger"]) {
    expect(frameOf(app, id).width).toBeGreaterThanOrEqual(44);
    expect(frameOf(app, id).height).toBeGreaterThanOrEqual(44);
  }
  // 100 % is a size of its own, not the iPhone's: here the iPhone's is larger.
  await app.press("id:text-larger");
  await app.press("id:text-larger");
  expect(value()).toBe("110%");
  await app.press("id:text-smaller");
  expect(value()).toBe("100%");
  expect(titleHeight(app)).toBe(34);
  // System: the iPhone's own again, the row is gone.
  await app.press("id:text-system");
  expect(value()).toBe("Follow the system");
  expect(app.shows("id:text-system")).toBe(false);
  expect(app.storage()["scale"]).toBeUndefined();
  expect(titleHeight(app)).toBe(big);
  // Smaller from System starts next to 100 as well.
  await app.press("id:text-smaller");
  expect(value()).toBe("90%");
});

test("the text size is kept over a new start and read before the first page is drawn; a broken value counts as System", async () => {
  const first = await openApp(makeStandIn());
  await toSettings(first);
  await first.press("id:text-larger");
  await first.press("id:text-larger");
  expect(first.storage()["scale"]).toBe("125");
  const again = await openApp(makeStandIn(), { storage: { scale: "125" } });
  await again.waitFor("id:inbox");
  expect(frameOf(again, "id:page-title").height).toBe(43);
  await again.press("id:go:settings");
  await again.waitFor("id:settings");
  expect(sizeShown(again)).toBe("125%");
  for (const broken of ["", "banana", "130", "0", "-100", "NaN", "{}", "1.25", " 125", "99999999999999999999"]) {
    const app = await openApp(makeStandIn(), { storage: { scale: broken } });
    await toSettings(app);
    expect(sizeShown(app)).toBe("Follow the system");
    expect(app.shows("id:text-system")).toBe(false);
    expect(frameOf(app, "id:page-title").height).toBe(34);
  }
});

test("the text size's words are the desktop's: Fonts, Size, Smaller, Larger, Follow the system, and in Chinese 字体 字号 缩小 放大 跟随系统", async () => {
  const app = await openApp(makeStandIn(), { languages: ["zh-Hans"], storage: { scale: "110" } });
  await toSettings(app);
  for (const line of ["字体", "字号"]) expect(app.texts()).toContain(line);
  expect(sizeShown(app)).toBe("110%");
  expect(app.accessibility("id:text-system")?.name).toBe("跟随系统");
  expect(app.accessibility("id:text-smaller")?.name).toBe("缩小");
  expect(app.accessibility("id:text-larger")?.name).toBe("放大");
  const english = await openApp(makeStandIn(), { storage: { scale: "110" } });
  await toSettings(english);
  for (const line of ["Fonts", "Size"]) expect(english.texts()).toContain(line);
  expect(sizeShown(english)).toBe("110%");
  expect(english.accessibility("id:text-system")?.name).toBe("Follow the system");
});

const ID = "261220-cge6";

// An Inbox of a task waiting for the person, and a bot's question that is no task's.
function inboxWithIds(w: StandIn): void {
  const waiting = task(ID, { title: "Server: MCP servers", state: "pending", step: "work", model: "anthropic/opus", updatedAt: NOW - MINUTE, reason: "waiting for acceptance" });
  w.inbox = () => ({
    body: {
      items: [
        { kind: "task", task: waiting },
        { kind: "question", chat: "chat-b1", question: { id: "q1", text: "Which one?", askedAt: NOW } },
      ],
    },
  });
}

test("an Inbox row of a task has its id whole, 4 below the last line of text and above the step bars, on the left edge of the row's text; a question of a bot has none", async () => {
  const w = makeStandIn();
  inboxWithIds(w);
  const app = await openApp(w);
  await app.waitFor(`id:row:task:${ID}`);
  const pill = frameOf(app, `id:idpill:${ID}`);
  expect(app.texts()).toContain(ID);
  const text = allOf(app, "row-line")[0];
  if (text === undefined) throw new Error("no second line");
  expect(pill.y - bottom(text)).toBe(4);
  const row = frameOf(app, `id:row:task:${ID}`);
  expect(bottom(pill)).toBeLessThanOrEqual(bottom(row));
  // The row's title stands where its second line does.
  expect(allOf(app, "row-title")[0]?.x).toBe(pill.x);
  expect(app.accessibility(`id:row:task:${ID}`)?.name).toBe(`Server: MCP servers ${ID}`);
  // The bot's question is no task: no pill, and its name is its title alone.
  expect(allOf(app, `idpill:${ID}`).length).toBe(1);
});

test("a press on the pill in a row opens the task and copies nothing", async () => {
  const w = makeStandIn();
  inboxWithIds(w);
  w.chats["chat-" + ID] = chat({ id: `chat-${ID}`, kind: "task", owner: ID, task: task(ID, { title: "Server: MCP servers" }), messages: [], lastEventId: "1" });
  w.details[ID] = detailOf(ID, { title: "Server: MCP servers", state: "pending" });
  const app = await openApp(w, { entry: "./App.tsx" });
  await app.waitFor(`id:idpill:${ID}`);
  await app.press(`id:idpill:${ID}`);
  await app.waitFor("id:task-page");
  expect(await app.clipboard()).toBeNull();
});

test("a row of Tasks and a row under Working have the id whole 4 below their last line, on the left edge of the row's text", async () => {
  const w = makeStandIn();
  w.tasks = [task(ID, { title: "Server: MCP servers", state: "working", step: "work", model: "anthropic/opus", updatedAt: NOW - MINUTE })];
  w.working = [task("261220-w1ab", { title: "Phone: pair again", state: "working", step: "work", model: "anthropic/sonnet", updatedAt: NOW - MINUTE })];
  const app = await openApp(w);
  await app.waitFor("id:working:261220-w1ab");
  const under = frameOf(app, "id:idpill:261220-w1ab");
  const underLine = frameOf(app, "id:working:261220-w1ab >> text:sonnet, Working");
  // The line starts with the agent's mark (14, then 8), so the id stands under the mark, where the text column begins.
  expect(underLine.x - under.x).toBe(14 + 8);
  expect(under.y - bottom(underLine)).toBe(4);
  expect(app.accessibility("id:working:261220-w1ab")?.name).toBe("Phone: pair again 261220-w1ab");
  await app.press("id:go:tasks");
  await app.waitFor(`id:row:${ID}`);
  const pill = frameOf(app, `id:idpill:${ID}`);
  const line = frameOf(app, `id:row:${ID} >> id:row-line`);
  expect(pill.x).toBe(frameOf(app, `id:row:${ID} >> id:row-title`).x);
  expect(pill.y - bottom(line)).toBe(4);
  expect(app.accessibility(`id:row:${ID}`)?.name).toBe(`Server: MCP servers ${ID}`);
});

test("a running review is no row of its own: not under Working in the Inbox, not in its count, as on the Tasks page", async () => {
  const w = makeStandIn();
  const reviewed = task("261220-a1aa", { title: "Server: MCP servers", state: "working", step: "review", model: "anthropic/opus", updatedAt: NOW - MINUTE });
  const review = task("261220-r1rr", { title: "Review of Server: MCP servers", state: "working", step: "work", reviewOf: "261220-a1aa", model: "deepseek-v4.1-flash", updatedAt: NOW - MINUTE });
  w.working = [reviewed, review];
  const app = await openApp(w);
  await app.waitFor("id:working:261220-a1aa");
  expect(app.shows("id:working:261220-r1rr")).toBe(false);
  expect(app.texts().some((line) => line.replace(/\s+/g, " ") === "Working 1")).toBe(true);
  const tasks = makeStandIn();
  tasks.tasks = [reviewed, review];
  const page = await openApp(tasks);
  await page.press("id:go:tasks");
  await page.waitFor("id:row:261220-a1aa");
  expect(page.shows("id:row:261220-r1rr")).toBe(false);
});

test("a review whose task the list does not show stays a row, so that nothing hides it", async () => {
  const w = makeStandIn();
  w.working = [task("261220-r2rr", { title: "Review of something else", state: "working", step: "work", reviewOf: "261220-gone", updatedAt: NOW - MINUTE })];
  const app = await openApp(w);
  await app.waitFor("id:working:261220-r2rr");
});

test("a swatch's name is centred across its swatch, also where it breaks into two lines at 125 %", async () => {
  // The harness cannot read the alignment of a text, so the classes are asserted and the box is measured: the name spans the swatch.
  for (const chosen of [true, false]) {
    const classes = swatchNameClass(chosen).split(" ");
    expect(classes).toContain("text-center");
    expect(classes).toContain("w-full");
  }
  const app = await openApp(makeStandIn(), { fontScale: 1.25, theme: "paper-dark" });
  await toSettings(app);
  const name = frameOf(app, "id:swatch-name:paper-dark");
  const button = frameOf(app, "id:theme:paper-dark");
  // It breaks into two lines (taller than one line) and its box is as wide as the swatch, so the centring has the swatch's width.
  expect(name.height).toBeGreaterThan(28);
  expect(name.width).toBe(button.width);
  expect(name.x).toBe(button.x);
});

for (const language of ["en-US", "zh-Hans"] as const) {
  test(`${language}: a row of Tasks and a row under Working have the agent's mark 14 and 8 before the model's word; no mark keeps the room`, async () => {
    const w = makeStandIn();
    w.tasks = [task(ID, { agent: "codex", state: "working", step: "work", model: "openai/gpt-5.2-codex", updatedAt: NOW - MINUTE })];
    w.working = [
      task("261220-w1ab", { agent: "grok", state: "working", step: "work", model: "xai/grok-4", updatedAt: NOW - MINUTE }),
      task("261220-w2cd", { agent: "newcomer", state: "working", step: "work", model: "opus", updatedAt: NOW - MINUTE }),
    ];
    const app = await openApp(w, { languages: [language] });
    await app.waitFor("id:working:261220-w1ab");
    const mark = frameOf(app, "id:working:261220-w1ab >> id:agent-mark:grok");
    const column = frameOf(app, "id:idpill:261220-w1ab");
    expect([mark.width, mark.height, mark.x]).toEqual([14, 14, column.x]);
    expect(app.shows("id:working:261220-w2cd >> id:agent-mark:newcomer")).toBe(false);
    await app.press("id:go:tasks");
    await app.waitFor(`id:row:${ID}`);
    const own = frameOf(app, `id:row:${ID} >> id:agent-mark:codex`);
    expect([own.width, own.height]).toEqual([14, 14]);
    expect(frameOf(app, `id:row:${ID} >> id:row-line`).x - own.x).toBe(14 + 8);
  });
}
