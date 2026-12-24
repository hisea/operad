import { HeldInbox } from "../../src/logic/heldinbox";
import { afterEach, describe, expect, test } from "bun:test";
import type { Inbox, InboxItem, Question, TaskSummary, Usage, UsageList } from "../../src/api/operad-api";
import {
  CLOSED_BY_CLICK_MS,
  INBOX_READ_MS,
  LOW_LEFT_PERCENT,
  MenuBar,
  PANEL_WIDTH,
  PANEL_WINDOW,
  PanelToggle,
  TRAY_ITEMS,
  USAGE_READ_MS,
  barTitle,
  dropFailure,
  isLow,
  itemEntry,
  nativeMenu,
  panelAgent,
  panelItem,
  placePanel,
  toggleOpen,
  scrollMax,
  topFor,
  trayIconSource,
  type MenuClock,
  type NativeMenuItem,
  type PanelModel,
  type ScreenArea,
  type TrayEntry,
} from "../../src/logic/tray";
import type { OpenTarget } from "../../src/logic/host";
import { span } from "../../src/logic/steps";
import { setWordsLanguage } from "../../src/logic/words";

afterEach(() => setWordsLanguage("en"));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The clock's time when a test starts. */
const T0 = 1_000 * HOUR;

const SERVER_QUESTION: Question = {
  id: "q-add",
  text: "Add this project?\n\nFolder: /work/harbor\n\nTest command: bun test",
  askedAt: T0 - 3 * MINUTE,
  details: [
    { label: "Folder", value: "/work/harbor" },
    { label: "Test command", value: "bun test" },
  ],
};

const WORKING_TASK: TaskSummary = {
  id: "t2",
  title: "Phone: pair again",
  owner: { type: "project", id: "web" },
  state: "working",
  step: "work",
  queue: "default",
  chat: "chat-t2",
  createdAt: 1,
  updatedAt: T0 - 2 * MINUTE,
};

const INBOX: Inbox = {
  items: [
    {
      kind: "task",
      task: {
        id: "t1",
        title: "Review the parser",
        owner: { type: "project", id: "web" },
        state: "pending",
        reason: "the review is clean",
        queue: "default",
        chat: "chat-t1",
        createdAt: 1,
        updatedAt: T0 - 9 * MINUTE,
      },
    },
    { kind: "question", chat: "chat-mail", question: { id: "q1", text: "Send the summary now?", askedAt: T0 - 31 * MINUTE }, task: WORKING_TASK },
    { kind: "login", prompt: "Log in to Tailscale", url: "https://login.tailscale.com/a/abc" },
  ],
};

const CLAUDE: Usage = {
  id: "claude",
  title: "Claude Max",
  plan: "Max",
  windows: [
    { label: "5h", leftPercent: 60, resetsAt: T0 + 2 * HOUR + 5 * MINUTE },
    { label: "7d", leftPercent: 45, resetsAt: T0 + 3 * 24 * HOUR },
    { label: "7d", group: "opus", leftPercent: 20, resetsAt: T0 + 4 * 24 * HOUR },
  ],
  tightest: { label: "7d", group: "opus", leftPercent: 20, resetsAt: T0 + 4 * 24 * HOUR },
  checkedAt: T0 - 3 * MINUTE,
  stale: false,
};

const CODEX_FRESH: Usage = {
  id: "codex",
  title: "Codex Plus",
  windows: [{ label: "5h", leftPercent: 12, resetsAt: T0 + 40 * MINUTE }],
  checkedAt: T0 - 20 * MINUTE,
  stale: false,
};

const CODEX: Usage = { ...CODEX_FRESH, stale: true, error: "codex app-server did not answer" };

const GROK: Usage = { id: "grok", title: "Grok", windows: [], stale: true, error: "grok is not logged in" };

/** A clock whose timers fire only when the test moves it on. */
function manualClock(start = T0): MenuClock & { advance(ms: number): void; pending(): number[] } {
  let now = start;
  let next = 1;
  const timers = new Map<number, { at: number; tick: () => void }>();
  return {
    now: () => now,
    setTimeout: (tick, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, tick });
      return id;
    },
    clearTimeout: (handle) => {
      if (typeof handle === "number") timers.delete(handle);
    },
    advance(ms) {
      now += ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) return;
        timers.delete(due[0]);
        due[1].tick();
      }
    },
    pending: () => [...timers.values()].map((timer) => timer.at - now).sort((a, b) => a - b),
  };
}

function labels(entries: readonly TrayEntry[]): string[] {
  return entries.map((entry) => (entry.type === "normal" ? entry.label : "—"));
}

