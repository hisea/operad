// A bot's topics (boards BotColumnTopic, BotTopicRename, BotTopicsAll; ADR 0002 D13): the chats a bot has beside its
// own. The bot's list (./botpage.ts) shows the open ones; the All topics page groups them into Open and Closed. Plain
// logic; app/topics.tsx draws it.
import type { Topic } from "../api/operad-api";
import { WORDS } from "./words";

/** A topic's name as the app shows it: its title, or "New topic" while it has none. */
export function topicTitle(topic: Pick<Topic, "title">): string {
  const title = topic.title?.trim() ?? "";
  return title.length === 0 ? WORDS.newTopic : title;
}

/** The most recently used first; the server sends them so, and a list put together here keeps to it. */
export function byLastUse(topics: readonly Topic[]): readonly Topic[] {
  return [...topics].sort((left, right) => right.lastAt - left.lastAt || (left.chat < right.chat ? 1 : left.chat > right.chat ? -1 : 0));
}

/** The All topics page's two groups, each the most recently used first. */
export function topicGroups(topics: readonly Topic[]): { readonly open: readonly Topic[]; readonly closed: readonly Topic[] } {
  const ordered = byLastUse(topics);
  return { open: ordered.filter((topic) => !topic.closed), closed: ordered.filter((topic) => topic.closed) };
}

/** A title as it is sent: trimmed; undefined when nothing is left, which Save does not send. */
export function titleToSave(typed: string): string | undefined {
  const title = typed.trim();
  return title.length === 0 ? undefined : title;
}

/** Whether a chat id is one of a bot's topics (a chat beside its own) rather than the bot's own chat. */
export function isTopicChat(chat: string): boolean {
  return chat.startsWith("bot-") && chat.includes(".");
}
