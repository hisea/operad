// One list the app holds and keeps current: it reads when asked, and again
// when the change stream says something it names changed (one read at a
// time, and one after it for the changes that came meanwhile). An answer is
// shown only when no newer one was, and only while the server it came from is
// the server in use (`server`): a read that ends late, across a change of
// server too, is dropped. A read that fails keeps what is shown, and says why in `failure` until a read answers.
import { computed, effect, signal, untracked } from "nsh";
import { messageOf } from "../../desktop/src/logic/host";
import { WORDS } from "../../desktop/src/logic/words";
import { Answers, CoalescedRead, type Change, type ChangeHub, type ReadClock } from "../../desktop/src/logic/changes";

export const READ_MS = 8_000;

export class Feed<T> {
  private readonly held = signal<{ readonly server: unknown; readonly value: T } | undefined>(undefined);
  /** What the last accepted read gave, while its server is the one in use; undefined until one did. */
  readonly value = computed((): T | undefined => {
    const now = this.held();
    return now !== undefined && now.server === this.server() ? now.value : undefined;
  });
  /** Why the last read of the server in use failed, in the server's words; undefined after a read that answered. */
  readonly failure = signal<string | undefined>(undefined);
  private readonly answers = new Answers();
  private readonly reader: CoalescedRead;
  private readonly unsubscribe: () => void;
  private readonly gone = signal(false);
  /** The last read was asked for before the server was there; read again when it comes. */
  private unread = false;

  /**
   * `read` starts a read of the server in use, or returns undefined when there is none or the list is not wanted
   * now. `server` names the server in use (a new one is another value). `relevant` says which changes make it read again.
   */
  constructor(
    private readonly read: () => Promise<T> | undefined,
    private readonly server: () => unknown,
    relevant: (change: Change) => boolean,
    hub: ChangeHub,
    private readonly clock: ReadClock,
  ) {
    this.reader = new CoalescedRead(() => this.run(), clock);
    this.unsubscribe = hub.subscribe((change) => {
      if (relevant(change)) this.reader.request();
    });
    // A read asked for before the client was there returned nothing: read it once the client is there.
    let first = true;
    effect(() => {
      if (this.gone()) return;
      const server = this.server();
      if (first) {
        first = false;
        return;
      }
      if (server === undefined) return;
      untracked(() => {
        if (this.unread) this.reader.request();
      });
    });
  }

  /** Reads again soon. */
  reload(): void {
    this.failure.set(undefined);
    this.reader.request();
  }

  /** The list is no longer wanted. */
  dispose(): void {
    this.gone.set(true);
    this.unsubscribe();
    this.reader.dispose();
  }

  private run(): Promise<void> {
    const reading = this.read();
    if (reading === undefined) {
      this.unread = true;
      return Promise.resolve();
    }
    this.unread = false;
    const server = this.server();
    const ticket = this.answers.ticket();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) this.clock.clearTimeout(timer);
        resolve();
      };
      const timer = this.clock.setTimeout(() => {
        if (settled) return;
        if (!this.gone() && this.server() === server) this.failure.set(messageOf(new Error(WORDS.reconnecting)));
        finish();
      }, READ_MS);
      reading.then(
        (value) => {
          if (settled) return;
          if (!this.gone() && this.server() === server && this.answers.accept(ticket)) {
            this.held.set({ server, value });
            this.failure.set(undefined);
          }
          finish();
        },
        (error: unknown) => {
          if (settled) return;
          // A read that fails keeps what is shown.
          if (!this.gone() && this.server() === server) this.failure.set(messageOf(error));
          finish();
        },
      );
    });
  }
}
