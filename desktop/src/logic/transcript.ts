/**
 * What an agent's message shows in a task's chat, apart from how: its words
 * and its steps (thinking and tool calls) in order, the steps between two
 * pieces of words grouped into runs, each run's counts, its lines with the
 * calls of one tool in a row folded into one, and the refused calls that are
 * never folded away. The reply still being written is the same, built from the
 * steps the stream has sent and the words so far.
 */
import type { Message, MessageItem, MessageThinkingItem, MessageToolItem } from "../api/operad-api";
import { WORDS } from "./words";

/** One step of the agent: a piece of thinking or a tool call. */
export type Step = MessageThinkingItem | MessageToolItem;

/** One call of a tool, as a line of an opened run. */
export interface CallLine {
  /** The call's place in its run, stable while the run grows. */
  readonly key: string;
  readonly name: string;
  readonly summary: string;
  readonly failed: boolean;
  /** The error line of a failed call; empty when the agent sent none. */
  readonly error: string;
}

/** One line of an opened run. */
export type RunLine =
  | { readonly kind: "thinking"; readonly key: string; readonly text: string }
  | ({ readonly kind: "call" } & CallLine)
  /** Calls of one tool in a row: the first summary and the count; opened, each call. */
  | { readonly kind: "calls"; readonly key: string; readonly name: string; readonly summary: string; readonly count: number; readonly calls: readonly CallLine[] };

/** A refused call: shown with its reason whether its run is folded or not. */
export interface Refusal {
  readonly key: string;
  readonly name: string;
  readonly summary: string;
  readonly reason: string;
}

/** The steps between two pieces of the agent's words. */
export interface Run {
  /** How many steps: every thinking and every call, however the lines fold them. */
  readonly steps: number;
  readonly failed: number;
  readonly refused: number;
  /** The lines of the opened run; refused calls are not among them, they are `refusals`. */
  readonly lines: readonly RunLine[];
  readonly refusals: readonly Refusal[];
  /** While the agent works: its latest step, said after the count. */
  readonly latest?: string;
}

/** A piece of an agent's message, in order: its words, or a run of its steps. */
export type Piece =
  | { readonly kind: "words"; readonly text: string }
  | { readonly kind: "run"; /** The run's place among the message's runs (from 0): where its fold state is kept. */ readonly ordinal: number; readonly run: Run };

/** A step the stream sent while the reply was written, and how much of the reply's words came before it. */
export interface LiveStep {
  readonly step: Step;
  readonly at: number;
}

const ELLIPSIS = "…";

/** The latest step as a line: the call's tool and summary, or the word for thinking. */
function latestOf(step: Step): string {
  if (step.kind === "thinking") return WORDS.thinking;
  const summary = step.summary ?? "";
  return summary === "" ? step.name : `${step.name} ${summary}`;
}

/** The run of these steps: counts, lines and refusals. */
export function buildRun(steps: readonly Step[], live = false): Run {
  let failed = 0;
  let refused = 0;
  const lines: RunLine[] = [];
  const refusals: Refusal[] = [];
  // The open group: ok calls of one tool in a row. Anything else closes it.
  let group: { name: string; calls: CallLine[] } | undefined;
  const flushGroup = (): void => {
    if (group === undefined) return;
    const [first, ...rest] = group.calls;
    if (first !== undefined) {
      lines.push(
        rest.length === 0
          ? { kind: "call", ...first }
          : { kind: "calls", key: first.key, name: first.name, summary: first.summary, count: group.calls.length, calls: group.calls },
      );
    }
    group = undefined;
  };
  steps.forEach((step, index) => {
    const key = String(index);
    if (step.kind === "thinking") {
      flushGroup();
      lines.push({ kind: "thinking", key, text: step.text });
      return;
    }
    const summary = step.summary ?? "";
    if (step.result === "refused") {
      refused += 1;
      flushGroup();
      refusals.push({ key, name: step.name, summary, reason: step.reason ?? step.error ?? "" });
      return;
    }
    const call: CallLine = { key, name: step.name, summary, failed: step.result === "failed", error: step.error ?? "" };
    if (call.failed) {
      failed += 1;
      flushGroup();
      lines.push({ kind: "call", ...call });
      return;
    }
    if (group !== undefined && group.name !== call.name) flushGroup();
    if (group === undefined) group = { name: call.name, calls: [] };
    group.calls.push(call);
  });
  flushGroup();
  const last = steps.at(-1);
  return {
    steps: steps.length,
    failed,
    refused,
    lines,
    refusals,
    ...(live && last !== undefined ? { latest: latestOf(last) } : {}),
  };
}

