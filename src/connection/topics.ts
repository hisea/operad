/**
 * A bot's topics (ADR 0002 D13): the chats a bot has beside its own, each with
 * a title. A Telegram topic opens one (`bot-<bot>.telegram-<chat>-<thread>`);
 * a person makes one in an app. An app's topic is `bot-<bot>.topic-<n>`, or,
 * when the bot's Telegram chat is bound and the bot has topics turned on there,
 * a topic made in Telegram too, bound to that chat as a Telegram topic is. A
 * closed topic leaves the lists' open group and keeps what was said.
 */

import { botChatInput, botOfChat, syncBotChat, type Bot } from "../bots/index.ts";
import { CHAT_OBJECT_TYPE, type Chat, type ChatHead } from "../chats/index.ts";
import { messageOf } from "../platform/support.ts";
import { HttpRefusal, type ResourcesOptions } from "./resources.ts";
import { topicOfChatId, type TelegramTarget } from "./telegram/bindings.ts";

/** What the server asks of Telegram for a topic made or renamed in an app; absent while Telegram is off. */
export interface TopicSync {
  /** Makes the topic in the bot's bound Telegram chat when topics are on there; undefined for a topic of the app only. */
  create(botId: string, name: string): Promise<TelegramTarget | undefined>;
  /** Gives the Telegram topic a chat is bound to the new name; nothing for a chat bound to none. */
  rename(chatId: string, name: string): Promise<void>;
}

/** The origin of a topic a person made in an app. */
export const APP_ORIGIN = "app";

/** The name a topic made without one is given in Telegram, which needs one: the apps' own word for it. */
export const UNTITLED_TOPIC = "New topic";

/** The longest last line a topic's row is sent, in characters. */
const LAST_LINE_MAX = 200;

/** The prefix of the chats a bot has beside its own. */
function topicPrefix(botId: string): string {
  return `bot-${botId}.`;
}

