/**
 * What is left of each plan, for the menu bar, both apps' card of /usage and the agents line of /queues: how a window
 * and its row are said, the read of them, and what the card of /usage shows (boards CommandUsage, PhoneUsage).
 */
import type { OperadClient, Usage, UsageList, UsageWindow } from "../api/operad-api";
import { Answers } from "./changes";
import { serverLineText } from "./serverlines";
import { span } from "./steps";
import { WORDS } from "./words";

export function percent(window: UsageWindow): number {
  return Math.round(Math.min(100, Math.max(0, window.leftPercent)));
}

/** The window with the least share left: the server's choice, or found from the windows. */
export function tightestOf(row: Usage): UsageWindow | undefined {
  if (row.tightest !== undefined) return row.tightest;
  let found: UsageWindow | undefined;
  for (const window of row.windows) if (found === undefined || window.leftPercent < found.leftPercent) found = window;
  return found;
}

/** The share left as a row says it, `12% left`: the words of the usage line without its window's name. */
export function shareLeft(window: UsageWindow): string {
  return WORDS.usageLine("", percent(window), undefined).trim();
}

export function windowName(window: UsageWindow): string {
  return window.group === undefined ? window.label : `${window.label}, ${window.group}`;
}

/** The line under a row whose numbers are old or could not be read, or undefined when they are current. */
export function staleLine(row: Usage, now: number): string | undefined {
  if (!row.stale && row.error === undefined && row.errorLine === undefined) return undefined;
  if (row.errorLine !== undefined) return WORDS.notCurrentLine(serverLineText(row.errorLine));
  if (row.error !== undefined) return WORDS.notCurrentLine(row.error);
  return row.checkedAt === undefined ? WORDS.notCurrentLine(WORDS.noNumbers) : WORDS.notCurrentRead(span(now - row.checkedAt));
}

// ---------------------------------------------------------------- the read

const known = new WeakMap<OperadClient, readonly Usage[]>();
const order = new WeakMap<OperadClient, Answers>();

/** Reads what is left and keeps it for the client, so that a card opened later shows it at once. */
export async function readUsage(client: OperadClient, signal?: AbortSignal): Promise<UsageList> {
  const answers = order.get(client) ?? new Answers();
  order.set(client, answers);
  const ticket = answers.ticket();
  const list = await client.readAgentUsage(signal);
  // Nothing is kept of a read whose card was closed, nor of one that ends after a later one did: both may be older.
  if (signal?.aborted !== true && answers.accept(ticket)) known.set(client, list.usage);
  return list;
}

/** What the last read of this client that worked said; undefined before the first. */
export function knownUsage(client: OperadClient): readonly Usage[] | undefined {
  return known.get(client);
}

// ---------------------------------------------------------------- the card

/** The share left at or under which the card warns (the card's boards). The server has no limit of its own for this. */
export const CARD_LOW_LEFT_PERCENT = 20;

export type WindowState = "plain" | "low" | "limit";

export interface UsageWindowRow {
  readonly name: string;
  /** How much of the bar is filled: what is left, 0 to 100. */
  readonly share: number;
  /** `60% left`, or `Limit reached`. */
  readonly shareText: string;
  /** `resets in 2h 5m`, when the time is known. */
  readonly reset?: string;
  readonly state: WindowState;
  /** What a screen reader says of the row. */
  readonly label: string;
}

export interface UsageGroup {
  readonly key: string;
  /** The subscription's name, without its plan. */
  readonly name: string;
  readonly plan?: string;
  /** Why the numbers are old or missing. */
  readonly note?: string;
  /** The numbers shown are old: the rows are drawn weak. */
  readonly old: boolean;
  readonly rows: readonly UsageWindowRow[];
}

export interface UsageView {
  /** The tightest window of all subscriptions, beside the command's name on the desktop. */
  readonly head?: { readonly text: string; readonly state: WindowState };
  readonly groups: readonly UsageGroup[];
}

function stateOf(window: UsageWindow): WindowState {
  if (window.limited === true || window.leftPercent <= 0) return "limit";
  return percent(window) <= CARD_LOW_LEFT_PERCENT ? "low" : "plain";
}

function windowRow(window: UsageWindow, now: number): UsageWindowRow {
  const state = stateOf(window);
  const name = windowName(window);
  const shareText = state === "limit" ? WORDS.limitReached : shareLeft(window);
  const reset = window.resetsAt === undefined ? undefined : WORDS.resetsInLine(span(window.resetsAt - now));
  return {
    name,
    share: state === "limit" ? 0 : percent(window),
    shareText,
    ...(reset === undefined ? {} : { reset }),
    state,
    label: WORDS.joined(reset === undefined ? [name, shareText] : [name, shareText, reset]),
  };
}

/** The title without the plan the server put at its end: `Claude` of `Claude Max 20x`. */
function nameOf(row: Usage): string {
  const tail = row.plan === undefined ? undefined : ` ${row.plan}`;
  return tail !== undefined && row.title.endsWith(tail) ? row.title.slice(0, -tail.length) : row.title;
}

function usageGroup(row: Usage, now: number): UsageGroup {
  const rows = row.windows.map((window) => windowRow(window, now));
  const stale = staleLine(row, now);
  // With numbers still shown, the line says how old they are; without any, why there are none.
  const note = rows.length === 0 ? (stale ?? WORDS.noNumbers) : stale === undefined || row.checkedAt === undefined ? stale : WORDS.notCurrentRead(span(now - row.checkedAt));
  return {
    key: row.id,
    name: nameOf(row),
    ...(row.plan === undefined ? {} : { plan: row.plan }),
    ...(note === undefined ? {} : { note }),
    old: stale !== undefined && rows.length > 0,
    rows,
  };
}

/** The window with the least left of those whose numbers are current; the first of equals. */
function headOf(usage: readonly Usage[], now: number): UsageView["head"] {
  let found: { readonly row: Usage; readonly window: UsageWindow; readonly left: number } | undefined;
  for (const row of usage) {
    if (staleLine(row, now) !== undefined) continue;
    for (const window of row.windows) {
      const left = stateOf(window) === "limit" ? 0 : window.leftPercent;
      if (found === undefined || left < found.left) found = { row, window, left };
    }
  }
  if (found === undefined) return undefined;
  const state = stateOf(found.window);
  const what = `${nameOf(found.row)} ${windowName(found.window)}`;
  return { text: state === "limit" ? WORDS.limitReachedNamed(what) : `${what} ${shareLeft(found.window)}`, state };
}

export function usageView(usage: readonly Usage[], now: number): UsageView {
  const head = headOf(usage, now);
  return { ...(head === undefined ? {} : { head }), groups: usage.map((row) => usageGroup(row, now)) };
}

/** The wait, from `at`, until a time the card shows is written differently; undefined when it shows none that runs. */
export function usageChangeIn(usage: readonly Usage[], at: number): number | undefined {
  // `span` rounds to the nearest minute, so what is written changes half a minute off each whole one.
  const past = (ms: number): number => (((ms + 30_000) % 60_000) + 60_000) % 60_000;
  const waits = usage.flatMap((row) => [
    // Time left runs down to its reset, and stays at none after it.
    ...row.windows.flatMap((window) => (window.resetsAt === undefined || window.resetsAt <= at ? [] : [past(window.resetsAt - at) + 1])),
    // Time since a read runs up.
    ...(row.checkedAt === undefined || staleLine(row, at) === undefined ? [] : [60_000 - past(at - row.checkedAt)]),
  ]);
  return waits.length === 0 ? undefined : Math.min(...waits);
}
