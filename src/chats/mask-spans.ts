/**
 * Where secret values stand in a text, and the text with those places taken
 * out. Values that overlap go as one place: replacing one of them first would
 * leave the rest of the other in the text.
 */

export const MASK = "***";

/** The forms a value is looked for in: as it is, and as JSON writes it inside a string. */
export function secretForms(secrets: readonly string[]): readonly string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    forms.add(secret);
    forms.add(JSON.stringify(secret).slice(1, -1));
  }
  return [...forms];
}

/** A stretch of a text to take out, from `start` up to `end`. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** The places of every occurrence of every form, in order; occurrences that share a character are one place. */
export function spansOf(text: string, forms: readonly string[]): readonly Span[] {
  const found: Span[] = [];
  for (const form of forms) {
    for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + 1)) {
      found.push({ start: at, end: at + form.length });
    }
  }
  found.sort((left, right) => left.start - right.start);
  const spans: { start: number; end: number }[] = [];
  for (const span of found) {
    const last = spans.at(-1);
    if (last !== undefined && span.start < last.end) last.end = Math.max(last.end, span.end);
    else spans.push({ ...span });
  }
  return spans;
}

/** The text from `from` up to `to`, with every part of a place that lies in it replaced. */
export function maskRange(text: string, spans: readonly Span[], from: number, to: number): string {
  let masked = "";
  let at = from;
  for (const { start, end } of spans) {
    if (end <= from || start >= to) continue;
    masked += `${text.slice(at, Math.max(at, start))}${MASK}`;
    at = end;
  }
  return at < to ? masked + text.slice(at, to) : masked;
}