/** The ids of every chat beside a bot's own, in id order. */
export function topicIds(options: ResourcesOptions, botId: string): string[] {
  const prefix = topicPrefix(botId);
  const ids: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = options.store.list(CHAT_OBJECT_TYPE, { prefix, ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
    for (const stored of page.objects) if (stored.id.startsWith(prefix) && botOfChat(stored.id) === botId) ids.push(stored.id);
    if (page.next === undefined) return ids;
    cursor = page.next;
  }
}

/** Whether a topic came from Telegram: opened by a Telegram topic, not made in an app. */
export function fromTelegram(chat: Pick<Chat, "id" | "origin">): boolean {
  return chat.origin !== APP_ORIGIN && topicOfChatId(chat.id) !== undefined;
}

/** The first line of something said, as a row says it; undefined when it is blank. */
export function lastLineOf(text: string): string | undefined {
  const line = text.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
  return line.length === 0 ? undefined : line.slice(0, LAST_LINE_MAX);
}

/** The last thing said in a topic, person's or bot's, and when; the topic's own time when nothing was. */
function lastOf(chat: Chat): { readonly line?: string; readonly at: number } {
  for (let at = chat.messages.length - 1; at >= 0; at -= 1) {
    const message = chat.messages[at];
    if (message === undefined || message.role === "note") continue;
    const line = lastLineOf(message.text);
    return { ...(line === undefined ? {} : { line }), at: message.time };
  }
  return { at: chat.createdAt };
}

/** One topic as the HTTP interface gives it. */
export function topicJson(chat: Chat, botId: string): Record<string, unknown> {
  const last = lastOf(chat);
  return topicFields(chat, botId, last.line, last.at);
}

/** The same from a chat without its history and its last words. */
export function topicFields(chat: ChatHead, botId: string, lastLine: string | undefined, lastAt: number): Record<string, unknown> {
  return {
    chat: chat.id,
    bot: botId,
    ...(chat.title === undefined ? {} : { title: chat.title }),
    ...(lastLine === undefined ? {} : { lastLine }),
    lastAt,
    fromTelegram: fromTelegram(chat),
    closed: chat.closedAt !== undefined,
  };
}

/** Every topic of a bot, open and closed, the most recently used first. */
export async function listTopics(options: ResourcesOptions, bot: Bot): Promise<Record<string, unknown>> {
  const shown: { readonly at: number; readonly chat: string; readonly json: Record<string, unknown> }[] = [];
  for (const id of topicIds(options, bot.id)) {
    const said = await options.chats.latestMessage(id);
    const head = options.chats.head(id);
    if (head === undefined) continue;
    const at = said?.time ?? head.createdAt;
    shown.push({ at, chat: id, json: topicFields(head, bot.id, said === undefined ? undefined : lastLineOf(said.text), at) });
  }
  shown.sort((left, right) => right.at - left.at || (left.chat < right.chat ? 1 : -1));
  return { topics: shown.map((topic) => topic.json) };
}

/** The next free `bot-<bot>.topic-<n>`. */
function nextAppTopicId(options: ResourcesOptions, botId: string): string {
  const prefix = `${topicPrefix(botId)}topic-`;
  let most = 0;
  for (const id of topicIds(options, botId)) {
    if (!id.startsWith(prefix)) continue;
    const n = Number(id.slice(prefix.length));
    if (Number.isInteger(n) && n > most) most = n;
  }
  return `${prefix}${most + 1}`;
}

/** Makes a topic of a bot, in Telegram too when the bot's Telegram chat has topics on. */
export async function makeTopic(options: ResourcesOptions, bot: Bot, given: unknown): Promise<Record<string, unknown>> {
  const title = typeof given === "string" && given.trim().length > 0 ? given.trim() : undefined;
  const bots = options.bots?.list() ?? [];
  // A bot always has its own chat: anything that falls back to it finds it.
  if ((await options.chats.get(`bot-${bot.id}`)) === undefined) await syncBotChat(options.chats, bot, `bot-${bot.id}`, options.home, bots);
  let target: TelegramTarget | undefined;
  try {
    target = await options.topics?.create(bot.id, title ?? UNTITLED_TOPIC);
  } catch (error) {
    options.log(`the topic of ${bot.id} was made in the app only: Telegram did not make it: ${messageOf(error)}`);
  }
  const id =
    target?.threadId === undefined
      ? nextAppTopicId(options, bot.id)
      : `bot-${bot.id}.telegram-${target.chatId}-${target.threadId}`;
  if ((await options.chats.get(id)) === undefined) {
    options.chats.open({ id, ...botChatInput(bot, options.home, bots), origin: APP_ORIGIN, ...(title === undefined ? {} : { title }) });
  }
  const chat = await options.chats.get(id);
  if (chat === undefined) throw new HttpRefusal(500, "the topic was not made");
  return topicJson(chat, bot.id);
}

/** The topic a chat id names, refused unless it is a topic of a bot the server has. */
async function topicNamed(options: ResourcesOptions, id: string): Promise<{ readonly chat: Chat; readonly bot: string }> {
  const bot = botOfChat(id);
  if (bot === undefined || options.bots?.find(bot) === undefined) throw new HttpRefusal(404, `there is no chat "${id}"`);
  if (id === `bot-${bot}`) throw new HttpRefusal(409, "a bot's own chat is not a topic");
  const chat = await options.chats.get(id);
  if (chat === undefined) throw new HttpRefusal(404, `there is no chat "${id}"`);
  return { chat, bot };
}

/** Gives a topic a new title, in Telegram too when it is bound to a Telegram topic. */
export async function renameTopic(options: ResourcesOptions, id: string, given: unknown): Promise<Record<string, unknown>> {
  const { bot } = await topicNamed(options, id);
  const title = typeof given === "string" ? given.trim() : "";
  if (title.length === 0) throw new HttpRefusal(400, "a topic needs a title", "title");
  options.chats.setTitle(id, title);
  try {
    await options.topics?.rename(id, title);
  } catch (error) {
    options.log(`the topic ${id} was renamed in the app only: ${messageOf(error)}`);
  }
  const chat = await options.chats.get(id);
  if (chat === undefined) throw new HttpRefusal(404, `there is no chat "${id}"`);
  return topicJson(chat, bot);
}

/** Closes a topic or opens it again, in the app only: Telegram has no closing of a private chat's topic. */
export async function closeTopic(options: ResourcesOptions, id: string, closed: boolean): Promise<Record<string, unknown>> {
  const { bot } = await topicNamed(options, id);
  options.chats.setClosed(id, closed);
  const chat = await options.chats.get(id);
  if (chat === undefined) throw new HttpRefusal(404, `there is no chat "${id}"`);
  return topicJson(chat, bot);
}