function setup(options: {
  readonly inbox?: () => Promise<Inbox> | undefined;
  readonly usage?: () => Promise<UsageList> | undefined;
}) {
  const titles: string[] = [];
  let menu: readonly TrayEntry[] = [];
  let panel: PanelModel = { title: "", waiting: [], agents: [] };
  const opened: OpenTarget[] = [];
  const links: string[] = [];
  let linked: (url: string) => void = () => undefined;
  const firstLink = new Promise<string>((resolve) => (linked = resolve));
  let quits = 0;
  let restarts = 0;
  let inboxReads = 0;
  let usageReads = 0;
  const clock = manualClock();
  const held = new HeldInbox((inbox) => bar.inboxRead(inbox));
  const bar: MenuBar = new MenuBar({
    port: {
      setTitle: (title) => titles.push(title),
      setMenu: (entries) => (menu = entries),
      setPanel: (model) => (panel = model),
    },
    // The app's one owner of the held inbox orders the reads and gives the menu bar what it accepts.
    readInbox: () => {
      inboxReads += 1;
      return held.read(options.inbox ?? (() => Promise.resolve({ items: [] })));
    },
    readUsage: () => {
      usageReads += 1;
      return (options.usage ?? (() => Promise.resolve({ usage: [] })))();
    },
    open: (target) => opened.push(target),
    openLink: (url) => {
      links.push(url);
      linked(url);
    },
    quit: () => (quits += 1),
    restartToUpdate: () => (restarts += 1),
    clock,
    log: () => undefined,
  });
  return {
    restarts: () => restarts,
    bar,
    clock,
    titles,
    menu: () => menu,
    panel: () => panel,
    opened,
    links,
    firstLink,
    quits: () => quits,
    reads: () => ({ inbox: inboxReads, usage: usageReads }),
  };
}

