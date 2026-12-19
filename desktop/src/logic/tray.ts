import type { Inbox, InboxItem, TaskList, TaskSummary, Usage, UsageList, UsageWindow } from "../api/operad-api";
import { messageOf, type OpenTarget } from "./host";
import { LOGIN_ITEM, openInboxLink } from "./links";
import { isReviewStep, taskNote } from "./tasks";
import { STATE_WORDS, WORDS } from "./words";

/** One entry of the menu bar's menu; `nativeMenu` turns it into nsh's tray menu, `menuConfig` into plain data. */
export type TrayEntry =
  | { readonly type: "divider" }
  | {
      readonly type: "normal";
      readonly label: string;
      readonly action?: string;
      readonly data?: { readonly chat: string };
      /** False for a line that only says something. */
      readonly enabled?: boolean;
      readonly submenu?: readonly TrayEntry[];
    };

/** What the menu bar shows on: the app's tray, or a fake in a test. */
export interface TrayPort {
  setTitle(title: string): void;
  setMenu(entries: readonly TrayEntry[]): void;
}

/** The time and the timers the menu bar runs on; a test passes a manual clock. */
export interface MenuClock {
  now(): number;
  setTimeout(tick: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemMenuClock: MenuClock = {
  now: () => Date.now(),
  setTimeout: (tick, ms) => setTimeout(tick, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** How often the inbox is read. The server has no stream of the inbox. */
export const INBOX_READ_MS = 30_000;
/** How often the agents' usage is read; each read asks every provider. */
export const USAGE_READ_MS = 5 * 60_000;
/** The most inbox items the menu lists. */
export const TRAY_ITEMS = 8;
/** The longest label of an item. */
const LABEL_MAX = 60;
/** How many cells the bar of a share has. */
const BAR_CELLS = 10;

export interface MenuBarOptions {
  readonly port: TrayPort;
  /** Reads the inbox of the server in use, or undefined when there is none. */
  readonly readInbox: () => Promise<Inbox> | undefined;
  /** Reads the working tasks, for the tasks in review; undefined when there is no server. */
  readonly readWorking?: () => Promise<TaskList> | undefined;
  /** Reads the agents' usage from the server in use, or undefined when there is none. */
  readonly readUsage: () => Promise<UsageList> | undefined;
  readonly open: (target: OpenTarget) => void;
  /** Opens a link in the browser; only the https link the server gives for an inbox item reaches it. */
  readonly openLink: (url: string) => void;
  readonly quit: () => void;
  readonly clock?: MenuClock;
  readonly log?: (line: string) => void;
}

function cut(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= LABEL_MAX ? flat : `${flat.slice(0, LABEL_MAX - 1)}…`;
}

/** A menu entry as plain mutable data. */
export type MenuConfig =
  | { type: "divider" }
  | { type: "normal"; label: string; action?: string; data?: { chat: string }; enabled?: boolean; submenu?: MenuConfig[] };

export function menuConfig(entries: readonly TrayEntry[]): MenuConfig[] {
  return entries.map((entry): MenuConfig => {
    if (entry.type === "divider") return { type: "divider" };
    const { submenu, data, ...rest } = entry;
    return {
      ...rest,
      ...(data === undefined ? {} : { data: { chat: data.chat } }),
      ...(submenu === undefined ? {} : { submenu: menuConfig(submenu) }),
    };
  });
}

/** A menu item in the shape Native Shell's tray takes (`MenuItem` of `nsh/desktop`). */
export type NativeMenuItem =
  | { readonly type: "separator" }
  | {
      readonly label: string;
      readonly role?: "quit";
      /** The shortcut the MenuBar board shows: ⌘O opens the app, ⌘Q quits. */
      readonly shortcut?: string;
      readonly disabled?: boolean;
      readonly submenu?: readonly NativeMenuItem[];
      readonly onSelect?: () => void;
    };

/**
 * The menu for Native Shell's tray: a chosen entry calls `choose` with its
 * action and data, and quitting is the tray's own quit item.
 */
export function nativeMenu(entries: readonly TrayEntry[], choose: (action: string, data: unknown) => void): NativeMenuItem[] {
  return entries.map((entry): NativeMenuItem => {
    if (entry.type === "divider") return { type: "separator" };
    const { action, data, submenu } = entry;
    if (action === "quit") return { label: entry.label, role: "quit", shortcut: "mod+q" };
    return {
      label: entry.label,
      ...(entry.label === WORDS.openApp ? { shortcut: "mod+o" } : {}),
      ...(entry.enabled === false ? { disabled: true } : {}),
      ...(submenu === undefined ? {} : { submenu: nativeMenu(submenu, choose) }),
      ...(action === undefined ? {} : { onSelect: () => choose(action, data) }),
    };
  });
}

/** The action and data of a click on a menu entry; undefined for a click on the icon itself. */
export function trayClick(event: unknown): { readonly action: string; readonly data: unknown } | undefined {
  const data: unknown = typeof event === "object" && event !== null ? Reflect.get(event, "data") : undefined;
  if (typeof data !== "object" || data === null) return undefined;
  const action: unknown = Reflect.get(data, "action");
  return typeof action === "string" && action !== "" ? { action, data: Reflect.get(data, "data") } : undefined;
}

/** The menu line of one inbox item and the chat it opens. */
export function itemEntry(item: InboxItem): TrayEntry {
  if (item.kind === "task") {
    const title = item.task.title ?? item.task.id;
    const reason = item.task.reason === undefined ? "" : ` · ${item.task.reason}`;
    return { type: "normal", label: cut(`${title}${reason}`), action: "open-chat", data: { chat: item.task.chat } };
  }
  if (item.kind === "login") return { type: "normal", label: cut(item.prompt), action: "open-login" };
  return { type: "normal", label: cut(item.question.text), action: "open-chat", data: { chat: item.chat } };
}

/** A time span the way the menu says it: `45m`, `2h 5m`, `3d 4h`. */
export function span(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

function percent(window: UsageWindow): number {
  return Math.round(Math.min(100, Math.max(0, window.leftPercent)));
}

/** The share left as a bar of cells. */
export function shareBar(leftPercent: number): string {
  const full = Math.round((Math.min(100, Math.max(0, leftPercent)) / 100) * BAR_CELLS);
  return `${"▰".repeat(full)}${"▱".repeat(BAR_CELLS - full)}`;
}

/** The window with the least share left: the server's choice, or found from the windows. */
export function tightestOf(row: Usage): UsageWindow | undefined {
  if (row.tightest !== undefined) return row.tightest;
  let found: UsageWindow | undefined;
  for (const window of row.windows) if (found === undefined || window.leftPercent < found.leftPercent) found = window;
  return found;
}

/** One window in a line: `5h 60% left · resets in 2h 5m`. */
export function windowLine(window: UsageWindow, now: number): string {
  const name = window.group === undefined ? window.label : `${window.label} ${window.group}`;
  const reset = window.resetsAt === undefined ? "" : ` · ${WORDS.resetsIn} ${span(window.resetsAt - now)}`;
  return `${name} ${percent(window)}% ${WORDS.left}${reset}`;
}

/** Why a row's numbers are not current, or undefined when they are. */
export function staleLine(row: Usage): string | undefined {
  if (!row.stale && row.error === undefined) return undefined;
  return cut(`${WORDS.notCurrent}: ${row.error ?? WORDS.noNumbers}`);
}

/** The menu entries of one agent's row: its tightest window, and the reason when it is stale. */
export function usageEntries(row: Usage, now: number): TrayEntry[] {
  const tightest = tightestOf(row);
  const label =
    tightest === undefined
      ? `${row.title} · ${WORDS.noNumbers}`
      : `${row.title} ${shareBar(tightest.leftPercent)} ${windowLine(tightest, now)}`;
  const reason = staleLine(row);
  const details: TrayEntry[] = row.windows.map((window) => ({ type: "normal", label: windowLine(window, now), enabled: false }));
  if (row.checkedAt !== undefined) {
    details.push({ type: "normal", label: `${WORDS.lastRead} ${span(now - row.checkedAt)} ${WORDS.ago}`, enabled: false });
  }
  if (reason !== undefined) details.push({ type: "normal", label: reason, enabled: false });
  const entries: TrayEntry[] = [{ type: "normal", label: cut(label), ...(details.length === 0 ? { enabled: false } : { submenu: details }) }];
  if (reason !== undefined) entries.push({ type: "normal", label: `  ${reason}`, enabled: false });
  return entries;
}

/** The title in the menu bar: how many things wait, and the share left in the tightest window of all. */
export function barTitle(waiting: number, usage: readonly Usage[]): string {
  let least: number | undefined;
  for (const row of usage) {
    const tightest = tightestOf(row);
    if (tightest !== undefined && (least === undefined || tightest.leftPercent < least)) least = tightest.leftPercent;
  }
  const parts: string[] = [];
  if (waiting > 0) parts.push(String(waiting));
  if (least !== undefined) parts.push(`${Math.round(Math.min(100, Math.max(0, least)))}%`);
  return parts.join(" · ");
}

/**
 * The menu bar item (a simpler CodexBar, owner 2026-12-16): its title says how
 * many things wait in the inbox and the share left in the tightest usage
 * window of all agents; its menu lists the inbox, then one row per agent in
 * use with its tightest window and a submenu of all its windows, then opening
 * the app and quitting. A stale or failed row says why and is never left out.
 * No cost, tokens, charts or past windows. It reads again on its clock's
 * timers and when the menu opens.
 */
export class MenuBar {
  private inbox: Inbox | undefined;
  private working: readonly TaskSummary[] = [];
  private usage: readonly Usage[] = [];
  private usageFailure: string | undefined;
  private readonly timers: unknown[] = [];
  private started = false;
  private readonly clock: MenuClock;

  constructor(private readonly options: MenuBarOptions) {
    this.clock = options.clock ?? systemMenuClock;
    this.show();
  }

  /** Reads now, and then the inbox every `INBOX_READ_MS` and the usage every `USAGE_READ_MS`. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.every(0, INBOX_READ_MS, () => this.readWaiting());
    this.every(1, USAGE_READ_MS, () => this.readUsage());
    void this.refresh();
  }

  dispose(): void {
    this.started = false;
    for (const handle of this.timers) this.clock.clearTimeout(handle);
    this.timers.length = 0;
  }

  /** The menu opened: read both again so it shows what is current. */
  opened(): Promise<void> {
    return this.refresh();
  }

  /** The inbox was read elsewhere (the inbox page): show it without reading again. */
  inboxRead(inbox: Inbox): void {
    this.inbox = inbox;
    this.show();
  }

  async refresh(): Promise<void> {
    await Promise.all([this.readWaiting(), this.readUsage()]);
  }

  private async readWaiting(): Promise<void> {
    await Promise.all([this.readInbox(), this.readWorking()]);
  }

  private async readWorking(): Promise<void> {
    const reading = this.options.readWorking?.();
    if (reading === undefined) {
      this.working = [];
      this.show();
      return;
    }
    try {
      this.working = (await reading).tasks;
    } catch (error) {
      this.log(`working: ${messageOf(error)}`);
      this.working = [];
    }
    this.show();
  }

  /** What a click on a menu entry does. */
  choose(action: string, data: unknown): void {
    if (action === "open-inbox") this.options.open({ page: "inbox" });
    else if (action === "open-chat") {
      const chat: unknown = typeof data === "object" && data !== null ? Reflect.get(data, "chat") : undefined;
      if (typeof chat === "string") this.options.open({ page: "chat", chat });
    } else if (action === "open-login") {
      // The link is read from the server again, not taken from the menu.
      void openInboxLink(LOGIN_ITEM, this.options.readInbox, this.options.openLink);
    } else if (action === "quit") this.options.quit();
  }

  private every(slot: number, ms: number, read: () => Promise<void>): void {
    const tick = (): void => {
      if (!this.started) return;
      this.timers[slot] = this.clock.setTimeout(tick, ms);
      void read();
    };
    this.timers[slot] = this.clock.setTimeout(tick, ms);
  }

  private async readInbox(): Promise<void> {
    const reading = this.options.readInbox();
    try {
      this.inbox = reading === undefined ? undefined : await reading;
    } catch (error) {
      this.log(`inbox: ${messageOf(error)}`);
      this.inbox = undefined;
    }
    this.show();
  }

  private async readUsage(): Promise<void> {
    const reading = this.options.readUsage();
    if (reading === undefined) {
      this.usage = [];
      this.usageFailure = undefined;
      this.show();
      return;
    }
    try {
      this.usage = (await reading).usage;
      this.usageFailure = undefined;
    } catch (error) {
      // The rows read before stay, marked as not current.
      const failure = messageOf(error);
      this.usageFailure = failure;
      this.usage = this.usage.map((row) => ({ ...row, stale: true, error: failure }));
      this.log(`usage: ${failure}`);
    }
    this.show();
  }

  private log(line: string): void {
    (this.options.log ?? console.log)(`menu bar: ${line}`);
  }

  private show(): void {
    const items = this.inbox?.items ?? [];
    const now = this.clock.now();
    this.options.port.setTitle(barTitle(items.length, this.usage));
    const usage = this.usage.flatMap((row) => usageEntries(row, now));
    if (this.usage.length === 0 && this.usageFailure !== undefined) {
      usage.push({ type: "normal", label: cut(`${WORDS.notCurrent}: ${this.usageFailure}`), enabled: false });
    }
    const usageSection: TrayEntry[] =
      usage.length === 0
        ? []
        : [
            { type: "divider" },
            ...(this.usage.length > 0 ? [{ type: "normal" as const, label: WORDS.resetsIn, enabled: false }] : []),
            ...usage,
          ];
    const reviewing = this.working.filter((task) => isReviewStep(task));
    const workingSection: TrayEntry[] =
      reviewing.length === 0
        ? []
        : [
            { type: "normal", label: STATE_WORDS.working, enabled: false },
            ...reviewing.slice(0, TRAY_ITEMS).map((task): TrayEntry => {
              const title = task.title ?? task.id;
              const note = taskNote(task);
              return {
                type: "normal",
                label: cut(note === undefined || note === "" ? title : `${title} · ${note}`),
                action: "open-chat",
                data: { chat: task.chat },
              };
            }),
          ];
    const entries: TrayEntry[] = [
      { type: "normal", label: items.length === 0 ? WORDS.inbox : `${WORDS.inbox} (${items.length})`, action: "open-inbox" },
      ...items.slice(0, TRAY_ITEMS).map(itemEntry),
      ...workingSection,
      ...usageSection,
      { type: "divider" },
      { type: "normal", label: WORDS.openApp, action: "open-inbox" },
      { type: "normal", label: WORDS.quit, action: "quit" },
    ];
    this.options.port.setMenu(entries);
  }
}
