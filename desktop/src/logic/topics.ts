// A bot's topics (boards BotTopic, BotTopicsMain, BotTopicNew, BotTopicMenu, BotTopicRename, BotTopicsAll; ADR 0002
// D13): the chats a bot has beside its own. The sidebar shows, under the bot whose page is open, its three most
// recently used open topics (and the topic on the page when it is open and not one of them), then "All topics"; the All topics page
// groups them into Open and Closed. Plain logic; app/topics.tsx and app/App.tsx draw it.
import type { Topic } from "../api/operad-api";
import { WORDS } from "./words";

/** How many topics the sidebar shows under the open bot. */
export const SIDEBAR_TOPICS = 3;

/** A topic's name as the app shows it: its title, or "New topic" while it has none. */
export function topicTitle(topic: Pick<Topic, "title">): string {
  const title = topic.title?.trim() ?? "";
  return title.length === 0 ? WORDS.newTopic : title;
}

/** The most recently used first; the server sends them so, and a list put together here keeps to it. */
export function byLastUse(topics: readonly Topic[]): readonly Topic[] {
  return [...topics].sort((left, right) => right.lastAt - left.lastAt || (left.chat < right.chat ? 1 : left.chat > right.chat ? -1 : 0));
}

/**
 * The topics under the open bot in the sidebar: the three most recently used open ones, in that order, and the topic
 * whose page is open, at its own place, when it is not one of them. A closed topic is never there, the one whose
 * page is open included.
 */
export function sidebarTopics(topics: readonly Topic[], openChat?: string): readonly Topic[] {
  const ordered = byLastUse(topics);
  const shown = ordered.filter((topic) => !topic.closed).slice(0, SIDEBAR_TOPICS);
  const opened = ordered.find((topic) => topic.chat === openChat);
  if (opened === undefined || opened.closed || shown.includes(opened)) return shown;
  return ordered.filter((topic) => topic === opened || shown.includes(topic));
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