describe("the panel's agent rows", () => {
  test("one row per agent: its tightest window's share and reset, and all its windows", async () => {
    const t = setup({ usage: () => Promise.resolve({ usage: [CLAUDE, CODEX_FRESH] }) });
    await t.bar.refresh();
    // Codex's 5h window has the least left of every agent's windows.
    expect(t.titles.at(-1)).toBe("12%");
    const [claude, codex] = t.panel().agents;
    expect(claude).toMatchObject({ id: "claude", name: "Claude Max", share: 20, shareText: "20% left", low: false, reset: "4d" });
    expect(claude?.windows.map((window) => [window.name, window.shareText, window.reset])).toEqual([
      ["5h", "60% left", "2h 5m"],
      ["7d", "45% left", "3d"],
      ["7d, opus", "20% left", "4d"],
    ]);
    expect(claude?.note).toBeUndefined();
    expect(codex).toMatchObject({ id: "codex", share: 12, shareText: "12% left", low: true, reset: "40m" });
    // A screen reader hears the row's line, the way a window's line reads.
    expect(claude?.label).toBe("Claude Max 20% left · resets in 4d");
  });

  test("the share is in warn at the limit the app uses for its context ring, and not above it", () => {
    expect(LOW_LEFT_PERCENT).toBe(15);
    expect(isLow({ label: "5h", leftPercent: 15 })).toBe(true);
    expect(isLow({ label: "5h", leftPercent: 16 })).toBe(false);
    expect(isLow({ label: "5h", leftPercent: 12 })).toBe(true);
    expect(isLow({ label: "5h", leftPercent: 44 })).toBe(false);
    expect(panelAgent({ ...CODEX_FRESH, windows: [{ label: "5h", leftPercent: 16 }] }, T0).low).toBe(false);
    expect(panelAgent({ ...CODEX_FRESH, windows: [{ label: "5h", leftPercent: 15 }] }, T0).low).toBe(true);
  });

  test("a stale or failed source keeps its row and says why", async () => {
    const t = setup({ usage: () => Promise.resolve({ usage: [CLAUDE, CODEX, GROK] }) });
    await t.bar.refresh();
    const [, codex, grok] = t.panel().agents;
    expect(codex).toMatchObject({ shareText: "12% left", note: "Not current: codex app-server did not answer" });
    expect(grok).toMatchObject({ shareText: "no numbers yet", note: "Not current: grok is not logged in", windows: [] });
    expect(grok?.share).toBeUndefined();
    // The stale row's last known numbers still count in the bar.
    expect(t.titles.at(-1)).toBe("12%");
  });

  test("a usage row with a server line is in the app's language; an older server's text stays as it came", () => {
    setWordsLanguage("zh-Hans");
    const text = "claude could not be started: its files could not be downloaded: offline";
    const line = { code: "claude-download-failed", text, detail: "offline" };
    const row: Usage = { id: "claude", title: "Claude", windows: [], stale: true, error: text, errorLine: line };
    expect(panelAgent(row, T0).note).toBe("数据不是最新：无法启动 Claude：所需文件下载失败：offline");
    const old: Usage = { id: "claude", title: "Claude", windows: [], stale: true, error: text };
    expect(panelAgent(old, T0).note).toBe(`数据不是最新：${text}`);
  });

  test("old numbers without a reason say when they were read", () => {
    const old: Usage = { ...CODEX_FRESH, stale: true, checkedAt: T0 - 25 * MINUTE };
    expect(panelAgent(old, T0).note).toBe("Not current, read 25m ago");
    expect(panelAgent({ ...old, checkedAt: undefined } as unknown as Usage, T0).note).toBe("Not current: no numbers yet");
    expect(panelAgent(CODEX_FRESH, T0).note).toBeUndefined();
  });

  test("a failed refresh drops a row's old server line so its new reason is shown", async () => {
    let fail = false;
    const oldLine = { code: "claude-download-failed", text: "the old download failure", detail: "offline" };
    const row: Usage = { id: "claude", title: "Claude", windows: [], stale: true, error: "the old reason", errorLine: oldLine };
    const t = setup({
      usage: () =>
        fail
          ? Promise.reject(new Error("the server does not answer"))
          : Promise.resolve({ usage: [row] }),
    });
    await t.bar.refresh();
    expect(t.panel().agents[0]?.note).toBe("Not current: the old download failure");
    fail = true;
    await t.bar.refresh();
    expect(t.panel().agents[0]?.note).toBe("Not current: the server does not answer");
  });

  test("when the usage cannot be read, the rows read before stay, each saying why", async () => {
    let fail = false;
    const t = setup({
      usage: () => (fail ? Promise.reject(new Error("the server does not answer")) : Promise.resolve({ usage: [CLAUDE] })),
    });
    await t.bar.refresh();
    fail = true;
    await t.bar.refresh();
    expect(t.panel().agents.map((agent) => [agent.name, agent.shareText, agent.note])).toEqual([
      ["Claude Max", "20% left", "Not current: the server does not answer"],
    ]);
    // With nothing read before, the failure itself is said.
    const first = setup({ usage: () => Promise.reject(new Error("the server does not answer")) });
    await first.bar.refresh();
    expect(first.panel().agents).toEqual([]);
    expect(first.panel().failure).toBe("Not current: the server does not answer");
  });

  test("a row opens its windows one at a time, and a second click closes it", () => {
    expect(toggleOpen(undefined, "claude")).toBe("claude");
    expect(toggleOpen("claude", "codex")).toBe("codex");
    expect(toggleOpen("claude", "claude")).toBeUndefined();
  });
});

