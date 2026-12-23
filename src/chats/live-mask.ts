/**
 * The secret values taken out of a reply while it is written, a piece at a
 * time. Only the new piece and the end held back before it are looked at. When
 * the set of values changes, the whole reply is looked at again as the agent
 * said it: a mask already made says nothing of what it covers, so a longer
 * value could not be found around it. What is sent over the pieces is what
 * masking the whole reply at once would give, up to the end that could still
 * begin a value.
 */

import { maskRange, secretForms, spansOf } from "./mask-spans.ts";

export interface LiveSent {
  /** The set of values changed: `text` is all that may be sent of the reply, in place of what was sent before. */
  readonly again: boolean;
  readonly text: string;
}

export class LiveMask {
  /** What was sent, as the agent said it, for a value that is added later. */
  private readonly said: string[] = [];
  /** What the agent said and was not sent yet. */
  private held = "";
  private secrets: readonly string[] | undefined;
  private forms: readonly string[] = [];

  /** Takes the next piece and gives what may be sent now, with `secrets` the values to hide at this moment. */
  push(piece: string, secrets: readonly string[]): LiveSent {
    const again = this.take(secrets);
    this.held += piece;
    const spans = spansOf(this.held, this.forms);
    let cut = this.partialFrom();
    // A place is sent whole or not yet: what overlaps it may still make it longer.
    for (let at = spans.length - 1; at >= 0; at -= 1) {
      const span = spans[at];
      if (span !== undefined && span.start < cut && cut < span.end) cut = span.start;
    }
    if (cut === 0) return { again, text: "" };
    const text = maskRange(this.held, spans, 0, cut);
    this.said.push(this.held.slice(0, cut));
    this.held = this.held.slice(cut);
    return { again, text };
  }

  /** Takes the values; true when they changed, and all that was said is held again. */
  private take(secrets: readonly string[]): boolean {
    if (secrets === this.secrets) return false;
    const changed = this.secrets !== undefined;
    this.secrets = secrets;
    this.forms = secretForms(secrets);
    this.held = this.said.join("") + this.held;
    this.said.length = 0;
    return changed;
  }

  /** Where the earliest end of the text that could be the beginning of a value starts; the length when none could. */
  private partialFrom(): number {
    const text = this.held;
    let from = text.length;
    for (const form of this.forms) {
      const first = form[0] ?? "";
      for (let at = text.indexOf(first, Math.max(0, text.length - form.length + 1)); at >= 0 && at < from; at = text.indexOf(first, at + 1)) {
        if (form.startsWith(text.slice(at))) {
          from = at;
          break;
        }
      }
    }
    return from;
  }
}
