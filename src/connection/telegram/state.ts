/**
 * The connection's own files under `<home>/telegram/`: the long-poll offset,
 * the handled update ids, the album records, the connected bot's name, what a
 * reply already sent, and the inbox messages sent to Telegram. None of them
 * holds the token.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomicSync } from "../../platform/atomic-write.ts";
import { isRecord } from "../../platform/support.ts";

/** The directory the connection keeps its own files in. */
export function telegramStateDirectory(home: string): string {
  return join(home, "telegram");
}

/** The file the next `getUpdates` offset and handled ids are in. */
export function telegramStatePath(home: string): string {
  return join(telegramStateDirectory(home), "state.json");
}

interface TelegramState {
  [key: string]: unknown;
}

function stateOf(home: string): TelegramState | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(telegramStatePath(home), "utf8"));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function writeState(home: string, state: TelegramState): void {
  writeJsonAtomicSync(telegramStatePath(home), state);
}

/**
 * The recorded offset; 0 when the file is missing or unusable, and when it was
 * recorded for another bot: the update ids of one bot say nothing of another's.
 */
export function readOffset(home: string, bot?: string): number {
  const parsed = stateOf(home);
  if (parsed === undefined) return 0;
  if (bot !== undefined && typeof parsed.bot === "string" && parsed.bot !== bot) return 0;
  const offset = parsed.offset;
  return typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? offset : 0;
}

/** Records the next offset, the time it was written and the bot it counts for. */
export function writeOffset(home: string, offset: number, at: number, bot?: string): void {
  const state = stateOf(home) ?? {};
  writeState(home, { ...state, offset, at, ...(bot === undefined ? {} : { bot }) });
}

/** How many handled update ids the state keeps. */
export const HANDLED_MAX = 500;

interface HandledEntry {
  readonly at: number;
}

function handledOf(value: unknown): Record<string, HandledEntry> {
  if (!isRecord(value)) return {};
  const kept: Record<string, HandledEntry> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.at !== "number") continue;
    kept[key] = { at: entry.at };
  }
  return kept;
}

/** Whether this update id was already handled for this bot. */
export function wasHandled(home: string, key: string, bot?: string): boolean {
  const state = stateOf(home);
  if (state === undefined) return false;
  if (bot !== undefined && typeof state.bot === "string" && state.bot !== bot) return false;
  return Object.hasOwn(handledOf(state.handled), key);
}

/** Records an update id as handled, keeping only the newest entries. */
export function markHandled(home: string, key: string, at: number, bot?: string): void {
  const state = stateOf(home) ?? {};
  const handled = { ...handledOf(state.handled), [key]: { at } };
  const kept = Object.entries(handled)
    .sort((left, right) => right[1].at - left[1].at)
    .slice(0, HANDLED_MAX);
  writeState(home, {
    ...state,
    handled: Object.fromEntries(kept),
    ...(bot === undefined ? {} : { bot }),
  });
}

/** The last poll error, without a token; cleared when a poll succeeds. */
export function readLastError(home: string): string | undefined {
  const parsed = stateOf(home);
  return parsed !== undefined && typeof parsed.lastError === "string" && parsed.lastError.length > 0
    ? parsed.lastError
    : undefined;
}

export function writeLastError(home: string, error: string | undefined): void {
  const state = stateOf(home) ?? {};
  const next: TelegramState = { ...state };
  if (error === undefined) delete next.lastError;
  else next.lastError = error;
  writeState(home, next);
}

/**
 * What is known of one album: its highest update id and when it was handled.
 */
export interface HandledAlbum {
  readonly max: number;
  readonly at: number;
}

/** How many handled albums the state keeps, newest first. */
export const RECENT_ALBUMS_MAX = 32;

function albumsOf(value: unknown): Record<string, HandledAlbum> {
  if (!isRecord(value)) return {};
  const found: Record<string, HandledAlbum> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || typeof entry.max !== "number" || typeof entry.at !== "number") continue;
    found[key] = { max: entry.max, at: entry.at };
  }
  return found;
}

/** Every handled album, by its group key; empty for another bot's state. */
export function readAlbums(home: string, bot?: string): Readonly<Record<string, HandledAlbum>> {
  const state = stateOf(home);
  if (state === undefined) return {};
  if (bot !== undefined && typeof state.bot === "string" && state.bot !== bot) return {};
  return albumsOf(state.albums);
}