describe("the panel's waiting section", () => {
  test("the inbox's items: title and age, the reason, the steps of the task when there is one", async () => {
    const t = setup({ inbox: () => Promise.resolve(INBOX), usage: () => Promise.resolve({ usage: [CLAUDE] }) });
    await t.bar.refresh();
    expect(t.titles.at(-1)).toBe("3 · 20%");
    const [task, question, login] = t.panel().waiting;
    expect(task).toMatchObject({ title: "Review the parser", age: "9m", line: "the review is clean", action: "open-chat", chat: "chat-t1" });
    expect(task?.task?.id).toBe("t1");
    // A question shows its text and its task's steps, and its bar does not pulse.
    expect(question).toMatchObject({ title: "Phone: pair again", line: "Send the summary now?", age: "31m", action: "open-chat", chat: "chat-mail", asking: true });
    expect(question?.task?.id).toBe("t2");
    expect(login).toMatchObject({ title: "Log in to Tailscale", action: "open-login" });
    expect(login?.task).toBeUndefined();
    expect(login?.age).toBeUndefined();
  });

  test("a question whose task the server did not send takes the app's, and shows no steps with neither", () => {
    const bare: Inbox = { items: [{ kind: "question", chat: "chat-mail", question: { id: "q1", text: "Send it?", askedAt: T0 } }] };
    const none = new MenuBar({
      port: { setTitle: () => undefined, setMenu: () => undefined, setPanel: () => undefined },
      readInbox: () => Promise.resolve(bare),
      readUsage: () => undefined,
      open: () => undefined,
      openLink: () => undefined,
      quit: () => undefined,
      clock: manualClock(),
      log: () => undefined,
    });
    none.inboxRead(bare);
    expect(none.model().waiting[0]).toMatchObject({ title: "Send it?" });
    expect(none.model().waiting[0]?.line).toBeUndefined();
    expect(none.model().waiting[0]?.task).toBeUndefined();
    const given = new MenuBar({
      port: { setTitle: () => undefined, setMenu: () => undefined, setPanel: () => undefined },
      readInbox: () => Promise.resolve(bare),
      readUsage: () => undefined,
      taskOfChat: (chat) => (chat === "chat-mail" ? WORKING_TASK : undefined),
      open: () => undefined,
      openLink: () => undefined,
      quit: () => undefined,
      clock: manualClock(),
      log: () => undefined,
    });
    given.inboxRead(bare);
    expect(given.model().waiting[0]).toMatchObject({ title: "Phone: pair again", line: "Send it?" });
    expect(given.model().waiting[0]?.task?.id).toBe("t2");
  });

  test("a task in review is not waiting: it is not counted or listed", async () => {
    const inbox: Inbox = {
      items: [
        { kind: "task", task: { id: "t-r", title: "Reviewed", owner: { type: "project", id: "web" }, state: "working", step: "review", queue: "default", chat: "t-r", createdAt: 1, updatedAt: 2 } },
        { kind: "question", chat: "chat-mail", question: { id: "q1", text: "Send the summary now?", askedAt: 1 } },
      ],
    };
    const t = setup({ inbox: () => Promise.resolve(inbox) });
    await t.bar.refresh();
    expect(t.titles.at(-1)).toBe("1");
    expect(t.panel().waiting.map((item) => item.title)).toEqual(["Send the summary now?"]);
    t.bar.inboxRead(inbox);
    expect(t.panel().waiting.map((item) => item.title)).toEqual(["Send the summary now?"]);
  });

  test("at most eight items are listed, and the title counts all of them", async () => {
    const many: Inbox = {
      items: Array.from({ length: 11 }, (_, index) => ({
        kind: "question" as const,
        chat: `chat-${index}`,
        question: { id: `q${index}`, text: `Question ${index}`, askedAt: T0 },
      })),
    };
    const t = setup({ inbox: () => Promise.resolve(many) });
    await t.bar.refresh();
    expect(TRAY_ITEMS).toBe(8);
    expect(t.panel().waiting).toHaveLength(8);
    expect(t.titles.at(-1)).toBe("11");
    expect(labels(t.menu()).filter((label) => label.startsWith("Question"))).toHaveLength(8);
  });

  test("with nothing waiting and no usage the panel has neither section", async () => {
    const t = setup({ inbox: () => undefined, usage: () => undefined });
    await t.bar.refresh();
    expect(t.titles.at(-1)).toBe("");
    expect(t.panel()).toEqual({ title: "", waiting: [], agents: [] });
  });

  test("the title is the count and the least share, with a part left out when it is missing", () => {
    expect(barTitle(3, [CLAUDE, CODEX_FRESH])).toBe("3 · 12%");
    expect(barTitle(0, [CODEX_FRESH])).toBe("12%");
    expect(barTitle(2, [])).toBe("2");
    expect(barTitle(0, [])).toBe("");
  });
});

describe("a question of the server in the menu bar", () => {
  const item = (question: Question, task?: TaskSummary): InboxItem =>
    task === undefined ? { kind: "question", chat: "bot-ada", question } : { kind: "question", chat: "bot-ada", question, task };

  test("the entry and the panel show its title, not its rows, in English and in Chinese", () => {
    expect(itemEntry(item(SERVER_QUESTION))).toMatchObject({ label: "Add this project?" });
    expect(panelItem(item(SERVER_QUESTION), T0)).toMatchObject({ title: "Add this project?" });
    setWordsLanguage("zh-Hans");
    expect(itemEntry(item(SERVER_QUESTION))).toMatchObject({ label: "添加这个项目？" });
    expect(panelItem(item(SERVER_QUESTION), T0)).toMatchObject({ title: "添加这个项目？" });
  });

  test("the panel's second line with its task known is the title in the language in use", () => {
    expect(panelItem(item(SERVER_QUESTION, WORKING_TASK), T0)).toMatchObject({ title: "Phone: pair again", line: "Add this project?" });
    setWordsLanguage("zh-Hans");
    expect(panelItem(item(SERVER_QUESTION, WORKING_TASK), T0)).toMatchObject({ title: "Phone: pair again", line: "添加这个项目？" });
  });
});

