// `nsh test`: the menu bar's panel (./panel.tsx) in both languages: its
// sections, the rows that open their windows, the keyboard, what a screen
// reader hears, and the colors of the bars in the themes.
import { expect, open, test } from "nsh/test";

const said = (app: { texts(): string[] }, text: string): boolean => app.texts().some((line) => line.includes(text));

type Scenario = "full" | "empty" | "failed" | "long" | "waiting" | "usage" | "accepts";

function openPanel(scenario: Scenario, options: { languages?: string[]; colorScheme?: "light" | "dark"; maxHeight?: number } = {}) {
  return open("./panel-check.tsx", {
    platform: "macos",
    width: 440,
    height: 700,
    clock: {},
    colorScheme: options.colorScheme ?? "light",
    host: { params: { scenario, maxHeight: options.maxHeight } },
    localeSettings: { languages: options.languages ?? ["en-US"] },
  });
}

type PanelApp = Awaited<ReturnType<typeof open>>;

function box(app: PanelApp, selector: string) {
  const found = app.layout(selector);
  if (found === null) throw new Error(`no view ${selector}`);
  return found;
}

// Widths in points, measured with Core Text from the app's Geist faces in
// desktop/app/fonts (13/500 for names, 12/400 for shares and resets) with
// PingFang SC for Chinese. The headless test runner measures no glyphs, so the
// columns are compared with these drawn widths.
const DRAWN = {
  names: { "Claude Max": 72.24, "Claude Max 20x": 101.24, "OpenCode Go": 84.72, Antigravity: 66.13, "Grok Premium": 86.48 },
  longName: 120,
  shares: { "100% left": 51.61, "no numbers yet": 85, "剩余 100%": 57.14, "还没有数据": 60 },
  resets: {
    "1h 45m": 40,
    "5d 10h": 37.07,
    "1 小时 45 分钟": 76.5,
    "5 天 10 小时": 64.96,
    "23 小时 59 分钟": 86.17,
    "resets in": 46.9,
    "重置时间": 48,
  },
} as const;

const WORDS = {
  en: {
    resets: "resets in",
    open: "Open operad",
    settings: "Settings",
    quit: "Quit operad",
    share12: "12% left",
    share58: "58% left",
    staleRead: "Not current, read 25m ago",
    staleReason: "Not current: pi is not logged in",
    noNumbers: "no numbers yet",
    failure: "Not current: the server does not answer",
    age: "2m",
  },
  zh: {
    resets: "重置时间",
    open: "打开 operad",
    settings: "设置",
    quit: "退出 operad",
    share12: "剩余 12%",
    share58: "剩余 58%",
    staleRead: "数据不是最新，25 分钟前读取",
    staleReason: "数据不是最新：pi is not logged in",
    noNumbers: "还没有数据",
    failure: "数据不是最新：the server does not answer",
    age: "2 分钟",
  },
} as const;