/** The pieces of a list of items in order; steps with no words between them are one run. */
function arrange(items: readonly MessageItem[], live: boolean): readonly Piece[] {
  const pieces: Piece[] = [];
  let steps: Step[] = [];
  let ordinal = 0;
  const flush = (last: boolean): void => {
    if (steps.length === 0) return;
    pieces.push({ kind: "run", ordinal, run: buildRun(steps, live && last) });
    ordinal += 1;
    steps = [];
  };
  for (const item of items) {
    if (item.kind !== "text") {
      steps.push(item);
      continue;
    }
    // Only words say anything: a piece of blanks does not part two runs.
    if (item.text.trim() === "") continue;
    flush(false);
    pieces.push({ kind: "words", text: item.text.trim() });
  }
  flush(true);
  return pieces;
}

/**
 * What an agent's message shows, in order. A message with no steps is its
 * words; one with steps is its words and its runs as the server stored them.
 * The words of the whole message come after the steps when the server left
 * some out past its limit or sent no words among them, so they are never lost.
 * A reply with no words at all shows its runs alone.
 */
export function messagePieces(message: Pick<Message, "text" | "items" | "itemsOmitted">): readonly Piece[] {
  const items = message.items ?? [];
  const words = message.text.trim();
  if (items.length === 0) return words === "" ? [] : [{ kind: "words", text: message.text }];
  const stored = arrange(items, false);
  const hasWords = stored.some((piece) => piece.kind === "words");
  if ((message.itemsOmitted ?? 0) === 0 && (hasWords || words === "")) return stored;
  const steps = arrange(
    items.filter((item) => item.kind !== "text"),
    false,
  );
  return words === "" ? steps : [...steps, { kind: "words", text: words }];
}

/** The reply being written: the steps sent so far, each placed after the words that came before it. */
export function livePieces(steps: readonly LiveStep[], output: string): readonly Piece[] {
  const items: MessageItem[] = [];
  let from = 0;
  for (const live of steps) {
    const at = Math.min(Math.max(live.at, from), output.length);
    if (at > from) items.push({ kind: "text", text: output.slice(from, at) });
    from = at;
    items.push(live.step);
  }
  if (from < output.length) items.push({ kind: "text", text: output.slice(from) });
  return arrange(items, true);
}

/**
 * One step of the stream added to the steps so far. Thinking grows in place:
 * the server sends the whole piece again each time it grows, so a thinking
 * step that continues the last one, with no words written between, replaces
 * it. Any other step is a new one.
 */
export function withStep(steps: readonly LiveStep[], step: Step, at: number): readonly LiveStep[] {
  const last = steps.at(-1);
  if (last !== undefined && step.kind === "thinking" && last.step.kind === "thinking" && last.at === at) {
    // The server cuts a long thinking with an ellipsis; what grows from there continues it.
    const before = last.step.text.endsWith(ELLIPSIS) ? last.step.text.slice(0, -1) : last.step.text;
    if (step.text.startsWith(before)) return [...steps.slice(0, -1), { step, at }];
  }
  return [...steps, { step, at }];
}

/** The count and what went wrong, as words: "31 steps", then "1 failed" and "1 refused" when there were any. */
export function runWords(run: Run): { readonly count: string; readonly problems: readonly string[] } {
  return {
    count: WORDS.steps(run.steps),
    problems: [...(run.failed === 0 ? [] : [WORDS.failedCount(run.failed)]), ...(run.refused === 0 ? [] : [WORDS.refusedCount(run.refused)])],
  };
}

/** How tall an opened run may be, in lines: past it the list scrolls inside. */
export const RUN_LINES = 13;
/** The height of one line of an opened run, in points (3 + 18 + 3). */
export const RUN_LINE_HEIGHT = 24;