describe("a task that changed files only the person accepts", () => {
  test("the panel's row and the native menu's entry say only that it waits for acceptance", () => {
    const item: InboxItem = {
      kind: "task",
      task: { ...WORKING_TASK, state: "pending", reason: "changes files only the person accepts: docs/adr/0002-core-boundary.md" },
    };
    expect(panelItem(item, T0).line).toBe("waiting for you to accept the task");
    expect(itemEntry(item)).toMatchObject({ label: "Phone: pair again · waiting for you to accept the task" });
  });
});

describe("what a choice does, and the native menu", () => {
  test("each choice opens its page, and the login opens the browser from a fresh read", async () => {
    const t = setup({ inbox: () => Promise.resolve(INBOX) });
    t.bar.choose("open-chat", { chat: "chat-mail" });
    t.bar.choose("open-inbox", undefined);
    t.bar.choose("open-settings", undefined);
    t.bar.choose("open-login", { url: "file:///etc/passwd" });
    t.bar.choose("quit", undefined);
    expect(await t.firstLink).toBe("https://login.tailscale.com/a/abc");
    expect(t.links).toEqual(["https://login.tailscale.com/a/abc"]);
    expect(t.opened).toEqual([{ page: "chat", chat: "chat-mail" }, { page: "inbox" }, { page: "settings" }]);
    expect(t.quits()).toBe(1);
  });

  test("once an update waits, the native menu offers Restart to update above Quit, and choosing it restarts", () => {
    const t = setup({});
    const labels = (): string[] => t.menu().map((entry) => (entry.type === "divider" ? "-" : entry.label));
    expect(labels()).toEqual(["Open operad", "Settings", "Quit operad"]);
    t.bar.setUpdateReady(true);
    expect(labels()).toEqual(["Open operad", "Settings", "Restart to update", "Quit operad"]);
    t.bar.choose("restart-to-update", undefined);
    expect(t.restarts()).toBe(1);
    expect(t.quits()).toBe(0);
  });

  test("a read of the inbox that fails leaves what the menu shows", async () => {
    let fail = false;
    const t = setup({ inbox: () => (fail ? Promise.reject(new Error("the server does not answer")) : Promise.resolve(INBOX)) });
    await t.bar.refresh();
    const before = t.panel().waiting.length;
    expect(before).toBeGreaterThan(0);
    fail = true;
    await t.bar.refresh();
    expect(t.panel().waiting.length).toBe(before);
  });

  test("choosing the login entry opens nothing when the read fails or there is no server", async () => {
    const absent = setup({ inbox: () => undefined });
    absent.bar.choose("open-login", undefined);
    expect(absent.links).toEqual([]);

    let failRead: (error: Error) => void = () => undefined;
    let reads = 0;
    const failed = setup({
      inbox: () =>
        new Promise<Inbox>((_, reject) => {
          reads += 1;
          failRead = reject;
        }),
    });
    failed.bar.choose("open-login", undefined);
    expect(reads).toBe(1);
    failRead(new Error("the server does not answer"));
    await Promise.resolve();
    await Promise.resolve();
    expect(failed.links).toEqual([]);
  });

  test("the login entry holds its action and no URL", () => {
    const login = INBOX.items.find((item) => item.kind === "login");
    expect(login).toBeDefined();
    if (login === undefined) return;
    const entry = itemEntry(login);
    expect(entry).toEqual({ type: "normal", label: "Log in to Tailscale", action: "open-login" });
    expect(entry.type === "normal" ? entry.data : undefined).toBeUndefined();
  });

  test("the native menu has the waiting items and the three entries, and nothing of the usage", async () => {
    const t = setup({ inbox: () => Promise.resolve(INBOX), usage: () => Promise.resolve({ usage: [CLAUDE, GROK] }) });
    await t.bar.refresh();
    const chosen: { action: string; data: unknown }[] = [];
    const menu = nativeMenu(t.menu(), (action, data) => chosen.push({ action, data }));
    const plain = (items: readonly NativeMenuItem[]): unknown[] =>
      items.map((item) =>
        "type" in item
          ? "—"
          : {
              label: item.label,
              ...(item.role === undefined ? {} : { role: item.role }),
              ...(item.shortcut === undefined ? {} : { shortcut: item.shortcut }),
              ...(item.onSelect === undefined ? {} : { selects: true }),
            },
      );
    expect(plain(menu)).toEqual([
      { label: "Review the parser · the review is clean", selects: true },
      { label: "Send the summary now?", selects: true },
      { label: "Log in to Tailscale", selects: true },
      "—",
      { label: "Open operad", shortcut: "mod+o", selects: true },
      { label: "Settings", shortcut: "mod+,", selects: true },
      { label: "Quit operad", role: "quit", shortcut: "mod+q" },
    ]);
    for (const at of [0, 1, 5]) {
      const item = menu[at];
      if (item !== undefined && !("type" in item)) item.onSelect?.();
    }
    expect(chosen).toEqual([
      { action: "open-chat", data: { chat: "chat-t1" } },
      { action: "open-chat", data: { chat: "chat-mail" } },
      { action: "open-settings", data: undefined },
    ]);
  });

  test("with nothing waiting the native menu is the three entries alone", async () => {
    const t = setup({});
    await t.bar.refresh();
    expect(labels(t.menu())).toEqual(["Open operad", "Settings", "Quit operad"]);
  });
});

