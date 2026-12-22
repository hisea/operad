// The rules of the Mac's notifications (docs/backlog/notifications.md): what a notification of an inbox item says, where
// a press on it goes, and what to show and take away when one inbox follows another. Plain functions: the app's calls to
// the system are in ./notifier.ts.
import type { InboxItem } from "../api/operad-api";
import type { OpenTarget } from "./host";
import { itemLine, itemTask } from "./phoneinbox";
import { inboxItemKey, itemChat } from "./tasks";
import { WORDS } from "./words";

/** One notification: its id holds what a press opens, as a press can start the app anew. */
export interface Notice {
  readonly id: string;
  readonly title: string;
  readonly body?: string;
}

/** What the person has in front of them. */
export interface InView {
  /** The Inbox page is shown. */
  readonly inbox: boolean;
  /** The chats that are shown. */
  readonly chats: readonly string[];
}

/** The most notifications one change of the inbox shows; the rest are one line. */
export const NOTICES_AT_ONCE = 3;

const INBOX_PLACE = "inbox";
const CHAT_PLACE = "chat:";

/** The id of the one notification that stands for the rest. */
export const MORE_ID = `${INBOX_PLACE}|more`;

/**
 * What makes an item the same item: its key in the inbox. A login has one of its own, as the server lists one at most
 * and its link may be made anew while it still waits (and no link belongs in an id the system keeps).
 */
export function noticeKey(item: InboxItem): string {
  return item.kind === "login" ? "login" : inboxItemKey(item);
}

/** The id of an item's notification: the place a press opens, then the item. */
export function noticeId(item: InboxItem): string {
  const place = item.kind === "login" ? INBOX_PLACE : `${CHAT_PLACE}${encodeURIComponent(itemChat(item))}`;
  return `${place}|${noticeKey(item)}`;
}

/** What a press on the notification `id` opens; the inbox for an id that names no chat. */
export function noticeTarget(id: string): OpenTarget {
  const place = id.split("|")[0] ?? "";
  if (!place.startsWith(CHAT_PLACE)) return { page: "inbox" };
  try {
    const chat = decodeURIComponent(place.slice(CHAT_PLACE.length));
    return chat === "" ? { page: "inbox" } : { page: "chat", chat };
  } catch {
    return { page: "inbox" };
  }
}

/** The first line of `text` that says something. */
function firstLine(text: string | undefined): string | undefined {
  return text
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
}

/**
 * The notification of an item: a task's title and its line in the inbox, a question under the name of its task or else
 * of its bot or project (`nameOf` its chat), or the login under the app's name.
 */
export function noticeOf(item: InboxItem, nameOf: (chat: string) => string | undefined): Notice {
  const id = noticeId(item);
  const line = (text: string | undefined): { readonly body?: string } => {
    const body = firstLine(text);
    return body === undefined ? {} : { body };
  };
  if (item.kind === "login") return { id, title: "operad", ...line(item.prompt) };
  const task = itemTask(item);
  const title = firstLine(task?.title) ?? task?.id ?? firstLine(nameOf(itemChat(item))) ?? WORDS.chat;
  return { id, title, ...line(itemLine(item)) };
}

/** Whether the person is looking at the item: the inbox, or the chat it is asked in or opens. */
export function isInView(item: InboxItem, view: InView | undefined): boolean {
  if (view === undefined) return false;
  if (view.inbox) return true;
  if (item.kind === "login") return false;
  return view.chats.includes(itemChat(item)) || (item.kind === "question" && view.chats.includes(item.chat));
}

/** What is known after one inbox, for the next to be compared with. */
export interface NoticeState {
  /** Every item that waits, told or not. */
  readonly waiting: ReadonlySet<string>;
  /** The items with a notification of their own, and its id. */
  readonly shown: ReadonlyMap<string, string>;
  /** The items the one line for the rest stands for. */
  readonly rest: ReadonlySet<string>;
  /** Whether that line is shown; taken away, it leaves its items in `rest` for the next one to count. */
  readonly restShown: boolean;
}

export interface NoticeChange {
  readonly state: NoticeState;
  /** The ids of the notifications to take away. */
  readonly close: readonly string[];
  readonly show: readonly Notice[];
}

/**
 * What changes from the inbox before (`before`; undefined for the first one, whose items are not told) to `items`. An
 * item is told once while it waits; one that left and is back is new. The notification of an item that left is taken
 * away. So is the line for the rest once any item it counts left: a notification shown with the id of another alerts
 * anew, so its number cannot be corrected quietly. Only new items over the limit show a line again, which counts the
 * earlier ones that still wait too. An item that comes while `quiet` holds for it is not told later either.
 */
export function compareInboxes(
  before: NoticeState | undefined,
  items: readonly InboxItem[],
  quiet: (item: InboxItem) => boolean,
  nameOf: (chat: string) => string | undefined,
): NoticeChange {
  const waiting = new Set(items.map(noticeKey));
  if (before === undefined) return { state: { waiting, shown: new Map(), rest: new Set(), restShown: false }, close: [], show: [] };
  const fresh = items.filter((item) => !before.waiting.has(noticeKey(item)) && !quiet(item));
  const single = fresh.slice(0, NOTICES_AT_ONCE);
  const over = fresh.slice(NOTICES_AT_ONCE);
  const close = [...before.shown].filter(([key]) => !waiting.has(key)).map(([, id]) => id);
  const stayed = [...before.rest].filter((key) => waiting.has(key));
  const rest = new Set([...stayed, ...over.map(noticeKey)]);
  const stale = before.restShown && stayed.length < before.rest.size && over.length === 0;
  if (stale) close.push(MORE_ID);
  const restShown = over.length > 0 || (before.restShown && !stale);
  const shown = new Map([...before.shown].filter(([key]) => waiting.has(key)));
  for (const item of single) shown.set(noticeKey(item), noticeId(item));
  const show = single.map((item) => noticeOf(item, nameOf));
  if (over.length > 0) show.push({ id: MORE_ID, title: WORDS.moreWaiting(rest.size) });
  return { state: { waiting, shown, rest, restShown }, close, show };
}
