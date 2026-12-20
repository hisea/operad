import { describe, expect, test } from "bun:test";
import type { Inbox, TaskList, Usage, UsageList } from "../../src/api/operad-api";
import {
  INBOX_READ_MS,
  MenuBar,
  USAGE_READ_MS,
  itemEntry,
  nativeMenu,
  span,
  type MenuClock,
  type NativeMenuItem,
  type TrayEntry,
} from "../../src/logic/tray";
import type { OpenTarget } from "../../src/logic/host";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The clock's time when a test starts. */
const T0 = 1_000 * HOUR;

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
        updatedAt: 2,
      },
    },
    { kind: "question", chat: "chat-mail", question: { id: "q1", text: "Send the summary now?", askedAt: 1 } },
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
  readonly working?: () => Promise<TaskList> | undefined;
  readonly usage?: () => Promise<UsageList> | undefined;
}) {
  const titles: string[] = [];
  let menu: readonly TrayEntry[] = [];
  const opened: OpenTarget[] = [];
  const links: string[] = [];
  let linked: (url: string) => void = () => undefined;
  const firstLink = new Promise<string>((resolve) => (linked = resolve));
  let quits = 0;
  let inboxReads = 0;
  let usageReads = 0;
  const clock = manualClock();
  const bar = new MenuBar({
    port: { setTitle: (title) => titles.push(title), setMenu: (entries) => (menu = entries) },
    // The app's owner of the held inbox gives the menu bar what it reads; the menu bar does not keep it itself.
    readInbox: () => {
      inboxReads += 1;
      return (options.inbox ?? (() => Promise.resolve({ items: [] })))()?.then((inbox) => {
        bar.inboxRead(inbox);
        return inbox;
      });
    },
    readWorking: () => (options.working ?? (() => Promise.resolve({ tasks: [] })))(),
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
    clock,
    log: () => undefined,
  });
  return {
    bar,
    clock,
    titles,
    menu: () => menu,
    opened,
    links,
    firstLink,
    quits: () => quits,
    reads: () => ({ inbox: inboxReads, usage: usageReads }),
  };
}

