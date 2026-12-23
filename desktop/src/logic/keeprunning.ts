// The states of the question "Keep operad running on this computer?" (the
// FirstOpen and FirstOpenBusy boards): it asks, and after a yes it stays, busy,
// until the page that comes next can be shown or the start has failed. No view
// here.

export type KeepRunningState = "closed" | "asking" | "busy";

/** How long a connected app waits for what decides its first page, on the app's clock. */
export const FIRST_PAGE_LIMIT_MS = 10_000;

export class KeepRunningDialog {
  private state: KeepRunningState = "closed";
  private answered: ((yes: boolean) => void) | undefined;
  private asked: Promise<boolean> | undefined;
  /** The number of the newest question, so a limit set for one never closes a later one. */
  private turn = 0;

  constructor(
    private readonly changed: (state: KeepRunningState) => void,
    /** Waits `ms` on the app's clock. */
    private readonly wait: (ms: number) => Promise<void>,
  ) {}

  /** Opens the question; true for yes. A question already open is not asked twice. */
  ask(): Promise<boolean> {
    if (this.state === "asking" && this.asked !== undefined) return this.asked;
    this.turn += 1;
    this.asked = new Promise((done) => (this.answered = done));
    this.to("asking");
    return this.asked;
  }

  /** The person's answer. Only a question still open takes one, so a second press does nothing. */
  answer(yes: boolean): void {
    if (this.state !== "asking") return;
    this.to(yes ? "busy" : "closed");
    this.answered?.(yes);
  }

  /**
   * What the start came to. One that did not reach the server closes the dialog at once; one that did leaves
   * it until the page can be shown (`pageKnown`), and no longer than the limit.
   */
  connected(running: boolean): void {
    if (this.state !== "busy") return;
    if (!running) {
      this.to("closed");
      return;
    }
    const turn = this.turn;
    void this.wait(FIRST_PAGE_LIMIT_MS).then(() => {
      if (turn === this.turn) this.pageKnown();
    });
  }

  /** What the app shows next is decided. */
  pageKnown(): void {
    if (this.state === "busy") this.to("closed");
  }

  private to(state: KeepRunningState): void {
    this.state = state;
    this.changed(state);
  }
}
