/**
 * The secret values taken out of a reply while it is written, a piece at a
 * time. Only the new piece and the end held back before it are looked at, with
 * enough of what was already sent that a value added meanwhile is seen where it
 * straddles the two. What is sent over the pieces is what masking the whole
 * reply at once would give, up to the end that could still begin a value.
 */

import { maskRange, secretForms, spansOf } from "./mask-spans.ts";

/** How much of what was sent is kept, for a value that is added later and began there. */
export const SENT_KEPT = 8_192;

export class LiveMask {
  /** The end of what was sent, as the agent said it, then what is held back. */
  private text = "";
  /** How much of `text` was sent. */
  private sent = 0;
  private secrets: readonly string[] | undefined;
  private forms: readonly string[] = [];
  private longest = 0;

  /** Takes the next piece and gives what may be sent now, with `secrets` the values to hide at this moment. */
  push(piece: string, secrets: readonly string[]): string {
    this.take(secrets);
    this.text += piece;
    const spans = spansOf(this.text, this.forms);
    let cut = this.partialFrom();
    // A place is sent whole or not yet: what overlaps it may still make it longer.
    for (let at = spans.length - 1; at >= 0; at -= 1) {
      const span = spans[at];
      if (span !== undefined && span.start < cut && cut < span.end) cut = span.start;
    }
    if (cut <= this.sent) return "";
    const out = maskRange(this.text, spans, this.sent, cut);
    this.sent = cut;
    this.trim();
    return out;
  }

  private take(secrets: readonly string[]): void {
    if (secrets === this.secrets) return;
    this.secrets = secrets;
    this.forms = secretForms(secrets);
    this.longest = this.forms.reduce((longest, form) => Math.max(longest, form.length), 0);
  }

  /** Where the earliest end of the text that could be the beginning of a value starts; the length when none could. */
  private partialFrom(): number {
    const { text } = this;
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

  private trim(): void {
    const drop = this.sent - Math.max(SENT_KEPT, this.longest);
    // Cut now and then, not at every piece: each cut copies what stays.
    if (drop < SENT_KEPT) return;
    this.text = this.text.slice(drop);
    this.sent -= drop;
  }
}
