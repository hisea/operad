// The inbox the app holds: one owner for the held inbox, the sidebar's count and the menu bar's inbox. Every
// writer (a read for the other pages, the menu bar's read, the first read after a connect, the Inbox page's
// own list, a question that was answered) goes through it, so they share one order: an answer is taken only
// when nothing newer (a later read's answer, or a person's own action) was shown.
import type { Inbox } from "../api/operad-api";
import { Answers } from "./changes";
import { inboxWithout, withoutReviews } from "./tasks";

/** The order of the answers a list takes: a number when a read starts, and whether its answer may be shown. */
export interface Tickets {
  ticket(): number;
  accept(ticket: number): boolean;
}

export class HeldInbox implements Tickets {
  private readonly answers = new Answers();
  private held: Inbox | undefined;
  /** What a person took out before any inbox was held: a read that began before it must not bring it back. */
  private removed: { readonly ticket: number; readonly key: string }[] = [];

  /** `show` is given every accepted inbox, to every place that shows it at once. */
  constructor(private readonly show: (inbox: Inbox) => void) {}

  /** The inbox held now. */
  current(): Inbox | undefined {
    return this.held;
  }

  ticket(): number {
    return this.answers.ticket();
  }

  accept(ticket: number): boolean {
    return this.answers.accept(ticket);
  }

  /** Shows an inbox that was accepted (by `accept`, or a person's action) to every place. */
  give(inbox: Inbox): void {
    this.held = withoutReviews(inbox);
    this.show(this.held);
  }

  /**
   * Reads the inbox and shows it when no newer answer was shown meanwhile. Resolves with the inbox held after
   * that, or undefined when there is no server; a failed read rejects and leaves what is held.
   */
  async read(fetch: () => Promise<Inbox> | undefined): Promise<Inbox | undefined> {
    const reading = fetch();
    if (reading === undefined) return undefined;
    const ticket = this.answers.ticket();
    const inbox = await reading;
    if (this.answers.accept(ticket)) {
      this.give(this.removed.filter((gone) => gone.ticket > ticket).reduce((left, gone) => inboxWithout(left, gone.key), inbox));
    }
    return this.held;
  }

  /** A question was answered or ended (a person's action): the held inbox loses it, and no earlier read brings it back. */
  without(key: string): void {
    const ticket = this.answers.ticket();
    const held = this.held;
    if (held === undefined) {
      this.removed.push({ ticket, key });
      return;
    }
    // Any read that began before is out of date now, whether or not the question was in what is held.
    this.answers.accept(ticket);
    const next = inboxWithout(held, key);
    if (next.items.length !== held.items.length) this.give(next);
  }

  /** A new server: no answer of a read that began before is taken. */
  restart(): void {
    this.answers.clear();
    this.removed = [];
  }
}
