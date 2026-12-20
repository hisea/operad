// One list the app holds and keeps current: it reads when asked, and again
// when the change stream says something it names changed (one read at a
// time, and one after it for the changes that came meanwhile). An answer is
// shown only when no newer one was, and only while the server it came from is
// the server in use (`server`): a read that ends late, across a change of
// server too, is dropped. A read that fails keeps what is shown, and says why in `failure` until a read answers.
import { computed, signal } from "nsh";
import { messageOf } from "../../desktop/src/logic/host";
import { Answers, CoalescedRead, type Change, type ChangeHub, type ReadClock } from "../../desktop/src/logic/changes";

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
  private gone = false;

  /**
   * `read` starts a read of the server in use, or returns undefined when there is none or the list is not wanted
   * now. `server` names the server in use (a new one is another value). `relevant` says which changes make it read again.
   */
  constructor(
    private readonly read: () => Promise<T> | undefined,
    private readonly server: () => unknown,
    relevant: (change: Change) => boolean,
    hub: ChangeHub,
    clock: ReadClock,
  ) {
    this.reader = new CoalescedRead(() => this.run(), clock);
    this.unsubscribe = hub.subscribe((change) => {
      if (relevant(change)) this.reader.request();
    });
  }

  /** Reads again soon. */
  reload(): void {
    this.failure.set(undefined);
    this.reader.request();
  }

  /** The list is no longer wanted. */
  dispose(): void {
    this.gone = true;
    this.unsubscribe();
    this.reader.dispose();
  }

  private async run(): Promise<void> {
    const reading = this.read();
    if (reading === undefined) return;
    const server = this.server();
    const ticket = this.answers.ticket();
    try {
      const value = await reading;
      if (!this.gone && this.server() === server && this.answers.accept(ticket)) {
        this.held.set({ server, value });
        this.failure.set(undefined);
      }
    } catch (error) {
      // A read that fails keeps what is shown.
      if (!this.gone && this.server() === server) this.failure.set(messageOf(error));
    }
  }
}