/** Records an album as handled, keeping only the newest entries. */
export function writeAlbum(home: string, key: string, max: number, at: number, bot?: string): void {
  const state = stateOf(home) ?? {};
  const albums = { ...albumsOf(state.albums), [key]: { max, at } };
  const kept = Object.entries(albums)
    .sort((left, right) => right[1].at - left[1].at)
    .slice(0, RECENT_ALBUMS_MAX);
  writeState(home, {
    ...state,
    albums: Object.fromEntries(kept),
    ...(bot === undefined ? {} : { bot }),
  });
}

/** How many topic names are kept, newest first. */
export const RECENT_TOPICS_MAX = 64;

/** The file the names Telegram gave topics are in. */
export function telegramTopicsPath(home: string): string {
  return join(telegramStateDirectory(home), "topics.json");
}

interface TopicName {
  readonly name: string;
  readonly at: number;
}

function readTopics(home: string): Record<string, TopicName> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramTopicsPath(home), "utf8"));
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const topics: Record<string, TopicName> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (isRecord(value) && typeof value.name === "string" && value.name.length > 0) {
      topics[key] = { name: value.name, at: typeof value.at === "number" ? value.at : 0 };
    }
  }
  return topics;
}

/** The name Telegram gave a topic, when it gave one. */
export function readTopicName(home: string, chatId: number, threadId: number): string | undefined {
  return readTopics(home)[`${chatId}:${threadId}`]?.name;
}

/** Keeps the name a topic's created or edited service message gives, newest entries only. */
export function writeTopicName(home: string, chatId: number, threadId: number, name: string, at: number): void {
  if (name.length === 0) return;
  const topics = { ...readTopics(home), [`${chatId}:${threadId}`]: { name, at } };
  const kept = Object.entries(topics)
    .sort((left, right) => right[1].at - left[1].at)
    .slice(0, RECENT_TOPICS_MAX);
  writeJsonAtomicSync(telegramTopicsPath(home), Object.fromEntries(kept));
}

/** The file the connected bot's username is in. */
export function telegramBotPath(home: string): string {
  return join(telegramStateDirectory(home), "bot.json");
}

/** The username of the bot the token was last checked for. */
export function readBotName(home: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramBotPath(home), "utf8"));
  } catch {
    return undefined;
  }
  return isRecord(parsed) && typeof parsed.username === "string" ? parsed.username : undefined;
}

export function writeBotName(home: string, username: string): void {
  writeJsonAtomicSync(telegramBotPath(home), { username });
}

export function clearBotName(home: string): void {
  writeJsonAtomicSync(telegramBotPath(home), {});
}

/** What was sent of one assistant message. */
export interface SentRecord {
  /** How many chunks of the message reached Telegram. */
  readonly chunks: number;
  /** How many of the message's files were handled: sent, or answered with a line. */
  readonly files?: number | undefined;
  /** The Telegram `message_id` of the last chunk sent. */
  readonly telegramId?: number | undefined;
  /** The whole message is sent. */
  readonly done: boolean;
  /** Sending gave up; the chat's history says so. */
  readonly failed?: true | undefined;
  /** When the message was recorded, epoch milliseconds; missing on an older record. */
  readonly at?: number | undefined;
}

/** What the reply side remembers: since when it counts, and what it sent. */
export interface SentState {
  /** Epoch milliseconds before which a message is no longer new; a full sweep moves it forward. */
  readonly since: number;
  readonly sent: Readonly<Record<string, SentRecord>>;
}

/** The file the sent messages are recorded in. */
export function telegramSentPath(home: string): string {
  return join(telegramStateDirectory(home), "sent.json");
}

function recordOf(value: unknown): SentRecord | undefined {
  if (!isRecord(value) || typeof value.chunks !== "number" || typeof value.done !== "boolean") return undefined;
  return {
    chunks: value.chunks,
    done: value.done,
    ...(typeof value.files === "number" ? { files: value.files } : {}),
    ...(typeof value.telegramId === "number" ? { telegramId: value.telegramId } : {}),
    ...(value.failed === true ? { failed: true as const } : {}),
    ...(typeof value.at === "number" ? { at: value.at } : {}),
  };
}

/** How long a done record stays behind `since`; older done records are dropped. */
export const SENT_STATE_MARGIN_MS = 24 * 60 * 60 * 1_000;

/** A bounded sent state: a send that is not done stays, a done record stays within the margin. */
export function pruneSent(state: SentState, margin = SENT_STATE_MARGIN_MS): SentState {
  const cutoff = state.since - margin;
  const entries = Object.entries(state.sent);
  const kept = entries.filter(
    ([, record]) => record.done !== true || (record.at ?? state.since) >= cutoff,
  );
  if (kept.length === entries.length) return state;
  const sent: Record<string, SentRecord> = {};
  for (const [key, record] of kept) sent[key] = record;
  return { since: state.since, sent };
}