for (const [name, languages] of [
  ["en", ["en-US"]],
  ["zh", ["zh-CN"]],
] as const) {
  const words = WORDS[name];

  test(`${name}: the three sections, as the board draws them`, async () => {
    const app = await openPanel("full", { languages: [...languages] });
    // What waits: title, reason and the steps, by the app's own Steps.
    await app.waitFor("id:waiting:task:t1");
    expect(app.shows("id:waiting:task:t1 >> text:Phone: pair again after a token is revoked")).toBe(true);
    expect(app.shows("id:waiting:task:t1 >> text:Waiting for acceptance, checks passed")).toBe(true);
    expect(app.shows("id:waiting:task:t1 >> id:steps:t1")).toBe(true);
    // A waiting row has 8 above its title and 8 under its last line.
    const waiting = box(app, "id:waiting:task:t1");
    const last = box(app, "id:waiting-line:task:t1");
    expect(box(app, "id:waiting-title:task:t1").y - waiting.y).toBe(8);
    expect(waiting.y + waiting.height - (last.y + last.height)).toBe(8);
    expect(app.shows("id:waiting:task:t3 >> id:bar:bad")).toBe(false);
    // A question shows its text and its task's steps.
    expect(app.shows("id:waiting:question:chat-t2:q1 >> id:steps:t2")).toBe(true);
    expect(app.shows("id:waiting:question:chat-t2:q1 >> text:Desktop on nsh")).toBe(true);
    expect(app.shows("id:waiting:question:chat-t2:q1 >> text:When a phone's token is revoked, what should the app do with the chats it already shows?")).toBe(true);
    // A login has a title and no steps.
    expect(app.shows("id:waiting:login:https://login.tailscale.com/a/abc >> text:Log in to Tailscale")).toBe(true);
    // One heading over the column of times, one row per agent.
    expect(app.texts().filter((text) => text === words.resets)).toHaveLength(1);
    for (const agent of ["claude", "codex", "grok", "pi"]) expect(app.shows(`id:agent:${agent}`)).toBe(true);
    expect(app.shows(`id:agent:claude >> text:${words.share12}`)).toBe(true);
    expect(app.shows(`id:agent:codex >> text:${words.share58}`)).toBe(true);
    // A row whose numbers are old or could not be read stays, with its line.
    expect(app.shows(`text:${words.staleRead}`)).toBe(true);
    expect(app.shows(`text:${words.staleReason}`)).toBe(true);
    expect(app.shows(`id:agent:pi >> text:${words.noNumbers}`)).toBe(true);
    // The last section.
    for (const row of ["open", "settings", "quit"]) expect(app.shows(`id:action:${row}`)).toBe(true);
    expect(app.shows(`id:action:open >> text:${words.open}`)).toBe(true);
    expect(app.shows(`id:action:settings >> text:${words.settings}`)).toBe(true);
    expect(app.shows(`id:action:quit >> text:${words.quit}`)).toBe(true);
  });

  test(`${name}: a click on a row opens its other windows below it, one at a time`, async () => {
    const app = await openPanel("full", { languages: [...languages] });
    await app.waitFor("id:agent:claude");
    expect(app.shows("id:bar:claude:7d")).toBe(false);
    await app.press("id:agent:claude");
    await app.waitFor("id:bar:claude:7d");
    expect(app.shows("id:bar:claude:5h")).toBe(true);
    // The windows sit below the row, in the same block.
    expect(app.shows("id:agent-block:claude >> id:bar:claude:7d")).toBe(true);
    // Another row closes it and opens its own.
    await app.press("id:agent:codex");
    await app.waitFor("id:bar:codex:5h");
    expect(app.shows("id:bar:claude:7d")).toBe(false);
    // A second click on the same row closes it.
    await app.press("id:agent:codex");
    expect(app.shows("id:bar:codex:5h")).toBe(false);
  });

  test(`${name}: choosing an item or a last-section row says what to do and closes the panel`, async () => {
    const app = await openPanel("full", { languages: [...languages] });
    await app.waitFor("id:waiting:task:t1");
    await app.press("id:waiting:task:t1");
    expect(app.texts()).toContain(`{"action":"open-chat","data":{"chat":"chat-t1"}} closed`);
    await app.press("id:waiting:login:https://login.tailscale.com/a/abc");
    expect(said(app, '"action":"open-login"')).toBe(true);
    await app.press("id:action:settings");
    expect(said(app, '"action":"open-settings"')).toBe(true);
    await app.press("id:action:open");
    expect(said(app, '"action":"open-inbox"')).toBe(true);
    await app.press("id:action:quit");
    expect(said(app, '"action":"quit"')).toBe(true);
  });

  test(`${name}: nothing waiting leaves no section and no empty line; no usage leaves no heading`, async () => {
    const empty = await openPanel("empty", { languages: [...languages] });
    await empty.waitFor("id:action:open");
    expect(empty.texts().includes(words.resets)).toBe(false);
    expect(empty.shows("id:usage")).toBe(false);
    expect(empty.count("id:waiting:task:t1")).toBe(0);
    expect(empty.count("id:divider")).toBe(0);
    const usageOnly = await openPanel("usage", { languages: [...languages] });
    await usageOnly.waitFor("id:agent:claude");
    expect(usageOnly.texts().includes(words.resets)).toBe(true);
    const waitingOnly = await openPanel("waiting", { languages: [...languages] });
    await waitingOnly.waitFor("id:waiting:task:t1");
    expect(waitingOnly.texts().includes(words.resets)).toBe(false);
  });

  test(`${name}: when no usage could be read at all, the line says so under the heading`, async () => {
    const app = await openPanel("failed", { languages: [...languages] });
    await app.waitFor("id:usage-failure");
    expect(app.texts()).toContain(words.failure);
  });

  test(`${name}: arrows move through the rows, Return chooses, and the shortcuts work while the panel is open`, async () => {
    const app = await openPanel("full", { languages: [...languages] });
    await app.waitFor("id:waiting:task:t1");
    // Tab reaches the first row; the arrows go on from it. Three items and a login come first.
    await app.keyboard.press("tab");
    for (let step = 0; step < 4; step += 1) await app.keyboard.press("down");
    await app.keyboard.press("enter");
    await app.waitFor("id:bar:claude:7d");
    // Up goes back to the login, and Return chooses it.
    await app.keyboard.press("up");
    await app.keyboard.press("enter");
    expect(said(app, '"action":"open-login"')).toBe(true);
    await app.keyboard.press("mod+o");
    expect(said(app, '"action":"open-inbox"')).toBe(true);
    await app.keyboard.press("mod+,");
    expect(said(app, '"action":"open-settings"')).toBe(true);
  });

  test(`${name}: a screen reader hears the rows as buttons with their text, and a bar as its share`, async () => {
    const app = await openPanel("full", { languages: [...languages] });
    await app.waitFor("id:agent:claude");
    type Node = { role?: string | null; name: string; value?: string | null; children: Node[] };
    const flat = (node: Node): Node[] => [node, ...node.children.flatMap(flat)];
    const root = app.accessibility();
    const all = root === null ? [] : flat(root as Node);
    const claude = all.find((node) => node.role === "button" && node.name.includes("Claude"));
    expect(claude?.name).toContain(words.share12);
    expect(all.some((node) => node.role === "button" && node.name.includes(words.open))).toBe(true);
    expect(all.some((node) => node.role === "button" && node.name.includes("Phone: pair again"))).toBe(true);
    expect(all.some((node) => node.role === "progressbar" && node.value === words.share12)).toBe(true);
  });

  test(`${name}: the real names, longest shares and resets fit their columns on one line, and no rows overlap`, async () => {
    const app = await openPanel("long", { languages: [...languages] });
    await app.waitFor("id:agent:claude");
    await app.press("id:agent:claude");
    await app.waitFor("id:window:claude:5h");

    const headingName = box(app, "id:usage-heading-name");
    const headingShare = box(app, "id:usage-heading-share");
    const headingReset = box(app, "id:usage-heading-reset");
    const nameCol = box(app, "id:name:claude");
    const shareCol = box(app, "id:share:claude");
    const resetCol = box(app, "id:reset:claude");
    const row = box(app, "id:agent:claude");
    const bar = box(app, "id:bar:claude");
    // The heading, the agent rows and the window rows share one set of columns.
    expect([headingName.width, headingShare.width, headingReset.width]).toEqual([104, 88, 88]);
    expect([nameCol.width, shareCol.width, resetCol.width]).toEqual([104, 88, 88]);
    expect(box(app, "id:window-name:claude:5h").width).toBe(nameCol.width);
    expect(box(app, "id:window-share:claude:5h").width).toBe(shareCol.width);
    expect(box(app, "id:window-reset:claude:5h").width).toBe(resetCol.width);
    expect(bar.width).toBeGreaterThanOrEqual(72);
    expect(Math.round(row.width - nameCol.width - shareCol.width - resetCol.width - 3 * 8)).toBe(Math.round(bar.width));
    // The usual names are whole; a longer one is cut with an ellipsis.
    for (const text of ["Claude Max", "Claude Max 20x", "OpenCode Go", "Antigravity", "Grok Premium"] as const) {
      expect(nameCol.width).toBeGreaterThanOrEqual(DRAWN.names[text]);
    }
    expect(nameCol.width).toBeLessThan(DRAWN.longName);
    for (const text of ["100% left", "no numbers yet", "剩余 100%", "还没有数据"] as const) {
      expect(shareCol.width).toBeGreaterThanOrEqual(DRAWN.shares[text]);
    }
    for (const text of ["1h 45m", "5d 10h", "1 小时 45 分钟", "5 天 10 小时", "23 小时 59 分钟", "resets in", "重置时间"] as const) {
      expect(resetCol.width).toBeGreaterThanOrEqual(DRAWN.resets[text]);
    }

    const agents = ["claude", "codex", "grok", "pi", "extra"];
    for (const id of agents) {
      for (const selector of [`id:name:${id}`, `id:share:${id}`, `id:reset:${id}`]) {
        expect(box(app, selector).height).toBeLessThanOrEqual(18);
      }
      expect(box(app, `id:agent:${id}`).height).toBe(28);
    }
    for (const selector of ["id:window-name:claude:5h", "id:window-share:claude:5h", "id:window-reset:claude:5h"]) {
      expect(box(app, selector).height).toBeLessThanOrEqual(18);
    }
    expect(box(app, "id:window:claude:5h").height).toBe(24);

    // A long waiting title and reason stay one line; the action rows do too.
    for (const key of ["task:lt1", "question:chat-lt2:q1"]) {
      expect(box(app, `id:waiting-title:${key}`).height).toBeLessThanOrEqual(18);
      expect(box(app, `id:waiting-line:${key}`).height).toBeLessThanOrEqual(18);
      expect(box(app, `id:waiting-age:${key}`).height).toBeLessThanOrEqual(18);
      expect(box(app, `id:waiting:${key}`).height).toBe(52);
    }
    expect(box(app, "id:waiting-title:login:https://login.tailscale.com/a/xyz").height).toBeLessThanOrEqual(18);
    expect(box(app, "id:waiting:login:https://login.tailscale.com/a/xyz").height).toBe(34);
    for (const id of ["open", "settings", "quit"]) {
      expect(box(app, `id:action:${id}`).height).toBe(28);
      expect(box(app, `id:action-label:${id}`).height).toBeLessThanOrEqual(18);
      expect(box(app, `id:action-keys:${id}`).height).toBeLessThanOrEqual(18);
    }

    // A note may take two lines, and its block grows by them.
    expect(box(app, "id:note:pi").height).toBe(32);
    expect(box(app, "id:agent-block:pi").height).toBe(60);

    const ids = [
      "id:waiting:task:lt1",
      "id:waiting:question:chat-lt2:q1",
      "id:waiting:login:https://login.tailscale.com/a/xyz",
      "id:usage-heading",
      ...agents.map((id) => `id:agent:${id}`),
      "id:window:claude:5h",
      "id:note:pi",
      "id:action:open",
      "id:action:settings",
      "id:action:quit",
    ];
    const boxes = ids.map((id) => ({ id, ...box(app, id) })).sort((a, b) => a.y - b.y);
    boxes.slice(1).forEach((cur, at) => {
      const prev = boxes[at];
      if (prev === undefined) throw new Error("missing box");
      expect(`${cur.id} after ${prev.id}: ${cur.y >= prev.y + prev.height - 0.01}`).toBe(`${cur.id} after ${prev.id}: true`);
    });
  });
}

