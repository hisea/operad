/**
 * The Telegram connection of a home: off when no bot token is set; otherwise it
 * long-polls the Bot API, sends allowed chats to their bound bot, sends those
 * bots' replies back, and carries inbox items to the owner's Telegram chat and
 * the owner's answers back to the waiting session.
 */

import type { Chats } from "../../chats/index.ts";
import { messageOf } from "../../platform/support.ts";
import type { Store } from "../../store/index.ts";
import type { Tasks } from "../../tasks/types.ts";
import { createBotApi, redactToken, type BotApi } from "./api.ts";
import type { TelegramCommand } from "./commands.ts";
import { TypingSender } from "./typing.ts";
import { InboxSender } from "./pending.ts";
import { ReplySender, type RetryPolicy } from "./replies.ts";
import { readTelegramSettings, readTelegramToken } from "./settings.ts";
import { TelegramSource } from "./source.ts";
import { writeBotName, writeLastError } from "./state.ts";
import { telegramTopics, type TelegramTopics } from "./topics.ts";

/** The prefix of a bot token that names the bot; nothing else of the token is kept. */
export function botIdOfToken(token: string): string | undefined {
  return /^(\d+):/.exec(token)?.[1];
}

export interface TelegramStartOptions {
  readonly home: string;
  readonly store: Store;
  readonly chats: Chats;
  readonly tasks?: Tasks | undefined;
  readonly log?: ((line: string) => void) | undefined;
  /** A fake Bot API for a test; otherwise built from the home's token. */
  readonly api?: BotApi | undefined;
  readonly clock?: (() => number) | undefined;
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  readonly retry?: RetryPolicy | undefined;
  /** Answers /queues, /today, /doctor and /usage (`commands.ts`). */
  readonly answerCommand?: ((command: TelegramCommand) => Promise<string>) | undefined;
}

export interface RunningTelegram {
  /** Whether a token was set and the connection is running. */
  readonly on: boolean;
  /** Makes and renames a topic in Telegram for one made or renamed in an app; absent while Telegram is off. */
  readonly topics?: TelegramTopics | undefined;
  stop(): Promise<void>;
}

const OFF: RunningTelegram = {
  on: false,
  async stop() {
    // Nothing was started: no token is set.
  },
};

/** Starts the home's Telegram connection; does nothing when no token is set. */
export async function startTelegram(options: TelegramStartOptions): Promise<RunningTelegram> {
  const settingsRead = await readTelegramSettings(options.home);
  if (!settingsRead.ok) throw new Error(settingsRead.message);
  const log = options.log ?? (() => undefined);
  let token;
  try {
    token = await readTelegramToken(options.home);
  } catch (error) {
    const line = messageOf(error).split(/\r?\n/, 1)[0] ?? "";
    log(`Telegram is off: ${line}`);
    return OFF;
  }
  if (token === undefined) return OFF;
  const settings = settingsRead.settings;
  const tokenValue = token.reveal();
  const redact = (line: string): string => redactToken(line, tokenValue);
  const safeLog = (line: string): void => log(redact(line));
  const api = options.api ?? createBotApi({ token });
  const clock = options.clock ?? Date.now;
  const botId = botIdOfToken(tokenValue);
  try {
    const me = await api.getMe();
    writeBotName(options.home, me.username);
    writeLastError(options.home, undefined);
  } catch (error) {
    const line = redact(error instanceof Error ? error.message : String(error));
    writeLastError(options.home, line);
    safeLog(`could not connect to Telegram: ${line}`);
  }
  const inbox = new InboxSender({
    api,
    store: options.store,
    chats: options.chats,
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    home: options.home,
    targets: settings.users,
    clock,
    log: safeLog,
  });
  const replies = new ReplySender({
    api,
    store: options.store,
    chats: options.chats,
    home: options.home,
    clock,
    ...(options.wait === undefined ? {} : { wait: options.wait }),
    ...(options.retry === undefined ? {} : { retry: options.retry }),
    log: safeLog,
  });
  const typing = new TypingSender({
    api,
    store: options.store,
    chats: options.chats,
    home: options.home,
    ...(options.wait === undefined ? {} : { wait: options.wait }),
    log: safeLog,
  });
  const source = new TelegramSource({
    api,
    store: options.store,
    chats: options.chats,
    home: options.home,
    allowed: settings.users,
    defaultBot: settings.bot,
    ...(botId === undefined ? {} : { botId }),
    clock,
    ...(options.wait === undefined ? {} : { wait: options.wait }),
    pending: inbox,
    ...(options.answerCommand === undefined ? {} : { answerCommand: options.answerCommand }),
    typing,
    log: safeLog,
    redact,
  });
  const inboxHandle = inbox.start();
  const replyHandle = replies.start();
  const typingHandle = typing.start();
  const sourceHandle = source.start();
  let stopping: Promise<void> | undefined;
  return {
    on: true,
    topics: telegramTopics({ api, home: options.home, clock, log: safeLog }),
    stop: () =>
      (stopping ??= (async () => {
        await sourceHandle.stop();
        await typingHandle.stop();
        await replyHandle.stop();
        await inboxHandle.stop();
      })()),
  };
}