describe("the menu bar", () => {
  test("shows the tightest window of all agents in the bar, and one row per agent with its tightest window", async () => {
    const t = setup({ usage: () => Promise.resolve({ usage: [CLAUDE, CODEX_FRESH] }) });
    await t.bar.refresh();
    // Codex's 5h window has the least left of every agent's windows.
    expect(t.titles.at(-1)).toBe("12%");
    const rows = t.menu().filter((entry) => entry.type === "normal" && entry.submenu !== undefined);
    expect(labels(rows)).toEqual([
      "Claude Max ▰▰▱▱▱▱▱▱▱▱ 7d opus 20% left · resets in 4d",
      "Codex Plus ▰▱▱▱▱▱▱▱▱▱ 5h 12% left · resets in 40m",
    ]);
    // Its other windows and when they were read are in the row's submenu.
    const claude = rows[0];
    expect(claude?.type === "normal" ? labels(claude.submenu ?? []) : []).toEqual([
      "5h 60% left · resets in 2h 5m",
      "7d 45% left · resets in 3d",
      "7d opus 20% left · resets in 4d",
      "read 3m ago",
    ]);
  });

  test("a subscription added through a project queue shows as its own row", async () => {
    const opencodeGo: Usage = {
      id: "opencode-go",
      title: "OpenCode Go",
      windows: [{ label: "5h", leftPercent: 80, resetsAt: T0 + 2 * HOUR }],
      tightest: { label: "5h", leftPercent: 80, resetsAt: T0 + 2 * HOUR },
      checkedAt: T0 - MINUTE,
      stale: false,
    };
    const freshGrok: Usage = {
      id: "grok",
      title: "Grok",
      windows: [{ label: "1d", leftPercent: 40, resetsAt: T0 + HOUR }],
      tightest: { label: "1d", leftPercent: 40, resetsAt: T0 + HOUR },
      checkedAt: T0 - MINUTE,
      stale: false,
    };
    const t = setup({ usage: () => Promise.resolve({ usage: [opencodeGo, freshGrok] }) });
    await t.bar.refresh();
    expect(labels(t.menu())).toContain("OpenCode Go ▰▰▰▰▰▰▰▰▱▱ 5h 80% left · resets in 2h");
    expect(labels(t.menu())).toContain("Grok ▰▰▰▰▱▱▱▱▱▱ 1d 40% left · resets in 1h");
    const rows = t.menu().filter((entry) => entry.type === "normal" && entry.submenu !== undefined);
    expect(rows.map((entry) => (entry.type === "normal" ? entry.label : ""))).toEqual([
      "OpenCode Go ▰▰▰▰▰▰▰▰▱▱ 5h 80% left · resets in 2h",
      "Grok ▰▰▰▰▱▱▱▱▱▱ 1d 40% left · resets in 1h",
    ]);
  });

  test("the bar also says how many things wait, and the inbox opens each", async () => {
    const t = setup({ inbox: () => Promise.resolve(INBOX), usage: () => Promise.resolve({ usage: [CLAUDE] }) });
    await t.bar.refresh();
    expect(t.titles.at(-1)).toBe("3 · 20%");
    expect(labels(t.menu()).slice(0, 4)).toEqual(["Inbox (3)", "Review the parser · the review is clean", "Send the summary now?", "Log in to Tailscale"]);
    expect(labels(t.menu()).slice(-3)).toEqual(["—", "Open operad", "Quit operad"]);
    t.bar.choose("open-chat", { chat: "chat-mail" });
    t.bar.choose("open-inbox", undefined);
    t.bar.choose("open-login", { url: "file:///etc/passwd" });
    t.bar.choose("quit", undefined);
    expect(await t.firstLink).toBe("https://login.tailscale.com/a/abc");
    expect(t.links).toEqual(["https://login.tailscale.com/a/abc"]);
    expect(t.opened).toEqual([{ page: "chat", chat: "chat-mail" }, { page: "inbox" }]);
    expect(t.quits()).toBe(1);
  });

  test("a stale or failed source keeps its row and says why", async () => {
    const t = setup({ usage: () => Promise.resolve({ usage: [CLAUDE, CODEX, GROK] }) });
    await t.bar.refresh();
    expect(labels(t.menu()).filter((label) => /Codex|Grok|Not current/.test(label))).toEqual([
      "Codex Plus ▰▱▱▱▱▱▱▱▱▱ 5h 12% left · resets in 40m",
      "  Not current: codex app-server did not answer",
      "Grok · no numbers yet",
      "  Not current: grok is not logged in",
    ]);
    // The stale row's last known numbers still count in the bar.
    expect(t.titles.at(-1)).toBe("12%");
  });

  test("when the usage cannot be read, the rows read before stay, each saying why", async () => {
    let fail = false;
    const t = setup({
      usage: () => (fail ? Promise.reject(new Error("the server does not answer")) : Promise.resolve({ usage: [CLAUDE] })),
    });
    await t.bar.refresh();
    fail = true;
    await t.bar.refresh();
    expect(labels(t.menu()).filter((label) => /Claude|Not current/.test(label))).toEqual([
      "Claude Max ▰▰▱▱▱▱▱▱▱▱ 7d opus 20% left · resets in 4d",
      "  Not current: the server does not answer",
    ]);
    // With nothing read before, the failure itself is said.
    const first = setup({ usage: () => Promise.reject(new Error("the server does not answer")) });
    await first.bar.refresh();
    expect(labels(first.menu())).toContain("Not current: the server does not answer");
  });

  test("reads again on its clock's timers and when the menu opens", async () => {
    const t = setup({ usage: () => Promise.resolve({ usage: [CLAUDE] }) });
    t.bar.start();
    expect(t.reads()).toEqual({ inbox: 1, usage: 1 });
    expect(t.clock.pending()).toEqual([INBOX_READ_MS, USAGE_READ_MS]);
    t.clock.advance(INBOX_READ_MS);
    expect(t.reads()).toEqual({ inbox: 2, usage: 1 });
    t.clock.advance(USAGE_READ_MS - INBOX_READ_MS);
    expect(t.reads().usage).toBe(2);
    // Times in the menu are from the clock: five minutes on, the reset is five minutes nearer.
    await t.bar.opened();
    expect(t.reads().usage).toBe(3);
    const claude = t.menu().find((entry) => entry.type === "normal" && entry.label.startsWith("Claude"));
    expect(claude?.type === "normal" ? claude.label : "").toEndWith("resets in 3d 23h");
    t.bar.dispose();
    expect(t.clock.pending()).toEqual([]);
  });

  test("shows a task in review under Working with 'in review', and leaves other working tasks out", async () => {
    const working: TaskList = {
      tasks: [
        {
          id: "t-review",
          title: "Reviewed change",
          owner: { type: "project", id: "web" },
          state: "working",
          step: "review",
          queue: "default",
          chat: "t-review",
          createdAt: 1,
          updatedAt: 2,
        },
        {
          id: "t-work",
          title: "Ordinary work",
          owner: { type: "project", id: "web" },
          state: "working",
          step: "work",
          queue: "default",
          chat: "t-work",
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    };
    const t = setup({ working: () => Promise.resolve(working) });
    await t.bar.refresh();
    expect(labels(t.menu())).toEqual(["Inbox", "Working", "Reviewed change · in review", "—", "Open operad", "Quit operad"]);
    t.bar.choose("open-chat", { chat: "t-review" });
    expect(t.opened).toEqual([{ page: "chat", chat: "t-review" }]);
  });

  test("a task in review is not counted or listed as waiting in the inbox rows", async () => {
    const inbox: Inbox = {
      items: [
        { kind: "task", task: { id: "t-r", title: "Reviewed", owner: { type: "project", id: "web" }, state: "working", step: "review", queue: "default", chat: "t-r", createdAt: 1, updatedAt: 2 } },
        { kind: "question", chat: "chat-mail", question: { id: "q1", text: "Send the summary now?", askedAt: 1 } },
      ],
    };
    const t = setup({ inbox: () => Promise.resolve(inbox) });
    await t.bar.refresh();
    expect(t.titles.at(-1)).toBe("1");
    expect(labels(t.menu()).slice(0, 2)).toEqual(["Inbox (1)", "Send the summary now?"]);
    t.bar.inboxRead(inbox);
    expect(labels(t.menu()).slice(0, 2)).toEqual(["Inbox (1)", "Send the summary now?"]);
  });

  test("a read of the inbox that fails leaves what the menu shows", async () => {
    let fail = false;
    const t = setup({ inbox: () => (fail ? Promise.reject(new Error("the server does not answer")) : Promise.resolve(INBOX)) });
    await t.bar.refresh();
    const before = labels(t.menu());
    expect(before[0]).toBe("Inbox (3)");
    fail = true;
    await t.bar.refresh();
    expect(labels(t.menu())).toEqual(before);
  });

  test("with no server nothing waits and no agent is shown", async () => {
    const t = setup({ inbox: () => undefined, usage: () => undefined });
    await t.bar.refresh();
    expect(t.titles.at(-1)).toBe("");
    expect(labels(t.menu())).toEqual(["Inbox", "—", "Open operad", "Quit operad"]);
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
});

describe("the menu's parts", () => {
  test("a span reads as minutes, hours or days", () => {
    expect([span(0), span(45 * MINUTE), span(2 * HOUR), span(26 * HOUR + 10 * MINUTE), span(-5)]).toEqual(["0m", "45m", "2h", "1d 2h", "0m"]);
  });

  test("the login entry holds its action and no URL", () => {
    const login = INBOX.items.find((item) => item.kind === "login");
    expect(login).toBeDefined();
    if (login === undefined) return;
    const entry = itemEntry(login);
    expect(entry).toEqual({ type: "normal", label: "Log in to Tailscale", action: "open-login" });
    expect(entry.type === "normal" ? entry.data : undefined).toBeUndefined();
  });

  test("the menu goes to Native Shell's tray: a chosen entry names its action, lines only say, quit is the tray's own", async () => {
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
              ...(item.disabled === true ? { disabled: true } : {}),
              ...(item.onSelect === undefined ? {} : { selects: true }),
              ...(item.submenu === undefined ? {} : { submenu: plain(item.submenu) }),
            },
      );
    expect(plain(menu)).toEqual([
      { label: "Inbox (3)", selects: true },
      { label: "Review the parser · the review is clean", selects: true },
      { label: "Send the summary now?", selects: true },
      { label: "Log in to Tailscale", selects: true },
      "—",
      { label: "resets in", disabled: true },
      {
        label: "Claude Max ▰▰▱▱▱▱▱▱▱▱ 7d opus 20% left · resets in 4d",
        submenu: [
          { label: "5h 60% left · resets in 2h 5m", disabled: true },
          { label: "7d 45% left · resets in 3d", disabled: true },
          { label: "7d opus 20% left · resets in 4d", disabled: true },
          { label: "read 3m ago", disabled: true },
        ],
      },
      { label: "Grok · no numbers yet", submenu: [{ label: "Not current: grok is not logged in", disabled: true }] },
      { label: "  Not current: grok is not logged in", disabled: true },
      "—",
      { label: "Open operad", shortcut: "mod+o", selects: true },
      { label: "Quit operad", role: "quit", shortcut: "mod+q" },
    ]);
    for (const at of [1, 2]) {
      const item = menu[at];
      if (item !== undefined && !("type" in item)) item.onSelect?.();
    }
    expect(chosen).toEqual([
      { action: "open-chat", data: { chat: "chat-t1" } },
      { action: "open-chat", data: { chat: "chat-mail" } },
    ]);
  });

  test("an inbox read elsewhere shows at once, without reading again", () => {
    const t = setup({});
    t.bar.inboxRead(INBOX);
    expect(t.titles.at(-1)).toBe("3");
    expect(labels(t.menu())[0]).toBe("Inbox (3)");
    expect(t.reads()).toEqual({ inbox: 0, usage: 0 });
  });

  test("the usage section's time column has the 'resets in' heading when usage rows exist", async () => {
    const withUsage = setup({ usage: () => Promise.resolve({ usage: [CLAUDE] }) });
    await withUsage.bar.refresh();
    expect(labels(withUsage.menu())).toEqual([
      "Inbox",
      "—",
      "resets in",
      "Claude Max ▰▰▱▱▱▱▱▱▱▱ 7d opus 20% left · resets in 4d",
      "—",
      "Open operad",
      "Quit operad",
    ]);
    const empty = setup({ usage: () => Promise.resolve({ usage: [] }) });
    await empty.bar.refresh();
    expect(labels(empty.menu())).not.toContain("resets in");
  });
});