const WARN = { light: "#9c5600ff", dark: "#edb04fff" } as const;
const INK = { light: "#1a1a1eff", dark: "#ededf0ff" } as const;
const FAINT = { light: "#dcdce2ff", dark: "#42424cff" } as const;

for (const scheme of ["light", "dark"] as const) {
  test(`${scheme}: the bar and the share of a row with little left are in warn, the others are not; the track is faint`, async () => {
    const app = await openPanel("full", { colorScheme: scheme });
    await app.waitFor("id:agent:claude");
    expect(app.viewStyle("id:fill:claude")?.backgroundColor).toBe(WARN[scheme]);
    expect(app.spanStyle(`id:agent:claude >> text:${"12% left"}`).color).toBe(WARN[scheme]);
    expect(app.viewStyle("id:fill:grok")?.backgroundColor).toBe(INK[scheme]);
    expect(app.spanStyle(`id:agent:grok >> text:${"91% left"}`).color).not.toBe(WARN[scheme]);
    expect(app.viewStyle("id:bar:grok")?.backgroundColor).toBe(FAINT[scheme]);
  });

  test(`${scheme}: the card is a menu ground of radius 16 with the pop shadow, 408px wide`, async () => {
    const app = await openPanel("full", { colorScheme: scheme });
    await app.waitFor("id:panel");
    const card = app.viewStyle("id:panel");
    expect(card?.cornerRadii).toEqual([16, 16, 16, 16]);
    expect(card?.backgroundColor).toBe(scheme === "light" ? "#ffffffff" : "#27272dff");
    expect(card?.boxShadow?.length).toBe(2);
    // The pop shadow's ring (owner, 2026-12-20): the menu kind, with its own ground.
    expect(card?.boxShadow?.[0]?.color).toBe(scheme === "light" ? "#14141e14" : "#ffffff1f");
    expect(app.layout("id:panel")?.width).toBe(408);
  });
}

