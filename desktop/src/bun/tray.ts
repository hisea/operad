import type { Inbox, InboxItem } from "../api/operad-api";
import { messageOf, type OpenTarget } from "../shared/host";
import { LOGIN_ITEM, openInboxLink } from "./links";
import { WORDS } from "../shared/words";

/** One entry of the tray's menu, in the shape Electrobun's tray takes. */
export type TrayEntry =
  | { readonly type: "divider" }
  | {
      readonly type: "normal";
      readonly label: string;
      readonly action: string;
      readonly data?: { readonly chat: string };
    };

/** What the tray shows on; the shell passes Electrobun's tray, a test a fake. */
export interface TrayPort {
  setTitle(title: string): void;
  setMenu(entries: readonly TrayEntry[]): void;
}

/** Calls `tick` every `ms` until the returned function is called; a test passes a fake. */
export type TraySchedule = (ms: number, tick: () => void) => () => void;

/** How often the tray reads the inbox. The server has no stream of the inbox. */
export const TRAY_READ_MS = 30_000;
/** The most items the menu lists. */
export const TRAY_ITEMS = 8;
/** The longest label of an item. */
const LABEL_MAX = 60;

export interface InboxTrayOptions {
  readonly port: TrayPort;
  /** Reads the inbox of the server in use, or undefined when there is none. */
  readonly read: () => Promise<Inbox> | undefined;
  readonly open: (target: OpenTarget) => void;
  /** Opens a link in the browser; only the https link the server gives for an inbox item reaches it. */
  readonly openLink: (url: string) => void;
  readonly quit: () => void;
  readonly schedule?: TraySchedule;
  readonly log?: (line: string) => void;
}

function cut(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= LABEL_MAX ? flat : `${flat.slice(0, LABEL_MAX - 1)}…`;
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

/**
 * The tray icon: how many things wait in the inbox as its title, and a menu
 * with each of them, opening the app and quitting. The menu bar panel with the
 * agents' usage is a later task and replaces this menu.
 */
export class InboxTray {
  private stop: (() => void) | undefined;

  constructor(private readonly options: InboxTrayOptions) {
    this.show(undefined);
  }

  /** Reads now and then every `TRAY_READ_MS`. */
  start(): void {
    if (this.stop !== undefined) return;
    const schedule: TraySchedule =
      this.options.schedule ??
      ((ms, tick) => {
        const id = setInterval(tick, ms);
        return () => clearInterval(id);
      });
    this.stop = schedule(TRAY_READ_MS, () => void this.refresh());
    void this.refresh();
  }

  dispose(): void {
    this.stop?.();
    this.stop = undefined;
  }

  /** Reads the inbox again and shows it; a failed read shows nothing waiting. */
  async refresh(): Promise<void> {
    const reading = this.options.read();
    if (reading === undefined) {
      this.show(undefined);
      return;
    }
    try {
      this.show(await reading);
    } catch (error) {
      (this.options.log ?? console.log)(`tray: ${messageOf(error)}`);
      this.show(undefined);
    }
  }

  /** What a click on a menu entry does. */
  choose(action: string, data: unknown): void {
    if (action === "open-inbox") this.options.open({ page: "inbox" });
    else if (action === "open-chat") {
      const chat: unknown = typeof data === "object" && data !== null ? Reflect.get(data, "chat") : undefined;
      if (typeof chat === "string") this.options.open({ page: "chat", chat });
    } else if (action === "open-login") {
      // The link is read from the server again, not taken from the menu.
      void openInboxLink(LOGIN_ITEM, this.options.read, this.options.openLink);
    } else if (action === "quit") this.options.quit();
  }

  private show(inbox: Inbox | undefined): void {
    const items = inbox?.items ?? [];
    this.options.port.setTitle(items.length === 0 ? "" : String(items.length));
    const entries: TrayEntry[] = [
      { type: "normal", label: items.length === 0 ? WORDS.inbox : `${WORDS.inbox} (${items.length})`, action: "open-inbox" },
      ...items.slice(0, TRAY_ITEMS).map(itemEntry),
      { type: "divider" },
      { type: "normal", label: WORDS.openApp, action: "open-inbox" },
      { type: "normal", label: WORDS.quit, action: "quit" },
    ];
    this.options.port.setMenu(entries);
  }
}
