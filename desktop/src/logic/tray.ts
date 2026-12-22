import type { Inbox, InboxItem, TaskSummary, Usage, UsageList, UsageWindow } from "../api/operad-api";
import { NEARLY_USED_UP_PERCENT } from "./context";
import { messageOf, type OpenTarget } from "./host";
import { MARK_SVG, svgColor } from "./icons";
import { LOGIN_ITEM, openInboxLink } from "./links";
import { ago } from "./steps";
import { questionHeading } from "./serverquestion";
import { itemChat, taskNote, withoutReviews } from "./tasks";
import { taskReasonText } from "./serverlines";
import { WORDS } from "./words";

/** One entry of the native menu (a secondary click, and a system that does not say where its icon is); `nativeMenu` turns it into nsh's tray menu. */
export type TrayEntry =
  | { readonly type: "divider" }
  | {
      readonly type: "normal";
      readonly label: string;
      readonly action?: string;
      readonly data?: { readonly chat: string };
    };

/** What the menu bar shows on: the app's tray and its panel, or a fake in a test. */
export interface TrayPort {
  setTitle(title: string): void;
  /** The native menu: the waiting items, then Open operad, Settings, Restart to update when an update waits, and Quit operad. */
  setMenu(entries: readonly TrayEntry[]): void;
  /** What the panel shows; it draws it again at once when it is open. */
  setPanel(model: PanelModel): void;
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

/** Runs `run` and drops what it throws or the promise it returns rejects with, as a call to the host that is not answered; the next change calls it again. */
export function dropFailure(run: () => unknown): void {
  try {
    void Promise.resolve(run()).catch(() => undefined);
  } catch {
    // Dropped: the next change tries again.
  }
}

/** How often the inbox is read. The server has no stream of the inbox. */
export const INBOX_READ_MS = 30_000;
/** How often the agents' usage is read; each read asks every provider. */
export const USAGE_READ_MS = 5 * 60_000;
/** The most inbox items the menu lists. */
export const TRAY_ITEMS = 8;
/** The longest label of an item in the native menu. */
const LABEL_MAX = 60;

/**
 * The share left at or under which a usage row is in `warn`: what the app uses
 * elsewhere (the context ring turns to `warn` at `NEARLY_USED_UP_PERCENT` used,
 * so at 15% left). There is no limit of the usage rows' own, so this one holds.
 */
export const LOW_LEFT_PERCENT = 100 - NEARLY_USED_UP_PERCENT;

export interface MenuBarOptions {
  readonly port: TrayPort;
  /** Reads the inbox of the server in use, or undefined when there is none. */
  readonly readInbox: () => Promise<Inbox | undefined> | undefined;
  /** Reads the agents' usage from the server in use, or undefined when there is none. */
  readonly readUsage: () => Promise<UsageList> | undefined;
  /** The task of a chat, when the app has it: the steps a question shows. */
  readonly taskOfChat?: (chat: string) => TaskSummary | undefined;
  readonly open: (target: OpenTarget) => void;
  /** Opens a link in the browser; only the https link the server gives for an inbox item reaches it. */
  readonly openLink: (url: string) => void;
  readonly quit: () => void;
  /** Restarts into the update that waits (`update.ts`); the native menu offers it once one does. */
  readonly restartToUpdate?: () => void;
  readonly clock?: MenuClock;
  readonly log?: (line: string) => void;
}

function cut(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= LABEL_MAX ? flat : `${flat.slice(0, LABEL_MAX - 1)}…`;
}

/** A menu item in the shape Native Shell's tray takes (`MenuItem` of `nsh/desktop`). */
export type NativeMenuItem =
  | { readonly type: "separator" }
  | {
      readonly label: string;
      readonly role?: "quit";
      /** The shortcut the MenuBar board shows: ⌘O opens the app, ⌘, the settings, ⌘Q quits. */
      readonly shortcut?: string;
      readonly onSelect?: () => void;
    };

/** The keystrokes of the last section, as nsh writes them. */
export const SHORTCUTS = { open: "mod+o", settings: "mod+,", quit: "mod+q" } as const;

/**
 * The menu for Native Shell's tray: a chosen entry calls `choose` with its
 * action and data, and quitting is the tray's own quit item.
 */
export function nativeMenu(entries: readonly TrayEntry[], choose: (action: string, data: unknown) => void): NativeMenuItem[] {
  return entries.map((entry): NativeMenuItem => {
    if (entry.type === "divider") return { type: "separator" };
    const { action, data } = entry;
    if (action === "quit") return { label: entry.label, role: "quit", shortcut: SHORTCUTS.quit };
    const shortcut = action === "open-inbox" ? SHORTCUTS.open : action === "open-settings" ? SHORTCUTS.settings : undefined;
    return {
      label: entry.label,
      ...(shortcut === undefined ? {} : { shortcut }),
      ...(action === undefined ? {} : { onSelect: () => choose(action, data) }),
    };
  });
}

/** Why a task waits: its reason, or for a chain what its row says. */
function waitLine(task: TaskSummary): string | undefined {
  return task.progress === undefined ? taskReasonText(task) : taskNote(task);
}

/** The native menu line of one inbox item and the chat it opens: a chain's says what it waits for, as its row does. */
export function itemEntry(item: InboxItem): TrayEntry {
  if (item.kind === "task") {
    const title = item.task.title ?? item.task.id;
    const note = waitLine(item.task);
    const reason = note === undefined ? "" : ` · ${note}`;
    return { type: "normal", label: cut(`${title}${reason}`), action: "open-chat", data: { chat: item.task.chat } };
  }
  if (item.kind === "login") return { type: "normal", label: cut(item.prompt), action: "open-login" };
  return { type: "normal", label: cut(questionHeading(item.question)), action: "open-chat", data: { chat: itemChat(item) } };
}

/** A time span the way the panel says it: `45m`, `2h 5m`, `3d 4h`. */
export function span(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return WORDS.spanText({ minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return WORDS.spanText(minutes % 60 === 0 ? { hours } : { hours, minutes: minutes % 60 });
  const days = Math.floor(hours / 24);
  return WORDS.spanText(hours % 24 === 0 ? { days } : { days, hours: hours % 24 });
}

function percent(window: UsageWindow): number {
  return Math.round(Math.min(100, Math.max(0, window.leftPercent)));
}

/** The window with the least share left: the server's choice, or found from the windows. */
export function tightestOf(row: Usage): UsageWindow | undefined {
  if (row.tightest !== undefined) return row.tightest;
  let found: UsageWindow | undefined;
  for (const window of row.windows) if (found === undefined || window.leftPercent < found.leftPercent) found = window;
  return found;
}

/** The share left as the panel says it, `12% left`: the words of the usage line without its window's name. */
export function shareLeft(window: UsageWindow): string {
  return WORDS.usageLine("", percent(window), undefined).trim();
}

/** Whether little is left: the bar and the share are in `warn`. */
export function isLow(window: UsageWindow): boolean {
  return window.leftPercent <= LOW_LEFT_PERCENT;
}

/** One window in a line, for a screen reader: `5h 60% left · resets in 2h 5m`. */
export function windowLine(window: UsageWindow, now: number): string {
  return WORDS.usageLine(windowName(window), percent(window), window.resetsAt === undefined ? undefined : span(window.resetsAt - now));
}

function windowName(window: UsageWindow): string {
  return window.group === undefined ? window.label : `${window.label} ${window.group}`;
}

/** The line under a row whose numbers are old or could not be read, or undefined when they are current. */
export function staleLine(row: Usage, now: number): string | undefined {
  if (!row.stale && row.error === undefined) return undefined;
  if (row.error !== undefined) return WORDS.notCurrentLine(row.error);
  return row.checkedAt === undefined ? WORDS.notCurrentLine(WORDS.noNumbers) : WORDS.notCurrentRead(span(now - row.checkedAt));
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
 * The icon beside the title: the operad mark of the MenuBar board (line 1.8).
 * macOS draws an SVG as a template in the menu bar's own color; elsewhere the
 * SVG keeps its color, so it is drawn for the system's appearance: the tray of
 * a dark system is dark and wants a light mark, and the other way round.
 */
export function trayIconSource(scheme: "light" | "dark" = "light"): string {
  const svg = MARK_SVG.replace('stroke-width="1.5"', 'stroke-width="1.8"').replaceAll("currentColor", svgColor(scheme === "dark" ? "#ffffff" : "#000000"));
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// --- The panel ---------------------------------------------------------------

/** One thing that waits for the person, as the panel's first section draws it. */
export interface PanelItem {
  readonly key: string;
  readonly title: string;
  /** How long ago it began to wait: `2m`. */
  readonly age?: string;
  /** The reason, or what the question asks of the task. */
  readonly line?: string;
  /** Its task, for the step bars, when the app has it. */
  readonly task?: TaskSummary;
  /** A question the agent asks: its task waits for the person, so the bar does not pulse. */
  readonly asking?: boolean;
  readonly action: "open-chat" | "open-login";
  readonly chat?: string;
}

/** One window of an agent, a row under it when it is open. */
export interface PanelWindow {
  readonly name: string;
  readonly share: number;
  readonly shareText: string;
  readonly reset?: string;
  readonly label: string;
}

/** One agent's row in the panel's second section. */
export interface PanelAgent {
  readonly id: string;
  readonly name: string;
  /** The share left in its tightest window, 0 to 100; undefined when no numbers were read. */
  readonly share?: number;
  /** `12% left`, or `no numbers yet`. */
  readonly shareText: string;
  readonly low: boolean;
  readonly reset?: string;
  readonly windows: readonly PanelWindow[];
  /** The line under the row when its numbers are old or could not be read. */
  readonly note?: string;
  /** What a screen reader says of the row. */
  readonly label: string;
}

/** Everything the panel shows. */
export interface PanelModel {
  readonly title: string;
  readonly waiting: readonly PanelItem[];
  readonly agents: readonly PanelAgent[];
  /** Why no usage could be read at all, when no row was read before. */
  readonly failure?: string;
}

export const EMPTY_PANEL: PanelModel = { title: "", waiting: [], agents: [] };

/** The inbox item as the panel shows it. */
export function panelItem(item: InboxItem, now: number, taskOfChat?: (chat: string) => TaskSummary | undefined): PanelItem {
  if (item.kind === "task") {
    const line = waitLine(item.task);
    return {
      key: `task:${item.task.id}`,
      title: item.task.title ?? item.task.id,
      age: ago(now, item.task.updatedAt),
      ...(line === undefined ? {} : { line }),
      task: item.task,
      action: "open-chat",
      chat: item.task.chat,
    };
  }
  if (item.kind === "login") return { key: `login:${item.url}`, title: item.prompt, action: "open-login" };
  const task = item.task ?? taskOfChat?.(item.chat);
  const heading = questionHeading(item.question);
  return {
    key: `question:${item.chat}:${item.question.id}`,
    // With its task known the row is the task's, as a task's row is: its title, and the question as the second line.
    title: task === undefined ? heading : (task.title ?? task.id),
    age: ago(now, item.question.askedAt),
    ...(task === undefined ? {} : { line: heading, task }),
    asking: true,
    action: "open-chat",
    chat: itemChat(item),
  };
}

function panelWindow(window: UsageWindow, now: number): PanelWindow {
  return {
    name: windowName(window),
    share: Math.min(100, Math.max(0, window.leftPercent)),
    shareText: shareLeft(window),
    ...(window.resetsAt === undefined ? {} : { reset: span(window.resetsAt - now) }),
    label: windowLine(window, now),
  };
}

/** One agent's row: its tightest window, its other windows, and the line when its numbers are not current. */
export function panelAgent(row: Usage, now: number): PanelAgent {
  const tightest = tightestOf(row);
  const note = staleLine(row, now);
  const windows = row.windows.map((window) => panelWindow(window, now));
  if (tightest === undefined) {
    return { id: row.id, name: row.title, shareText: WORDS.noNumbers, low: false, windows, ...(note === undefined ? {} : { note }), label: `${row.title} ${WORDS.noNumbers}` };
  }
  const head = panelWindow(tightest, now);
  return {
    id: row.id,
    name: row.title,
    share: head.share,
    shareText: head.shareText,
    low: isLow(tightest),
    ...(head.reset === undefined ? {} : { reset: head.reset }),
    windows,
    ...(note === undefined ? {} : { note }),
    label: WORDS.usageLine(row.title, percent(tightest), head.reset),
  };
}

/** What the panel shows, from the inbox and the usage read last. */
export function panelModel(input: {
  readonly inbox: Inbox | undefined;
  readonly usage: readonly Usage[];
  readonly usageFailure?: string | undefined;
  readonly now: number;
  readonly taskOfChat?: (chat: string) => TaskSummary | undefined;
}): PanelModel {
  const items = input.inbox === undefined ? [] : withoutReviews(input.inbox).items;
  return {
    title: barTitle(items.length, input.usage),
    waiting: items.slice(0, TRAY_ITEMS).map((item) => panelItem(item, input.now, input.taskOfChat)),
    agents: input.usage.map((row) => panelAgent(row, input.now)),
    ...(input.usage.length === 0 && input.usageFailure !== undefined ? { failure: WORDS.notCurrentLine(input.usageFailure) } : {}),
  };
}

/** Which agent's windows are open after a click on `id`: one at a time, and a second click closes it. */
export function toggleOpen(open: string | undefined, id: string): string | undefined {
  return open === id ? undefined : id;
}

// --- Where the panel goes ----------------------------------------------------

/** A rectangle in points, in screen coordinates (nsh's `Bounds`). */
export interface Rect {
  readonly origin: { readonly x: number; readonly y: number };
  readonly size: { readonly width: number; readonly height: number };
}

/** The parts of a display the panel needs (nsh's `Display`). */
export interface ScreenArea {
  readonly bounds: Rect;
  readonly visibleBounds: Rect;
}

/**
 * What the panel's window is: a popup without a frame or a taskbar button, on a
 * transparent ground (the card draws its own shadow), that closes on Escape and
 * on losing the focus.
 */
export const PANEL_WINDOW = {
  id: "menubar-panel",
  kind: "popup",
  frame: "none",
  transparent: true,
  shadow: false,
  backdrop: "none",
  resizable: false,
  taskbar: false,
  closeOnBlur: true,
  // Escape is the panel's own key (app/panel.tsx), so the panel can tell it from a click elsewhere.
  closeOnEscape: false,
} as const;

/** The panel's width and the gap it keeps to the edges of the screen. */
export const PANEL_WIDTH = 392;
const SCREEN_GAP = 8;
const ICON_GAP = 6;

/** Where the panel's top left corner goes, and which edge stays where it is when its height changes. */
export interface PanelPlace {
  readonly x: number;
  readonly y: number;
  /** The tallest it may be on this display. */
  readonly maxHeight: number;
  /** `top`: it hangs under the icon; `bottom`: it stands over an icon at the bottom of the screen (the taskbar). */
  readonly anchor: "top" | "bottom";
  /** The y of the anchored edge: the panel's top for `top`, its bottom for `bottom`. */
  readonly edge: number;
}

function contains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.origin.x && x < rect.origin.x + rect.size.width && y >= rect.origin.y && y < rect.origin.y + rect.size.height;
}

/** The display with the icon's middle; when none has it, the one nearest to it. */
function displayOf(icon: Rect, displays: readonly ScreenArea[]): ScreenArea | undefined {
  const x = icon.origin.x + icon.size.width / 2;
  const y = icon.origin.y + icon.size.height / 2;
  const holding = displays.find((display) => contains(display.bounds, x, y));
  if (holding !== undefined) return holding;
  let best: ScreenArea | undefined;
  let least = Infinity;
  for (const display of displays) {
    const near = (low: number, size: number, at: number): number => (at < low ? low - at : at > low + size ? at - low - size : 0);
    const dx = near(display.bounds.origin.x, display.bounds.size.width, x);
    const dy = near(display.bounds.origin.y, display.bounds.size.height, y);
    if (dx * dx + dy * dy < least) {
      least = dx * dx + dy * dy;
      best = display;
    }
  }
  return best;
}

/**
 * The panel's place: centered under the icon, in the display that holds the
 * icon and kept inside its usable part, with a gap to the edge. An icon in the
 * lower half of its display (a taskbar) puts the panel over it instead.
 */
export function placePanel(icon: Rect, size: { readonly width: number; readonly height: number }, displays: readonly ScreenArea[]): PanelPlace {
  const display = displayOf(icon, displays);
  const area = display?.visibleBounds ?? { origin: { x: icon.origin.x, y: icon.origin.y + icon.size.height }, size };
  const left = area.origin.x + SCREEN_GAP;
  const right = area.origin.x + area.size.width - SCREEN_GAP;
  const middle = icon.origin.x + icon.size.width / 2;
  const x = Math.max(left, Math.min(middle - size.width / 2, right - size.width));
  const top = area.origin.y;
  const bottom = area.origin.y + area.size.height;
  const centre = display === undefined ? 0 : display.bounds.origin.y + display.bounds.size.height / 2;
  const below = display === undefined || icon.origin.y + icon.size.height / 2 <= centre;
  if (below) {
    const y = Math.max(top, icon.origin.y + icon.size.height + ICON_GAP);
    return { x, y, maxHeight: Math.max(0, bottom - SCREEN_GAP - y), anchor: "top", edge: y };
  }
  const end = Math.min(bottom, icon.origin.y - ICON_GAP);
  const height = Math.min(size.height, Math.max(0, end - top - SCREEN_GAP));
  return { x, y: end - height, maxHeight: Math.max(0, end - top - SCREEN_GAP), anchor: "bottom", edge: end };
}

/** The height of what stays in view at the foot of the card: a divider and the three rows (Open operad, Settings, Quit). */
export const PANEL_FOOT = 97;
/** The card's padding, top and bottom. */
export const CARD_PADDING = 12;

/** The most the scrolling part of the card (waiting and agent rows) may be high when the card is at most `maxHeight`. */
export function scrollMax(maxHeight: number): number {
  return Math.max(0, maxHeight - CARD_PADDING - PANEL_FOOT);
}

/** Where a panel of `height` goes when it keeps the edge `place` anchors; the top edge never moves for a panel under the icon. */
export function topFor(place: PanelPlace, height: number): number {
  return place.anchor === "top" ? place.edge : place.edge - Math.min(height, place.maxHeight);
}

/**
 * A click on the icon while the panel is open closes it, but a panel that
 * closes on losing the focus has already closed when that click arrives, in
 * the same moment. A click that follows the close by this long or more is a
 * new one and opens the panel. The panel's own closes (Escape, a choice, the
 * icon) never start this: only a close it did not ask for does.
 */
export const CLOSED_BY_CLICK_MS = 100;

export class PanelToggle {
  private closedAt: number | undefined;

  constructor(private readonly clock: Pick<MenuClock, "now">) {}

  /** The panel closed, whatever the reason. */
  closed(): void {
    this.closedAt = this.clock.now();
  }

  /** What a click on the icon does: open the panel, or leave it closed. */
  clicked(isOpen: boolean): "open" | "close" | "none" {
    if (isOpen) return "close";
    if (this.closedAt !== undefined && this.clock.now() - this.closedAt < CLOSED_BY_CLICK_MS) return "none";
    return "open";
  }
}

// --- The menu bar ------------------------------------------------------------

/**
 * The menu bar item (a simpler CodexBar, owner 2026-12-16): its title says how
 * many things wait in the inbox and the share left in the tightest usage
 * window of all agents; its panel (app/panel.tsx) lists the inbox, then one row
 * per agent in use, then opening the app, the settings and quitting. A stale or
 * failed row says why and is never left out. No cost, tokens, charts or past
 * windows. It reads again on its clock's timers and when the panel opens; the
 * panel has no timer of its own.
 */
export class MenuBar {
  private inbox: Inbox | undefined;
  private usage: readonly Usage[] = [];
  private usageFailure: string | undefined;
  private readonly timers: unknown[] = [];
  private started = false;
  private live = false;
  private usageGeneration = 0;
  private updateReady = false;
  private readonly clock: MenuClock;

  constructor(private readonly options: MenuBarOptions) {
    this.clock = options.clock ?? systemMenuClock;
    this.show();
  }

  /** Reads now, and then the inbox every `INBOX_READ_MS` and the usage every `USAGE_READ_MS`. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.every(0, INBOX_READ_MS, () => (this.live ? Promise.resolve() : this.readInbox()));
    this.every(1, USAGE_READ_MS, () => this.readUsage());
    void this.refresh();
  }

  dispose(): void {
    this.started = false;
    for (const handle of this.timers) this.clock.clearTimeout(handle);
    this.timers.length = 0;
  }

  /** The panel opened: read both again so it shows what is current. */
  opened(): Promise<void> {
    return this.refresh();
  }

  /**
   * Whether the change stream is live. While it is, the app reads the inbox when the stream says so and gives it
   * (`inboxRead`); the timer does not read it every `INBOX_READ_MS`. While the stream is away the timer reads as before.
   */
  setLive(live: boolean): void {
    this.live = live;
  }

  /** An update was downloaded and checked: the native menu offers "Restart to update" above Quit. */
  setUpdateReady(ready: boolean): void {
    if (this.updateReady === ready) return;
    this.updateReady = ready;
    this.show();
  }

  /** The inbox was read elsewhere (the inbox page): show it without reading again. */
  inboxRead(inbox: Inbox): void {
    this.inbox = inbox;
    this.show();
  }

  async refresh(): Promise<void> {
    await Promise.all([this.readInbox(), this.readUsage()]);
  }

  /** What the panel shows now. */
  model(): PanelModel {
    return panelModel({
      inbox: this.inbox,
      usage: this.usage,
      usageFailure: this.usageFailure,
      now: this.clock.now(),
      ...(this.options.taskOfChat === undefined ? {} : { taskOfChat: this.options.taskOfChat }),
    });
  }

  /** What a choice in the panel or the native menu does. */
  choose(action: string, data: unknown): void {
    if (action === "open-inbox") this.options.open({ page: "inbox" });
    else if (action === "open-settings") this.options.open({ page: "settings" });
    else if (action === "open-chat") {
      const chat: unknown = typeof data === "object" && data !== null ? Reflect.get(data, "chat") : undefined;
      if (typeof chat === "string") this.options.open({ page: "chat", chat });
    } else if (action === "open-login") {
      // The link is read from the server again, not taken from the panel.
      void openInboxLink(LOGIN_ITEM, () => this.options.readInbox()?.then((inbox) => inbox ?? { items: [] }), this.options.openLink);
    } else if (action === "restart-to-update") this.options.restartToUpdate?.();
    else if (action === "quit") this.options.quit();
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
    // The inbox is the app's to give (`inboxRead`, from its one owner of the held inbox, which orders the reads):
    // a read that fails leaves what is shown.
    const reading = this.options.readInbox();
    try {
      if (reading !== undefined) await reading;
    } catch (error) {
      this.log(`inbox: ${messageOf(error)}`);
    }
    this.show();
  }

  private async readUsage(): Promise<void> {
    const generation = ++this.usageGeneration;
    const reading = this.options.readUsage();
    if (reading === undefined) {
      this.usage = [];
      this.usageFailure = undefined;
      this.show();
      return;
    }
    try {
      const list = (await reading).usage;
      if (generation !== this.usageGeneration) return;
      this.usage = list;
      this.usageFailure = undefined;
    } catch (error) {
      if (generation !== this.usageGeneration) return;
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

  /** Draws the title, the native menu and the panel again, as when the language changes. */
  show(): void {
    const model = this.model();
    this.options.port.setTitle(model.title);
    const items = this.inbox === undefined ? [] : withoutReviews(this.inbox).items;
    const waiting = items.slice(0, TRAY_ITEMS).map(itemEntry);
    this.options.port.setMenu([
      ...waiting,
      ...(waiting.length === 0 ? [] : [{ type: "divider" as const }]),
      { type: "normal", label: WORDS.openApp, action: "open-inbox" },
      { type: "normal", label: WORDS.settings, action: "open-settings" },
      ...(this.updateReady ? [{ type: "normal" as const, label: WORDS.restartToUpdate, action: "restart-to-update" }] : []),
      { type: "normal", label: WORDS.quit, action: "quit" },
    ]);
    this.options.port.setPanel(model);
  }
}
