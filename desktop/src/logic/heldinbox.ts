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
  /** The server has answered (what is held is its inbox, not the empty one that stands in until it does). */
  private known = false;
  /** Counts the servers (and reconnects) the held inbox has been of: a read of an earlier one is not read again. */
  private epoch = 0;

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
    this.known = true;
    this.held = withoutReviews(inbox);
    this.show(this.held);
  }

  /**
   * Reads the inbox and shows it when no newer answer was shown meanwhile. Resolves with the inbox held after
   * that, or undefined when there is no server; a failed read rejects and leaves what is held. An answer that
   * was too old, with nothing held to stand in for it, is read again (a few times at most).
   */
  async read(fetch: () => Promise<Inbox> | undefined, again = 2): Promise<Inbox | undefined> {
    const reading = fetch();
    if (reading === undefined) return undefined;
    const ticket = this.answers.ticket();
    const epoch = this.epoch;
    const inbox = await reading;
    if (this.answers.accept(ticket)) this.give(inbox);
    else if (!this.known && again > 0 && epoch === this.epoch) return this.read(fetch, again - 1);
    return this.held;
  }

  /**
   * A question was answered or ended (a person's action). Every read that began before is out of date from now
   * on, whether or not anything is held yet; what is held loses the question.
   */
  without(key: string): void {
    this.answers.accept(this.answers.ticket());
    const held = this.held;
    if (held === undefined) return;
    const next = inboxWithout(held, key);
    if (next.items.length !== held.items.length) this.give(next);
  }

  /** The same server again: no answer of a read that began before is taken; what is held stays. */
  restart(): void {
    this.epoch += 1;
    this.answers.clear();
  }

  /** Another server, or none: what is held, counted and listed by the menu bar is emptied until its first answer. */
  reset(): void {
    this.epoch += 1;
    this.answers.clear();
    this.known = false;
    this.held = { items: [] };
    this.show(this.held);
  }
}