test("a task that changed files only the person accepts says only that it waits for acceptance", async () => {
  for (const [languages, line] of [
    ["en-US", "waiting for you to accept the task"],
    ["zh-CN", "等你验收任务"],
  ] as const) {
    const app = await openPanel("accepts", { languages: [languages] });
    await app.waitFor("id:waiting:task:t4");
    expect(app.shows(`id:waiting:task:t4 >> text:${line}`)).toBe(true);
    expect(said(app, "docs/adr")).toBe(false);
  }
});

test("the usage rows use the panel's columns: 104px name, bar, 88px share, 88px time, 8px gaps, 10px inset", async () => {
  const app = await openPanel("full");
  await app.waitFor("id:agent:claude");
  await app.press("id:agent:claude");
  await app.waitFor("id:bar:claude:7d");
  const card = app.layout("id:panel");
  const usage = app.layout("id:usage");
  const row = app.layout("id:agent:claude");
  expect(card).not.toBeNull();
  // The section sits 6px (the card's padding) in, its rows 10px further in.
  expect((usage?.x ?? 0) - (card?.x ?? 0)).toBe(6);
  expect((row?.x ?? 0) - (usage?.x ?? 0)).toBe(10);
  expect(row?.width).toBe(408 - 12 - 20);
  expect(row?.height).toBe(28);
  // Name, share and time: 104, 88 and 88 wide, 8px gaps, the bar takes the rest (at least 72).
  const bar = app.layout("id:bar:claude");
  const rowWidth = row?.width ?? 0;
  expect(app.layout("id:name:claude")?.width).toBe(104);
  expect(app.layout("id:share:claude")?.width).toBe(88);
  expect(app.layout("id:reset:claude")?.width).toBe(88);
  expect(Math.round(rowWidth - 104 - 88 - 88 - 3 * 8)).toBe(Math.round(bar?.width ?? 0));
  expect((bar?.width ?? 0) >= 72).toBe(true);
  // The bar starts 104px and a gap in, inside the 10px inset; a note's text starts where the bar does and has the rest of the row to wrap in.
  expect((bar?.x ?? 0) - (usage?.x ?? 0)).toBe(10 + 104 + 8);
  expect((app.layout("id:note:codex")?.x ?? 0) - (usage?.x ?? 0)).toBe(10 + 104 + 8);
  expect(Math.round(app.layout("id:note:codex")?.width ?? 0)).toBe(Math.round(rowWidth - 104 - 8));
});

