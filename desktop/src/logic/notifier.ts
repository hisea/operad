// The Mac's notifications and the Dock's count (docs/backlog/notifications.md). It is given every inbox the app holds and
// tells the system what ./notices.ts says; the system is a port, so the tests stand in for it. While the switch is off
// it still follows the inbox, so turning it on does not tell what already waits.
import type { Inbox } from "../api/operad-api";
import { messageOf, type OpenTarget } from "./host";
import { compareInboxes, isInView, noticeTarget, type InView, type Notice, type NoticeState } from "./notices";

/** Whether the system lets the app show notifications: not asked yet, allowed, refused, or never here (not a packaged app). */
export type NoticePermission = "default" | "granted" | "denied" | "unavailable";

/** The system's notifications and the count on the app's icon. */
export interface NoticePort {
  permission(): Promise<NoticePermission>;
  /** Asks the person, with the system's own question. */
  requestPermission(): Promise<NoticePermission>;
  /** Whether the system took it. */
  show(notice: Notice): Promise<boolean>;
  close(id: string): Promise<void>;
  /** Takes away every notification of the app, an earlier run's too. */
  closeAll(): Promise<void>;
  setBadge(count: number): Promise<void>;
  /** The person pressed a notification, the one that started the app too. */
  onPress(listener: (id: string) => void): void;
}

export interface NotifierOptions {
  readonly port: NoticePort;
  /** Whether the switch is on when the app starts. */
  readonly on: boolean;
  /** What the person has in front of them now; undefined while the app's window is not in front. */
  readonly view: () => InView | undefined;
  /** The name of the bot or project a chat with no task belongs to. */
  readonly nameOf: (chat: string) => string | undefined;
  /** Brings the app forward and opens a place. */
  readonly open: (target: OpenTarget) => void;
  /** What the system allows, each time it says so. */
  readonly onPermission: (permission: NoticePermission) => void;
  readonly log?: (line: string) => void;
}

export class Notifier {
  private on: boolean;
  private state: NoticeState | undefined;
  private count = 0;
  private badge = 0;
  /** The system is told one thing after another, so a notification is never taken away before it is shown. */
  private told: Promise<void> = Promise.resolve();
  /** Counts the answers to the system's question: a permission read that began before one is out of date. */
  private answers = 0;

  constructor(private readonly options: NotifierOptions) {
    this.on = options.on;
    options.port.onPress((id) => options.open(noticeTarget(id)));
  }

  /** The app holds another inbox; `known` is false while it stands in for a server that has not answered yet. */
  inbox(inbox: Inbox, known: boolean): void {
    if (!known) {
      this.state = undefined;
      this.count = 0;
      if (this.on) this.takeAllAway();
      return;
    }
    const view = this.options.view();
    const change = compareInboxes(this.state, inbox.items, (item) => !this.on || isInView(item, view), this.options.nameOf);
    this.state = change.state;
    this.count = inbox.items.length;
    if (!this.on) return;
    for (const id of change.close) this.tell(() => this.options.port.close(id));
    for (const notice of change.show) this.tell(() => this.show(notice));
    this.showCount();
  }

  /** The person turned the switch. Turned on, the system asks them if it never did; turned off, everything shown goes. */
  async turn(on: boolean): Promise<void> {
    if (this.on === on) return;
    this.on = on;
    if (!on) {
      if (this.state !== undefined) this.state = { ...this.state, shown: new Map(), rest: new Set(), restShown: false };
      this.takeAllAway();
      return;
    }
    this.showCount();
    try {
      const now = await this.options.port.permission();
      if (now !== "default") {
        this.options.onPermission(now);
        return;
      }
      const answer = await this.options.port.requestPermission();
      this.answers += 1;
      this.options.onPermission(answer);
    } catch (error) {
      this.log(error);
    }
  }

  /** Reads again what the system allows (it changes in System Settings); it asks nobody. */
  async readPermission(): Promise<void> {
    const answers = this.answers;
    try {
      const now = await this.options.port.permission();
      if (answers === this.answers) this.options.onPermission(now);
    } catch (error) {
      this.log(error);
    }
  }

  /** Resolves when the system was told everything so far. */
  settled(): Promise<void> {
    return this.told;
  }

  private async show(notice: Notice): Promise<void> {
    // Not taken: the person may have refused them in System Settings since.
    if (!(await this.options.port.show(notice))) await this.readPermission();
  }

  private takeAllAway(): void {
    this.tell(() => this.options.port.closeAll());
    this.showCount();
  }

  private showCount(): void {
    const next = this.on ? this.count : 0;
    if (next === this.badge) return;
    this.badge = next;
    this.tell(() => this.options.port.setBadge(next));
  }

  private tell(run: () => Promise<void>): void {
    this.told = this.told.then(run).catch((error: unknown) => this.log(error));
  }

  private log(error: unknown): void {
    (this.options.log ?? console.log)(`notifications: ${messageOf(error)}`);
  }
}
