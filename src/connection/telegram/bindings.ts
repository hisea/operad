/**
 * Which bot each allowed Telegram chat is bound to, in
 * `<home>/telegram/bindings.json`: a Telegram chat id mapped to a bot id. The
 * first message binds the chat to the settings' default bot; later messages go
 * to the same bot, and a bot's replies go back to every Telegram chat bound to
 * it.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomicSync } from "../../platform/atomic-write.ts";
import { isRecord } from "../../platform/support.ts";
import { telegramStateDirectory } from "./state.ts";

/** The file the Telegram chat bindings are in. */
export function telegramBindingsPath(home: string): string {
  return join(telegramStateDirectory(home), "bindings.json");
}

/** Every binding: Telegram chat id to bot id. */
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
    if (/^-?\d+$/.test(chat) && typeof bot === "string" && bot.trim().length > 0) {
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

/** Every Telegram chat id bound to one bot's chat. */
export function telegramChatsForBot(home: string, botId: string): readonly number[] {
  return Object.entries(readBindings(home))
    .filter(([, bound]) => bound === botId)
    .map(([chat]) => Number(chat))
    .filter((chat) => Number.isInteger(chat));
}

/** The bot id of a core bot chat id, or undefined for another chat. */
export function botOfChatId(chatId: string): string | undefined {
  return chatId.startsWith("bot-") && chatId.length > "bot-".length
    ? chatId.slice("bot-".length)
    : undefined;
}
