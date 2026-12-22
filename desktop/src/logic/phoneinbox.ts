/**
 * What the phone's Inbox draws from the inbox the server gives: the groups
 * (one for each project or bot, in the order each first appears), and for each
 * row its title, its two lines of text and its time. Pure; the views draw it.
 * The desktop's own list keeps its own copy of these rules in its page.
 */
import type { Inbox, InboxItem, Owner, TaskSummary } from "../api/operad-api";
import { modelTextFrom } from "./modelnames";
import { ago } from "./steps";
import { questionHeading } from "./serverquestion";
import { taskNote } from "./tasks";
import { WORDS } from "./words";

/** An item's task: the task itself, or the task a question belongs to. */
export function itemTask(item: InboxItem): TaskSummary | undefined {
  if (item.kind === "task") return item.task;
  if (item.kind === "question") return item.task;
  return undefined;
}

/** An item's title: the task's title (its id when it has none), a login's prompt, or `Chat` for a question of no task. */
export function itemTitle(item: InboxItem): string {
  if (item.kind === "login") return item.prompt;
  const task = itemTask(item);
  if (task !== undefined) return task.title ?? task.id;
  return WORDS.chat;
}

/** The text under the title: the question, or a task's note (what a queued task waits for is its reason). */
export function itemLine(item: InboxItem, now: number = Date.now()): string | undefined {
  if (item.kind === "login") return undefined;
  if (item.kind === "question") return questionHeading(item.question);
  const line = taskNote(item.task, now);
  return line === undefined || line === "" ? undefined : line;
}

/** When the item last changed: a question's own `askedAt`, else its task's `updatedAt`; a login has none. */
export function itemTime(item: InboxItem): number | undefined {
  if (item.kind === "login") return undefined;
  if (item.kind === "question") return item.question.askedAt;
  return item.task.updatedAt;
}

/** The short time since `itemTime`, or undefined when the item has none. */
export function itemAgo(item: InboxItem, now: number): string | undefined {
  const time = itemTime(item);
  return time === undefined ? undefined : ago(now, time);
}

/** A group of the list: its heading (the owner's name; none for what has no owner) and its items in order. */
export interface InboxGroup {
  readonly heading?: string;
  readonly items: readonly InboxItem[];
}

/** The items in groups by owner name, in the order each name first appears; an item with no owner stands alone. */
export function inboxGroups(items: readonly InboxItem[], nameOf: (owner: Owner) => string): readonly InboxGroup[] {
  const groups: { heading?: string; items: InboxItem[] }[] = [];
  const byHeading = new Map<string, InboxItem[]>();
  for (const item of items) {
    const owner = itemTask(item)?.owner;
    if (owner === undefined) {
      groups.push({ items: [item] });
      continue;
    }
    const heading = nameOf(owner);
    let bucket = byHeading.get(heading);
    if (bucket === undefined) {
      bucket = [];
      byHeading.set(heading, bucket);
      groups.push({ heading, items: bucket });
    }
    bucket.push(item);
  }
  return groups;
}

/** The inbox's items, or none while nothing is known. */
export function inboxItems(inbox: Inbox | undefined): readonly InboxItem[] {
  return inbox?.items ?? [];
}

/**
 * The second line of a working task's row in the empty Inbox: the model's
 * short name, then the step's word (or the reason), joined as the words join.
 */
export function workingLine(task: TaskSummary, now: number = Date.now()): string {
  const parts = [modelTextFrom(task), taskNote(task, now) ?? ""].filter((part) => part !== "");
  return WORDS.joined(parts);
}
