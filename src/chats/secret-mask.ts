// The one set of secret values to hide. It holds the values of every running
// session, of any bot, each under the session it belongs to, and the present
// values of every bot. Everything that enters the store, a stream or the log is
// masked with the whole set: no question of whose value a text carries is asked.
// A value of a bot masked in the chat of another is right, it should not stand
// there either. A value has at least six characters, so normal text does not
// suffer. The set is built when a session starts or ends or the secrets change,
// never for a piece of text; with no value at all, nothing is done.

import { maskStoredText } from "./items.ts";

export interface SecretMaskOptions {
  /** The present values of every bot, read again whenever `refresh` is called. */
  readonly present?: (() => readonly string[]) | undefined;
}

export class SecretMask {
  private readonly source: (() => readonly string[]) | undefined;
  private readonly sessions = new Map<string, readonly string[]>();
  private present: readonly string[] = [];
  private all: readonly string[] = [];

  constructor(options: SecretMaskOptions = {}) {
    this.source = options.present;
    this.refresh();
  }

  /** Reads the present values again: a session starts or ends, or the secrets changed. */
  refresh(): void {
    this.present = this.source?.() ?? [];
    this.build();
  }

  /** A session starts with these values; they stay until it ends in any way. */
  begin(session: string, values: readonly string[]): void {
    this.sessions.set(session, values.filter((value) => value.length > 0));
    this.build();
  }

  /** The session ended in any way: its values go. */
  end(session: string): void {
    if (this.sessions.delete(session)) this.build();
  }

  /** The present values of every bot alone, not those a running session holds: what a new session takes. */
  presentValues(): readonly string[] {
    return this.present;
  }

  /** Every value in the set. */
  values(): readonly string[] {
    return this.all;
  }

  /** The text with every value replaced; the same text, not a copy, when there is nothing to replace. */
  text(text: string): string {
    return this.all.length === 0 ? text : maskStoredText(text, this.all, {});
  }

  /** A value of any shape with every text in it, a key's too, masked; the same object when the set is empty. */
  walk<T>(value: T): T {
    if (this.all.length === 0) return value;
    const walk = (item: unknown): unknown => {
      if (typeof item === "string") return this.text(item);
      if (Array.isArray(item)) return item.map(walk);
      if (typeof item === "object" && item !== null) {
        return Object.fromEntries(Object.entries(item).map(([key, inner]) => [this.text(key), walk(inner)]));
      }
      return item;
    };
    return walk(value) as T;
  }

  private build(): void {
    const found = new Set<string>(this.present);
    for (const values of this.sessions.values()) for (const value of values) found.add(value);
    // The same array while the values are the same: a reply being written looks at all of itself again for a new one.
    if (found.size === this.all.length && this.all.every((value) => found.has(value))) return;
    this.all = [...found];
  }
}
