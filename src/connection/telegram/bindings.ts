/**
 * Which bot each allowed Telegram chat is bound to, in
 * `<home>/telegram/bindings.json`: a Telegram chat id mapped to a bot id. The
 * first message binds the chat to the settings' default bot; later messages go
 * to the same bot, and a bot's replies go back to every Telegram chat bound to
 * it.
 *
 * A topic of a chat (Telegram's threaded mode) is bound on its own, under
 * `<chat>:<thread>`, to a chat of its own beside the bot's chat. A file written
 * before topics holds only chat ids and is read as it is.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { botOfChat } from "../../bots/index.ts";
import { writeJsonAtomicSync } from "../../platform/atomic-write.ts";
import { isRecord, messageOf } from "../../platform/support.ts";
import { isThreadGone } from "./api.ts";
import { telegramStateDirectory } from "./state.ts";

/** The file the Telegram chat bindings are in. */
export function telegramBindingsPath(home: string): string {
  return join(telegramStateDirectory(home), "bindings.json");
}

/** Every binding: Telegram chat id (or `<chat>:<thread>` of a topic) to bot id. */
export type TelegramBindings = Readonly<Record<string, string>>;

export function readBindings(home: string): TelegramBindings {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(telegramBindingsPath(home), "utf8"));
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const found: Record<string, string> = {};
  for (const [chat, bot] of Object.entries(parsed)) {
    if (/^-?\d+(?::\d+)?$/.test(chat) && typeof bot === "string" && bot.trim().length > 0) {
      found[chat] = bot;
    }
  }
  return found;
}

export function writeBindings(home: string, bindings: TelegramBindings): void {
  writeJsonAtomicSync(telegramBindingsPath(home), bindings);
}

/** The bot a Telegram chat is bound to, or the fallback when it is new. */
export function botForChat(home: string, chatId: number, fallback: string): string {
  return readBindings(home)[String(chatId)] ?? fallback;
}

/** Records that a Telegram chat is bound to one bot. */
export function bindChat(home: string, chatId: number, botId: string): void {
  const bindings = readBindings(home);
  if (bindings[String(chatId)] === botId) return;
  writeBindings(home, { ...bindings, [String(chatId)]: botId });
}

/** Every Telegram chat id bound to one bot's chat; a topic's binding is not one of them. */
export function telegramChatsForBot(home: string, botId: string): readonly number[] {
  return Object.entries(readBindings(home))
    .filter(([key, bound]) => bound === botId && !key.includes(":"))
    .map(([chat]) => Number(chat))
    .filter((chat) => Number.isInteger(chat));
}

/** One Telegram conversation: a private chat, and the topic thread in it when it has one. */
export interface TelegramTarget {
  readonly chatId: number;
  readonly threadId?: number | undefined;
}

/** The key a topic is bound under; the user's own chat is bound under its bare id. */
export function targetKey(target: TelegramTarget): string {
  return target.threadId === undefined ? String(target.chatId) : `${target.chatId}:${target.threadId}`;
}

/** The id of the chat a topic has on a bot, beside the bot's own chat. */
export function topicChatId(botId: string, chatId: number, threadId: number): string {
  return `bot-${botId}.telegram-${chatId}-${threadId}`;
}

/** The topic a chat id names, or undefined for any other chat id. */
export function topicOfChatId(chatId: string): TelegramTarget | undefined {
  const match = /^bot-[^.]+\.telegram-(-?\d+)-(\d+)$/.exec(chatId);
  if (match === null) return undefined;
  return { chatId: Number(match[1]), threadId: Number(match[2]) };
}

/** The bot a topic is bound to, or the fallback when it has no binding. */
export function botForTopic(home: string, target: TelegramTarget, fallback: string): string {
  return readBindings(home)[targetKey(target)] ?? fallback;
}

/** Records that one topic is bound to a chat of one bot. */
export function bindTopic(home: string, target: TelegramTarget, botId: string): void {
  const bindings = readBindings(home);
  const key = targetKey(target);
  if (bindings[key] === botId) return;
  writeBindings(home, { ...bindings, [key]: botId });
}

/** Drops one topic's binding; false when it had none. */
export function unbindTopic(home: string, target: TelegramTarget): boolean {
  const bindings = readBindings(home);
  const key = targetKey(target);
  if (!(key in bindings)) return false;
  const rest: Record<string, string> = {};
  for (const [name, bot] of Object.entries(bindings)) if (name !== key) rest[name] = bot;
  writeBindings(home, rest);
  return true;
}

/**
 * Where a bot chat's replies go: every Telegram chat bound to a bot's own chat,
 * or the one topic a topic chat is bound to (nothing once that binding is dropped).
 */
export function targetsOfChat(home: string, chatId: string): readonly TelegramTarget[] {
  const bot = botOfChat(chatId);
  if (bot === undefined) return [];
  const topic = topicOfChatId(chatId);
  if (topic !== undefined) return readBindings(home)[targetKey(topic)] === bot ? [topic] : [];
  if (chatId !== `bot-${bot}`) return [];
  return telegramChatsForBot(home, bot).map((chatId) => ({ chatId }));
}

/** A send refused because its topic is gone: logged once, its binding dropped, nothing sent to the main chat instead. */
export async function dropGoneTopic(
  home: string,
  target: TelegramTarget,
  error: unknown,
  log: (line: string) => unknown,
): Promise<boolean> {
  if (target.threadId === undefined || !isThreadGone(error)) return false;
  if (unbindTopic(home, target)) {
    await log(`the topic ${target.threadId} of Telegram chat ${target.chatId} is gone; its binding is dropped: ${messageOf(error)}`);
  }
  return true;
}