/** The recorded sends; `undefined` when the file is missing or unusable. */
export function readSent(home: string): SentState | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramSentPath(home), "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || typeof parsed.since !== "number" || !isRecord(parsed.sent)) return undefined;
  const sent: Record<string, SentRecord> = {};
  for (const [key, value] of Object.entries(parsed.sent)) {
    const record = recordOf(value);
    if (record === undefined) continue;
    sent[key] = record.at === undefined ? { ...record, at: parsed.since } : record;
  }
  return pruneSent({ since: parsed.since, sent });
}

/** Records the sends, replacing the file whole. */
export function writeSent(home: string, state: SentState): void {
  writeJsonAtomicSync(telegramSentPath(home), state);
}

/** One choice a question message offers as a button. */
export interface SentOption {
  readonly label: string;
  /** The raw choice an answer sends; `label` when unset. */
  readonly choice?: string | undefined;
}

/** One inbox message sent to one Telegram chat. */
export interface SentItem {
  readonly itemKey?: string | undefined;
  readonly kind: "task" | "question";
  /** The core chat of the item: a task's id or a bot's chat id. */
  readonly chat: string;
  readonly taskId?: string | undefined;
  readonly questionId?: string | undefined;
  readonly questionSeq?: number | undefined;
  readonly chatId: number;
  readonly messageId: number;
  /** The text as sent; "answered: X" is added to it. */
  readonly text: string;
  readonly options: readonly SentOption[];
  /** When it was sent, epoch milliseconds. */
  readonly at: number;
  /** The words the item was answered with; set once the message was changed. */
  readonly answered?: string | undefined;
}

/** What the pending side remembers, by the item and Telegram chat it was sent to. */
export type PendingState = Readonly<Record<string, SentItem>>;

/** The file the sent pending items are recorded in. */
export function telegramPendingPath(home: string): string {
  return join(telegramStateDirectory(home), "pending.json");
}

function optionOf(value: unknown): SentOption | undefined {
  if (!isRecord(value) || typeof value.label !== "string") return undefined;
  return {
    label: value.label,
    ...(typeof value.choice === "string" ? { choice: value.choice } : {}),
  };
}

function itemOf(value: unknown): SentItem | undefined {
  if (
    !isRecord(value) ||
    (value.kind !== "task" && value.kind !== "question") ||
    typeof value.chat !== "string" ||
    typeof value.chatId !== "number" ||
    typeof value.messageId !== "number" ||
    typeof value.text !== "string" ||
    typeof value.at !== "number" ||
    !Array.isArray(value.options)
  ) {
    return undefined;
  }
  const options = value.options.flatMap((entry: unknown) => {
    const option = optionOf(entry);
    return option === undefined ? [] : [option];
  });
  return {
    ...(typeof value.itemKey === "string" ? { itemKey: value.itemKey } : {}),
    kind: value.kind,
    chat: value.chat,
    chatId: value.chatId,
    messageId: value.messageId,
    text: value.text,
    options,
    at: value.at,
    ...(typeof value.taskId === "string" ? { taskId: value.taskId } : {}),
    ...(typeof value.questionId === "string" ? { questionId: value.questionId } : {}),
    ...(typeof value.questionSeq === "number" ? { questionSeq: value.questionSeq } : {}),
    ...(typeof value.answered === "string" ? { answered: value.answered } : {}),
  };
}

/** How many pending messages the state file keeps; older answered ones are dropped. */
export const PENDING_STATE_MAX = 100;

/** A bounded pending state: open items first, then the newest answered ones. */
export function prunePending(state: PendingState, keep = PENDING_STATE_MAX): PendingState {
  const entries = Object.entries(state);
  if (entries.length <= keep) return state;
  const open = entries.filter(([, item]) => item.answered === undefined).slice(-keep);
  const answered = entries.filter(([, item]) => item.answered !== undefined);
  const room = Math.max(0, keep - open.length);
  const kept = new Set([
    ...open.map(([key]) => key),
    ...answered.slice(-room).map(([key]) => key),
  ]);
  const bounded: Record<string, SentItem> = {};
  for (const [key, item] of entries) {
    if (kept.has(key)) bounded[key] = item;
  }
  return bounded;
}

/** The recorded pending sends; empty when the file is missing or unusable. */
export function readPending(home: string): PendingState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramPendingPath(home), "utf8"));
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const items: Record<string, SentItem> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const item = itemOf(value);
    if (item !== undefined) items[key] = item;
  }
  return prunePending(items);
}

/** Records the pending sends, replacing the file whole. */
export function writePending(home: string, state: PendingState): void {
  writeJsonAtomicSync(telegramPendingPath(home), state);
}
