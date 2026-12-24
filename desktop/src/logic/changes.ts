// The change stream (`changeEvents`): the app follows it once, and what shows a
// list reads the list again when it says the list changed. The events carry no
// content, so the lists stay the one source.
import type { ChangeEvent, OperadClient, StreamEvent } from "../api/operad-api";
import { followStream, type FollowState } from "./chatstate";

/** What the lists are told: events that came, or a reconnect after which anything may have changed. */
export interface Change {
  readonly events: readonly ChangeEvent[];
  readonly reconnected: boolean;
}

/** The clock reads wait on; the app's own, which a test moves by hand. */
export interface ReadClock {
  setTimeout(tick: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The least time between two reads of one list that a change asked for. */
export const READ_GAP_MS = 250;

/** Tells the lists of the stream's events; one hub for the whole app. */
export class ChangeHub {
  private readonly listeners = new Set<(change: Change) => void>();
  private following: AbortController | undefined;
  /** Called when the stream goes live or away. */
  onLive: ((live: boolean) => void) | undefined;

  /** Calls `listener` with each change until the returned function is called. */
  subscribe(listener: (change: Change) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  emit(change: Change): void {
    for (const listener of [...this.listeners]) listener(change);
  }

  /** Follows the stream of `client`; a new call stops the one before. Returns what stops it. */
  follow(client: OperadClient, wait?: (ms: number, signal: AbortSignal) => Promise<void>): () => void {
    this.following?.abort();
    const control = new AbortController();
    this.following = control;
    void followStream<ChangeEvent>({
      open: (last, signal) => client.changeEvents(last, signal),
      from: "",
      onEvent: (event: StreamEvent<ChangeEvent>) => this.emit({ events: [event.data], reconnected: false }),
      onState: (state: FollowState) => {
        if (state === "reconnecting") {
          this.onLive?.(false);
          return;
        }
        this.onLive?.(true);
        // What changed before the stream was live, or while it was away, is not known: everything shown reads once.
        this.emit({ events: [], reconnected: true });
      },
      signal: control.signal,
      ...(wait === undefined ? {} : { wait }),
    });
    return () => control.abort();
  }
}

/** True when the change may change a task list: any task, or only an owner's when the list is one owner's. */
export function touchesTasks(change: Change, owner?: { readonly project?: string | undefined; readonly bot?: string | undefined }): boolean {
  if (change.reconnected) return true;
  return change.events.some((event) => {
    if (event.type !== "task") return false;
    if (owner?.project !== undefined) return event.owner.type === "project" && event.owner.id === owner.project;
    if (owner?.bot !== undefined) return event.owner.type === "bot" && event.owner.id === owner.bot;
    return true;
  });
}

/** True when the change may change the list of projects: the server says so, or the stream began again. An older server never says so. */
export function touchesProjects(change: Change): boolean {
  return change.reconnected || change.events.some((event) => event.type === "projects");
}

/** True when the change may change the inbox: a task, a question, a login or a bot. */
export function touchesInbox(change: Change): boolean {
  return change.reconnected || change.events.some((event) => event.type !== "usage");
}

/** True when the plans may be read again: the server says a reading of one ended, or the stream began again. */
export function touchesUsage(change: Change): boolean {
  return change.reconnected || change.events.some((event) => event.type === "usage");
}

/** True when the change may change what can be chosen of an agent: the server says so when a list of models arrives, or the stream began again. */
export function touchesModels(change: Change): boolean {
  return change.reconnected || change.events.some((event) => event.type === "agents");
}

/**
 * Reads one list again for the changes asked for: one read under way at most,
 * and one after it however many were asked for meanwhile, started `gapMs` after
 * the one before ends (so a read that was quick is not followed at once by
 * another). The first request after a quiet time reads at once. Nothing is read
 * after `dispose`.
 */
export class CoalescedRead {
  private reading = false;
  private again = false;
  private timer: unknown;
  private disposed = false;

  constructor(
    private readonly read: () => Promise<void>,
    private readonly clock: ReadClock,
    private readonly gapMs: number = READ_GAP_MS,
  ) {}

  request(): void {
    if (this.disposed) return;
    // While a read is under way, and for the gap after every read, a request waits for the one read after it.
    if (this.reading || this.timer !== undefined) {
      this.again = true;
      return;
    }
    this.start();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private start(): void {
    this.reading = true;
    const done = (): void => {
      this.reading = false;
      if (this.disposed) return;
      this.timer = this.clock.setTimeout(() => {
        this.timer = undefined;
        if (!this.again || this.disposed) return;
        this.again = false;
        this.start();
      }, this.gapMs);
    };
    this.read().then(done, done);
  }
}

/** Takes numbers for reads and says whether an answer is still wanted: one older than one already shown is not. */
export class Answers {
  private issued = 0;
  private shown = 0;

  /** A number for a read that starts now. */
  ticket(): number {
    this.issued += 1;
    return this.issued;
  }

  /** Every read that began before now is out of date: its answer is never taken (a new server). */
  clear(): void {
    this.issued += 1;
    this.shown = this.issued;
  }

  /** True when the answer of read `ticket` may be shown; it is then the newest shown. */
  accept(ticket: number): boolean {
    if (ticket < this.shown) return false;
    this.shown = ticket;
    return true;
  }
}

/** The next list that shows what the old one showed, keeping each item that did not change as the same object. */
export function keepSame<T>(before: readonly T[], next: readonly T[], key: (item: T) => string): readonly T[] {
  const old = new Map(before.map((item) => [key(item), item]));
  const items = next.map((item) => {
    const kept = old.get(key(item));
    return kept !== undefined && JSON.stringify(kept) === JSON.stringify(item) ? kept : item;
  });
  return items.length === before.length && items.every((item, index) => item === before[index]) ? before : items;
}