test("the share is a width of the track: 12% of it for 12% left", async () => {
  const app = await openPanel("full");
  await app.waitFor("id:fill:claude");
  const track = app.layout("id:bar:claude");
  const fill = app.layout("id:fill:claude");
  expect(track).not.toBeNull();
  // Layout rounds the fill to the nearest point: 12% of the 72px track is 8.64, drawn as 9.
  expect(fill?.width).toBe(Math.round((track?.width ?? 0) * 0.12));
});

test("the panel reports its height, which grows when a row opens its windows", async () => {
  const app = await openPanel("full");
  await app.waitFor("id:agent:claude");
  const heightNow = (): number => Number(app.texts().find((line) => /^\d+(\.\d+)?$/.test(line)) ?? 0);
  const before = heightNow();
  expect(before).toBeGreaterThan(200);
  await app.press("id:agent:claude");
  await app.waitFor("id:bar:claude:7d");
  expect(heightNow()).toBeGreaterThan(before);
});

test("a full panel on a short display: the card stops at the cap, the rows above scroll, and the foot rows stay in view", async () => {
  const cap = 300;
  const app = await openPanel("full", { maxHeight: cap });
  await app.waitFor("id:action:quit");
  const card = app.layout("id:panel");
  expect(card).not.toBeNull();
  expect(card?.height ?? 0).toBeLessThanOrEqual(cap);
  // Open operad, Settings and Quit are all inside the card.
  for (const id of ["open", "settings", "quit"]) {
    const row = app.layout(`id:action:${id}`);
    expect(row).not.toBeNull();
    expect((row?.y ?? 0) + (row?.height ?? 0)).toBeLessThanOrEqual((card?.y ?? 0) + (card?.height ?? 0));
  }
  // The reported height is the card's, so the window is never taller than the cap and its margins.
  const reported = Number(app.texts().find((line) => /^\d+(\.\d+)?$/.test(line)) ?? 0);
  expect(reported).toBeLessThanOrEqual(cap + 6 + 36);
  // Without the cap the same panel is taller than it.
  const free = await openPanel("full");
  await free.waitFor("id:action:quit");
  expect(free.layout("id:panel")?.height ?? 0).toBeGreaterThan(cap);
});