describe("reading", () => {
  test("reads again on its clock's timers and when the panel opens, and has no timer of its own", async () => {
    const t = setup({ usage: () => Promise.resolve({ usage: [CLAUDE] }) });
    t.bar.start();
    expect(t.reads()).toEqual({ inbox: 1, usage: 1 });
    expect(t.clock.pending()).toEqual([INBOX_READ_MS, USAGE_READ_MS]);
    t.clock.advance(INBOX_READ_MS);
    expect(t.reads()).toEqual({ inbox: 2, usage: 1 });
    t.clock.advance(USAGE_READ_MS - INBOX_READ_MS);
    expect(t.reads().usage).toBe(2);
    // Times in the panel are from the clock: five minutes on, the reset is five minutes nearer.
    await t.bar.opened();
    expect(t.reads()).toMatchObject({ usage: 3 });
    expect(t.panel().agents[0]?.reset).toBe("3d 23h");
    t.bar.dispose();
    expect(t.clock.pending()).toEqual([]);
  });

  test("an inbox read elsewhere shows at once, without reading again", () => {
    const t = setup({});
    t.bar.inboxRead(INBOX);
    expect(t.titles.at(-1)).toBe("3");
    expect(t.panel().waiting).toHaveLength(3);
    expect(t.reads()).toEqual({ inbox: 0, usage: 0 });
  });

  test("a span reads as minutes, hours or days", () => {
    expect([span(0), span(45 * MINUTE), span(2 * HOUR), span(26 * HOUR + 10 * MINUTE), span(-5)]).toEqual(["0m", "45m", "2h", "1d 2h", "0m"]);
  });
});

describe("where the panel goes", () => {
  const PRIMARY: ScreenArea = {
    bounds: { origin: { x: 0, y: 0 }, size: { width: 1440, height: 900 } },
    visibleBounds: { origin: { x: 0, y: 25 }, size: { width: 1440, height: 850 } },
  };
  /** A second display to the right of the primary one, and one above-left with negative coordinates. */
  const RIGHT: ScreenArea = {
    bounds: { origin: { x: 1440, y: 0 }, size: { width: 1920, height: 1080 } },
    visibleBounds: { origin: { x: 1440, y: 25 }, size: { width: 1920, height: 1030 } },
  };
  const LEFT: ScreenArea = {
    bounds: { origin: { x: -1280, y: -200 }, size: { width: 1280, height: 1024 } },
    visibleBounds: { origin: { x: -1280, y: -175 }, size: { width: 1280, height: 999 } },
  };
  const size = { width: PANEL_WIDTH, height: 300 };
  const icon = (x: number, y = 0) => ({ origin: { x, y }, size: { width: 80, height: 24 } });

  test("in the middle of the screen it is centered under the icon", () => {
    expect(placePanel(icon(700), size, [PRIMARY])).toEqual({ x: 740 - PANEL_WIDTH / 2, y: 30, maxHeight: 875 - 8 - 30, anchor: "top", edge: 30 });
  });

  test("at the right edge it stays on the screen, a gap from the edge", () => {
    const place = placePanel(icon(1400), size, [PRIMARY]);
    expect(place.x).toBe(1440 - 8 - PANEL_WIDTH);
    // Wide enough for the usage rows with a bar of 72: the app's own tests draw it at this width.
    expect(PANEL_WIDTH).toBe(408);
    expect(place.y).toBe(30);
  });

  test("at the left edge it stays on the screen too", () => {
    expect(placePanel(icon(0), size, [PRIMARY]).x).toBe(8);
  });

  test("on a second display to the right it stays on that display", () => {
    const middle = placePanel(icon(2000), size, [PRIMARY, RIGHT]);
    expect(middle.x).toBe(2040 - PANEL_WIDTH / 2);
    const edge = placePanel(icon(3300), size, [PRIMARY, RIGHT]);
    expect(edge.x).toBe(3360 - 8 - PANEL_WIDTH);
    // An icon at the left end of the second display does not slide the panel onto the first.
    expect(placePanel(icon(1440), size, [PRIMARY, RIGHT]).x).toBe(1448);
  });

  test("on a display at negative coordinates it is placed in them", () => {
    const place = placePanel(icon(-100, -200), size, [PRIMARY, LEFT]);
    expect(place.x).toBe(-8 - PANEL_WIDTH);
    expect(place.y).toBe(-170);
  });

  test("an icon at the bottom of the screen puts the panel over it, and the bottom edge stays when its height changes", () => {
    const place = placePanel(icon(700, 876), size, [PRIMARY]);
    expect(place.anchor).toBe("bottom");
    expect(place.y + size.height).toBe(876 - 6);
    expect(topFor(place, 300)).toBe(place.y);
    expect(topFor(place, 400) + 400).toBe(place.edge);
  });

  test("a panel taller than the room is limited to it, from the top it hangs by", () => {
    const place = placePanel(icon(700), size, [PRIMARY]);
    expect(place.maxHeight).toBe(875 - 8 - 30);
    expect(topFor(place, 200)).toBe(30);
    expect(topFor(place, 5000)).toBe(30);
  });

  test("the card, at the most the place allows, lies inside the usable part: under the icon and over it", () => {
    const area = PRIMARY.visibleBounds;
    const top = area.origin.y;
    const bottom = area.origin.y + area.size.height;
    for (const place of [placePanel(icon(700), size, [PRIMARY]), placePanel(icon(700, 876), size, [PRIMARY])]) {
      for (const height of [100, place.maxHeight, 5000]) {
        const card = Math.min(height, place.maxHeight);
        const from = topFor(place, card);
        expect(from).toBeGreaterThanOrEqual(top);
        expect(from + card).toBeLessThanOrEqual(bottom);
      }
    }
  });

  test("an icon on no display is put on the nearest one", () => {
    expect(placePanel(icon(5000), size, [PRIMARY, RIGHT]).x).toBe(3360 - 8 - PANEL_WIDTH);
  });
});

