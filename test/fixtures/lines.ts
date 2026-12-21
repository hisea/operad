/** A child's output that a test waits on, one line at a time. */
export class Lines {
  readonly seen: string[] = [];
  private waiters: { readonly match: (line: string) => boolean; readonly resolve: (line: string) => void }[] = [];

  constructor(stream: ReadableStream<Uint8Array>) {
    void this.read(stream);
  }

  private async read(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let held = "";
    for await (const chunk of stream) {
      held += decoder.decode(chunk, { stream: true });
      let end = held.indexOf("\n");
      while (end >= 0) {
        const line = held.slice(0, end);
        held = held.slice(end + 1);
        end = held.indexOf("\n");
        this.seen.push(line);
        for (const waiter of [...this.waiters]) {
          if (!waiter.match(line)) continue;
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(line);
        }
      }
    }
  }

  /** The first line from `from` on that matches. */
  next(match: (line: string) => boolean, from = this.seen.length): Promise<string> {
    const found = this.seen.slice(from).find(match);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve) => this.waiters.push({ match, resolve }));
  }
}