test("on a short display the rows out of view scroll into view and can be pressed, and the foot stays", async () => {
  const app = await openPanel("full", { maxHeight: 300 });
  await app.waitFor("id:action:quit");
  const quitAt = app.layout("id:action:quit");
  // The first agent row lies below the scrolling part.
  expect(app.layout("id:agent:claude")?.clipped).toBe(true);
  await app.scroll("id:panel-scroll", 500);
  const row = app.layout("id:agent:claude");
  const view = app.layout("id:panel-scroll");
  expect(row?.clipped).toBe(false);
  expect((row?.y ?? 0) + (row?.height ?? 0)).toBeLessThanOrEqual((view?.y ?? 0) + (view?.height ?? 0));
  // It can be pressed: its windows open.
  await app.press("id:agent:claude");
  await app.waitFor("id:bar:claude:7d");
  // The foot did not move and is still in view.
  expect(app.layout("id:action:quit")).toEqual(quitAt);
  expect(app.layout("id:action:quit")?.clipped).toBe(false);
});

test("on a short display the focus moves a row out of view into view", async () => {
  const app = await openPanel("full", { maxHeight: 300 });
  await app.waitFor("id:action:quit");
  expect(app.layout("id:agent:pi")?.clipped).toBe(true);
  // Tab reaches the first row; three items, a login, then the agents: Claude, Codex, Grok, pi.
  await app.keyboard.press("tab");
  for (let step = 0; step < 7; step += 1) await app.keyboard.press("down");
  expect(app.layout("id:agent:pi")?.clipped).toBe(false);
  expect(app.layout("id:action:quit")?.clipped).toBe(false);
});

for (const size of [90, 110, 125] as const) {
  for (const languages of [["en-US"], ["zh-CN"]]) {
    test("at an interface size of " + size + " % in " + languages[0] + " the panel's columns, rows and window grow with the text", async () => {
      const by = Math.max(1, size / 100);
      const app = await open("./panel-check.tsx", { platform: "macos", width: 600, height: 700, clock: {}, host: { params: { scenario: "long", scale: size } }, localeSettings: { languages } });
      const zh = languages[0] === "zh-CN";
      // The columns hold the widest drawn texts (measured at 100 %) at this size, and the bar keeps its 72px.
      for (const [id, name, reset] of [["codex", "OpenCode Go", zh ? "5 天 10 小时" : "5d 10h"], ["pi", "Grok Premium", undefined]] as const) {
        expect(box(app, "id:name:" + id).width).toBeGreaterThanOrEqual(DRAWN.names[name] * by);
        expect(box(app, "id:share:" + id).width).toBeGreaterThanOrEqual(DRAWN.shares[zh ? "还没有数据" : "no numbers yet"] * by);
        // An empty time has no view on a real host: the heading over that column says it there.
        expect(box(app, reset === undefined ? "id:usage-heading-reset" : "id:reset:" + id).width).toBeGreaterThanOrEqual((reset === undefined ? DRAWN.resets[zh ? "23 小时 59 分钟" : "resets in"] : DRAWN.resets[reset]) * by);
        expect(box(app, "id:bar:" + id).width).toBeGreaterThanOrEqual(72);
      }
      await app.press("id:agent:claude");
      for (const [row, text] of [["agent:claude", "name:claude"], ["window:claude:5h", "window-reset:claude:5h"], ["action:quit", "action-label:quit"]] as const) {
        const line = box(app, "id:" + row);
        const words = box(app, "id:" + text);
        expect(words.y).toBeGreaterThanOrEqual(line.y);
        expect(words.y + words.height).toBeLessThanOrEqual(line.y + line.height);
      }
      expect(box(app, "id:panel").width).toBe(Math.ceil(408 * by));
      await app.press("id:open-window");
      // The window is the panel and the margin of 24 on each side.
      expect(app.window("menubar-panel").state()?.placement.bounds.size.width).toBe(Math.ceil(408 * by) + 48);
    });
  }
}