describe("the panel's window", () => {
  test("is a popup that closes on losing the focus (Escape is the panel's own key), with no frame, no shadow of its own and no taskbar button", () => {
    expect(PANEL_WINDOW).toMatchObject({ kind: "popup", closeOnEscape: false, closeOnBlur: true, frame: "none", transparent: true, shadow: false, taskbar: false });
  });
});

describe("a click on the icon", () => {
  test("opens the panel, closes it when open, and does not reopen it at the click that closed it by losing the focus", () => {
    const clock = manualClock();
    const toggle = new PanelToggle(clock);
    expect(toggle.clicked(false)).toBe("open");
    expect(toggle.clicked(true)).toBe("close");
    // The panel lost the focus (the click on the icon) and closed a moment before the click arrived.
    toggle.closed();
    clock.advance(CLOSED_BY_CLICK_MS - 1);
    expect(toggle.clicked(false)).toBe("none");
    clock.advance(1);
    expect(toggle.clicked(false)).toBe("open");
  });

  test("a click after a click elsewhere closed the panel opens it again, once the closing click's moment is past", () => {
    const clock = manualClock();
    const toggle = new PanelToggle(clock);
    toggle.closed();
    clock.advance(CLOSED_BY_CLICK_MS);
    expect(toggle.clicked(false)).toBe("open");
  });
});

describe("overlapping reads", () => {
  function later<T>() {
    let resolve: (value: T) => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    const promise = new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  }

  test("a slower earlier inbox read does not overwrite the fresh one", async () => {
    const slow = later<Inbox>();
    const fresh = later<Inbox>();
    const answers = [slow, fresh];
    let at = 0;
    const t = setup({ inbox: () => answers[at++]?.promise });
    // One read is out; the panel opens and reads again.
    const first = t.bar.refresh();
    const second = t.bar.refresh();
    fresh.resolve({ items: [] });
    await second;
    expect(t.panel().waiting.length).toBe(0);
    slow.resolve({ items: [{ kind: "task", task: WORKING_TASK }] });
    await first;
    // The old answer came last and was dropped.
    expect(t.panel().waiting.length).toBe(0);
  });

  test("the inbox the menu bar and the app are given is the accepted one: an older read ending last is not passed on", async () => {
    const slow = later<Inbox>();
    const fresh = later<Inbox>();
    const answers = [slow, fresh];
    let at = 0;
    const told: number[] = [];
    const held = new HeldInbox((inbox) => {
      told.push(inbox.items.length);
      bar.inboxRead(inbox);
    });
    const bar: MenuBar = new MenuBar({
      port: { setTitle: () => undefined, setMenu: () => undefined, setPanel: () => undefined },
      readInbox: () => held.read(() => answers[at++]?.promise),
      readUsage: () => undefined,
      open: () => undefined,
      openLink: () => undefined,
      quit: () => undefined,
      clock: manualClock(),
      log: () => undefined,
    });
    const first = bar.refresh();
    const second = bar.refresh();
    fresh.resolve({ items: [] });
    await second;
    slow.resolve({ items: [{ kind: "task", task: WORKING_TASK }] });
    await first;
    expect(told).toEqual([0]);
  });

  test("a slower earlier usage read does not overwrite the fresh one, and an earlier failure does not mark it stale", async () => {
    const slow = later<UsageList>();
    const fresh = later<UsageList>();
    const answers = [slow, fresh];
    let at = 0;
    const t = setup({ usage: () => answers[at++]?.promise });
    const first = t.bar.refresh();
    const second = t.bar.refresh();
    fresh.resolve({ usage: [CODEX_FRESH] });
    await second;
    expect(t.panel().agents.map((agent) => agent.id)).toEqual(["codex"]);
    slow.resolve({ usage: [CLAUDE] });
    await first;
    expect(t.panel().agents.map((agent) => agent.id)).toEqual(["codex"]);

    const late = later<UsageList>();
    const newer = later<UsageList>();
    const more = [late, newer];
    let index = 0;
    const u = setup({ usage: () => more[index++]?.promise });
    const a = u.bar.refresh();
    const b = u.bar.refresh();
    newer.resolve({ usage: [CODEX_FRESH] });
    await b;
    late.reject(new Error("the server does not answer"));
    await a;
    expect(u.panel().failure).toBeUndefined();
    expect(u.panel().agents[0]?.note).toBeUndefined();
  });
});

describe("the icon", () => {
  test("is the mark of the board, an SVG the menu bar draws in its own color", () => {
    const text = decodeURIComponent(trayIconSource().slice("data:image/svg+xml,".length));
    expect(text).toContain('stroke-width="1.8"');
    expect(text).not.toContain("currentColor");
    expect(text.match(/<circle/g)?.length).toBe(6);
  });

  test("is drawn black for a light system and white for a dark one, where the system does not tint it", () => {
    const colors = (scheme: "light" | "dark"): string[] => {
      const text = decodeURIComponent(trayIconSource(scheme).slice("data:image/svg+xml,".length));
      return [...new Set([...text.matchAll(/stroke="(#[0-9a-f]{6})"|stroke:(#[0-9a-f]{6})/gi)].map((m) => (m[1] ?? m[2] ?? "").toLowerCase()))];
    };
    expect(colors("light")).toEqual(["#000000"]);
    expect(colors("dark")).toEqual(["#ffffff"]);
    expect(trayIconSource()).toBe(trayIconSource("light"));
  });
});

test("the scrolling part of the card is what the cap leaves above the card's padding and the foot rows", () => {
  expect(scrollMax(400)).toBe(400 - 12 - 97);
  expect(scrollMax(100)).toBe(0);
});

test("a call that throws or rejects is caught and dropped, and the next call runs", async () => {
  let rejectCall: (reason: unknown) => void = () => undefined;
  const pending = new Promise<never>((_resolve, reject) => {
    rejectCall = reject;
  });
  let caught = 0;
  const watched = Object.assign(pending, {
    catch(onrejected?: ((reason: unknown) => unknown) | null): Promise<unknown> {
      caught += 1;
      return Promise.prototype.catch.call(pending, onrejected);
    },
  });
  expect(() => dropFailure(() => watched)).not.toThrow();
  expect(caught).toBe(1);
  rejectCall(new Error("no answer"));
  await Promise.resolve();
  await Promise.resolve();
  expect(() => dropFailure(() => {
    throw new Error("no answer");
  })).not.toThrow();
  let calls = 0;
  dropFailure(() => {
    calls += 1;
  });
  expect(calls).toBe(1);
});

test("the menu bar reads the usage again when told a reading ended, and no inbox", async () => {
  let left: readonly Usage[] = [];
  const w = setup({ usage: () => Promise.resolve({ usage: left }) });
  left = [{ id: "codex", title: "Codex", windows: [{ label: "5h", leftPercent: 40 }], stale: false }];
  await w.bar.usageMoved();
  expect(w.panel().agents.map((agent) => agent.shareText)).toEqual(["40% left"]);
  expect(w.reads()).toEqual({ inbox: 0, usage: 1 });
});
