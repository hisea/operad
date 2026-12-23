/**
 * The source side of Telegram: long-polls `getUpdates` and turns a private
 * message from an allowed Telegram chat into a message to the bot that chat is
 * bound to. A message from another chat is ignored. Files are fetched into the
 * bot chat's attachment folder and an album becomes one message.
 */

import { findBot, listBots, syncBotChat } from "../../bots/index.ts";
import { MissingAgentError, type AttachmentInput, type ChatMessageSender, type Chats, type SendMessageInput } from "../../chats/index.ts";
import { messageOf } from "../../platform/support.ts";
import type { Store } from "../../store/index.ts";
import { type BotApi, type TelegramMessage, type TelegramUpdate } from "./api.ts";
import {
  bindChat,
  bindTopic,
  botForChat,
  botForTopic,
  topicChatId,
  dropGoneTopic,
  type TelegramTarget,
} from "./bindings.ts";
import { messagesOf, telegramCommandOf, type TelegramCommand } from "./commands.ts";
import { downloadMedia, failedLine, mediaOf, tooLargeLine } from "./files.ts";
import { TELEGRAM_MAX_CHARS } from "./format.ts";
import type { PendingResponder } from "./pending.ts";
import type { TypingSender } from "./typing.ts";
import {
  readAlbums,
  readOffset,
  readTopicName,
  writeTopicName,
  wasHandled,
  markHandled,
  writeAlbum,
  writeLastError,
  writeOffset,
} from "./state.ts";
import { delay } from "./wait.ts";

/** The reaction that says a message was received. */
export const RECEIVED_REACTION = "👀";

/** How long an album waits for the next item before it becomes one message. */
export const ALBUM_QUIET_MS = 300;

/** How one failing update is retried before it is skipped. */
export interface UpdateRetryPolicy {
  readonly attempts: number;
  readonly baseMs: number;
  readonly maxMs: number;
}

export const DEFAULT_UPDATE_RETRY: UpdateRetryPolicy = { attempts: 3, baseMs: 1_000, maxMs: 30_000 };

export interface TelegramSourceOptions {
  readonly api: BotApi;
  readonly store: Store;
  readonly chats: Chats;
  readonly home: string;
  /** The Telegram chat ids allowed to write to a bot. */
  readonly allowed: readonly number[];
  /** The bot a new Telegram chat binds to. */
  readonly defaultBot: string;
  /** The id of the token's bot, which the offset and handled ids count for. */
  readonly botId?: string | undefined;
  readonly clock?: (() => number) | undefined;
  readonly longPollSecs?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  /** Retries for one failing update before its offset is advanced past it. */
  readonly updateRetry?: UpdateRetryPolicy | undefined;
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  readonly pending?: PendingResponder | undefined;
  /** Answers /queues, /today, /doctor and /usage (`commands.ts`); without it they are messages to the bot like any other. */
  readonly answerCommand?: ((command: TelegramCommand) => Promise<string>) | undefined;
  /** Shows the bot as typing in the chat an accepted message went to. */
  readonly typing?: TypingSender | undefined;
  /** Called after files are downloaded and before their message is stored; a test stops here. */
  readonly afterDownload?: ((messageId: number) => void | Promise<void>) | undefined;
  readonly log?: ((line: string) => void) | undefined;
  /** Removes any secret from a line before it is logged or stored. */
  readonly redact?: ((line: string) => string) | undefined;
}

/** The message text the source reads: text, else a caption. */
function messageText(message: TelegramMessage): string | undefined {
  const text = (message.text ?? message.caption ?? "").trim();
  return text.length === 0 ? undefined : text;
}

/** The target one message belongs to: its private chat and, in a topic, its thread. */
function targetOfMessage(message: TelegramMessage): TelegramTarget {
  return {
    chatId: message.chat.id,
    ...(message.message_thread_id === undefined ? {} : { threadId: message.message_thread_id }),
  };
}

/** What a topic's service message (created, edited, closed, reopened) says; it starts no reply. */
function topicServiceOf(message: TelegramMessage): { readonly name?: string | undefined } | undefined {
  if (message.forum_topic_created !== undefined) return { name: message.forum_topic_created.name };
  if (message.forum_topic_edited !== undefined) return { name: message.forum_topic_edited.name };
  if (message.forum_topic_closed !== undefined || message.forum_topic_reopened !== undefined) return {};
  return undefined;
}

/** The person who wrote a Telegram message, as its chat message records them: the private chat and who wrote in it. */
function personSender(message: TelegramMessage): ChatMessageSender {
  const from = message.from?.id;
  return { type: "person", telegram: from === undefined ? { chat: message.chat.id } : { chat: message.chat.id, from } };
}

/** The thread a send goes into; nothing for the user's own chat. */
function threadOf(target: TelegramTarget): { readonly messageThreadId?: number } {
  return target.threadId === undefined ? {} : { messageThreadId: target.threadId };
}

export class TelegramSource {
  private readonly api: BotApi;
  private readonly store: Store;
  private readonly chats: Chats;
  private readonly home: string;
  private readonly allowedIds: readonly number[];
  private readonly defaultBot: string;
  private readonly botId: string | undefined;
  private readonly clock: () => number;
  private readonly longPollSecs: number;
  private readonly pollIntervalMs: number;
  private readonly updateRetry: UpdateRetryPolicy;
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly pending: PendingResponder | undefined;
  private readonly answerCommand: ((command: TelegramCommand) => Promise<string>) | undefined;
  private readonly typing: TypingSender | undefined;
  private readonly afterDownload: ((messageId: number) => void | Promise<void>) | undefined;
  private readonly logLine: (line: string) => void;
  private readonly redact: (line: string) => string;
  private readonly controller = new AbortController();

  constructor(options: TelegramSourceOptions) {
    this.api = options.api;
    this.store = options.store;
    this.chats = options.chats;
    this.home = options.home;
    this.allowedIds = [...new Set(options.allowed)];
    this.defaultBot = options.defaultBot;
    this.botId = options.botId;
    this.clock = options.clock ?? Date.now;
    this.longPollSecs = options.longPollSecs ?? 30;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    const retry = options.updateRetry ?? DEFAULT_UPDATE_RETRY;
    this.updateRetry = {
      attempts: Math.max(1, Math.floor(retry.attempts)),
      baseMs: Math.max(0, retry.baseMs),
      maxMs: Math.max(0, retry.maxMs),
    };
    this.wait = options.wait ?? delay;
    this.pending = options.pending;
    this.answerCommand = options.answerCommand;
    this.typing = options.typing;
    this.afterDownload = options.afterDownload;
    this.logLine = options.log ?? (() => undefined);
    this.redact = options.redact ?? ((line) => line);
  }

  /** Reads every update after the recorded offset once and handles it. */
  async poll(): Promise<readonly TelegramUpdate[]> {
    const offset = readOffset(this.home, this.botId);
    const updates = [
      ...(await this.api.getUpdates({
        offset,
        timeoutSecs: this.longPollSecs,
        signal: this.controller.signal,
      })),
    ];
    const albums = new Map<string, TelegramUpdate[]>();
    const addAlbum = (update: TelegramUpdate): string | undefined => {
      const key = this.albumKeyOf(update);
      if (key === undefined) return undefined;
      const group = albums.get(key) ?? [];
      group.push(update);
      albums.set(key, group);
      return key;
    };
    for (const update of updates) addAlbum(update);
    if (albums.size > 0) {
      const seen = new Set(updates.map((update) => update.update_id));
      while (!this.controller.signal.aborted) {
        await this.wait(ALBUM_QUIET_MS, this.controller.signal);
        if (this.controller.signal.aborted) break;
        const more = await this.api.getUpdates({
          offset,
          timeoutSecs: 0,
          signal: this.controller.signal,
        });
        const fresh = more.filter((update) => !seen.has(update.update_id));
        if (fresh.length === 0) break;
        for (const update of fresh) {
          seen.add(update.update_id);
          updates.push(update);
          addAlbum(update);
        }
      }
    }
    const handled = new Set<number>();
    const seenAlbums = new Set<string>();
    for (const update of updates) {
      if (this.controller.signal.aborted) break;
      const key = this.albumKeyOf(update);
      if (key === undefined) {
        const done = await this.handleUpdate([update.update_id], () => this.handle(update));
        if (!done) break;
        handled.add(update.update_id);
      } else if (!seenAlbums.has(key)) {
        seenAlbums.add(key);
        const group = albums.get(key) ?? [update];
        const done = await this.handleUpdate(
          group.map((item) => item.update_id),
          () => this.handleMedia(group),
        );
        if (!done) break;
        for (const item of group) handled.add(item.update_id);
      }
    }
    let confirmed = offset;
    for (const update of [...updates].sort((left, right) => left.update_id - right.update_id)) {
      if (!handled.has(update.update_id)) break;
      confirmed = Math.max(confirmed, update.update_id + 1);
    }
    if (confirmed > offset) writeOffset(this.home, confirmed, this.clock(), this.botId);
    writeLastError(this.home, undefined);
    return updates;
  }

  /** Retries one update with growing waits; after the last try, skips it with one line. */
  private async handleUpdate(updateIds: readonly number[], work: () => Promise<void>): Promise<boolean> {
    const { attempts, baseMs, maxMs } = this.updateRetry;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (this.controller.signal.aborted) return false;
      try {
        await work();
        return true;
      } catch (error) {
        if (this.controller.signal.aborted) return false;
        lastError = error;
        if (attempt < attempts) {
          const waitMs = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
          await this.wait(waitMs, this.controller.signal);
          if (this.controller.signal.aborted) return false;
        }
      }
    }
    await this.log(
      `update ${updateIds.join(",")} was skipped after ${attempts} failed tries: ${messageOf(lastError)}`,
    );
    for (const id of updateIds) markHandled(this.home, String(id), this.clock(), this.botId);
    return true;
  }

  /** The long-poll loop; `stop` ends it and aborts a request in flight. */
  start(): { stop(): Promise<void> } {
    let stopped = false;
    const loop = async (): Promise<void> => {
      await this.answerLeft().catch((error: unknown) =>
        this.log(`could not answer the messages left unanswered: ${messageOf(error)}`),
      );
      while (!stopped && !this.controller.signal.aborted) {
        let failed = false;
        try {
          await this.poll();
        } catch (error) {
          if (stopped || this.controller.signal.aborted) return;
          failed = true;
          const line = this.redact(messageOf(error));
          writeLastError(this.home, line);
          await this.log(`could not read updates: ${line}`);
        }
        if (stopped || this.controller.signal.aborted) return;
        if (failed) await this.wait(this.pollIntervalMs, this.controller.signal);
      }
    };
    const running = loop();
    return {
      stop: async () => {
        stopped = true;
        this.controller.abort();
        await running;
      },
    };
  }

  private async log(message: string): Promise<void> {
    this.logLine(this.redact(message));
  }

  private isAllowed(message: TelegramMessage): boolean {
    if (message.chat.type !== "private") return false;
    const from = message.from?.id;
    return (
      (from !== undefined && this.allowedIds.includes(from)) ||
      this.allowedIds.includes(message.chat.id)
    );
  }

  private isForwarded(message: TelegramMessage): boolean {
    return message.forward_origin !== undefined || message.forward_date !== undefined;
  }

  private async handle(update: TelegramUpdate): Promise<void> {
    const key = String(update.update_id);
    if (wasHandled(this.home, key, this.botId)) return;
    if (update.callback_query !== undefined) {
      await this.pending?.handleCallback(update.callback_query);
      markHandled(this.home, key, this.clock(), this.botId);
      return;
    }
    const message = update.message;
    if (message === undefined) {
      markHandled(this.home, key, this.clock(), this.botId);
      return;
    }
    const service = topicServiceOf(message);
    if (service !== undefined) {
      const target = targetOfMessage(message);
      const from = message.from?.id;
      // Only a listed user's topic names anything; the message is recorded and starts no reply.
      if (
        message.chat.type === "private" &&
        target.threadId !== undefined &&
        service.name !== undefined &&
        from !== undefined &&
        this.allowedIds.includes(from)
      ) {
        writeTopicName(this.home, target.chatId, target.threadId, service.name, this.clock());
        // A chat the topic already has takes the new name as its title.
        const bound = botForTopic(this.home, target, "");
        const chatId = bound === "" ? undefined : topicChatId(bound, target.chatId, target.threadId);
        if (chatId !== undefined && (await this.chats.get(chatId)) !== undefined) {
          this.chats.setTitle(chatId, service.name);
        }
      }
      markHandled(this.home, key, this.clock(), this.botId);
      return;
    }
    if (this.isForwarded(message)) {
      markHandled(this.home, key, this.clock(), this.botId);
      return;
    }
    const raw = messageText(message);
    const media = mediaOf(message);
    if (!this.isAllowed(message) || (raw === undefined && media.length === 0)) {
      markHandled(this.home, key, this.clock(), this.botId);
      return;
    }
    // A command of the server's own: answered here, to this private chat, and stored in no chat.
    const command = raw === undefined || media.length > 0 ? undefined : telegramCommandOf(raw);
    if (command !== undefined && this.answerCommand !== undefined) {
      await this.sendAnswer(message, command, this.answerCommand);
      markHandled(this.home, key, this.clock(), this.botId);
      return;
    }
    if (this.pending !== undefined && message.reply_to_message !== undefined) {
      const handled = await this.pending.handleReply(message);
      if (handled !== false) {
        markHandled(this.home, key, this.clock(), this.botId);
        return;
      }
    }
    if (media.length > 0) {
      await this.handleMedia([update]);
      return;
    }
    if (raw === undefined) {
      markHandled(this.home, key, this.clock(), this.botId);
      return;
    }
    if (await this.sendText(message, raw, key)) await this.react(message);
  }

  private async sendAnswer(message: TelegramMessage, command: TelegramCommand, answer: (command: TelegramCommand) => Promise<string>): Promise<void> {
    const target = targetOfMessage(message);
    // A read that fails says so where the answer would stand.
    const text = await answer(command).catch((error: unknown) => `/${command}\n\n${this.redact(messageOf(error))}`);
    for (const part of messagesOf(text, TELEGRAM_MAX_CHARS)) await this.api.sendMessage({ chatId: target.chatId, text: part, ...threadOf(target) });
  }

  /** The chat a target writes into: the bot's own chat, or for a topic a chat of its own on the bound bot. */
  private async openBotChat(target: TelegramTarget): Promise<string> {
    const mainBot = botForChat(this.home, target.chatId, this.defaultBot);
    const botId =
      target.threadId === undefined ? mainBot : botForTopic(this.home, target, mainBot);
    const bot = findBot(this.store, botId);
    if (bot === undefined) throw new Error(`there is no bot "${botId}"`);
    if (target.threadId === undefined) {
      const chatId = `bot-${bot.id}`;
      await syncBotChat(this.chats, bot, chatId, this.home, listBots(this.store));
      bindChat(this.home, target.chatId, bot.id);
      return chatId;
    }
    const chatId = topicChatId(bot.id, target.chatId, target.threadId);
    // A bot always has its own chat: anything that falls back to it finds it.
    if ((await this.chats.get(`bot-${bot.id}`)) === undefined) await syncBotChat(this.chats, bot, `bot-${bot.id}`, this.home, listBots(this.store));
    await syncBotChat(this.chats, bot, chatId, this.home, listBots(this.store));
    bindTopic(this.home, target, bot.id);
    const name = readTopicName(this.home, target.chatId, target.threadId);
    if (name !== undefined) this.chats.setTitle(chatId, name);
    // Telegram cannot close a private chat's topic: a message in one closed in an app opens it again.
    if ((await this.chats.get(chatId))?.closedAt !== undefined) this.chats.setClosed(chatId, false);
    return chatId;
  }

  private async sendText(message: TelegramMessage, text: string, key: string): Promise<boolean> {
    const target = targetOfMessage(message);
    const chatId = await this.openBotChat(target);
    return await this.take(chatId, target, { text }, personSender(message), () =>
      markHandled(this.home, key, this.clock(), this.botId),
    );
  }

  /**
   * The one order for a message from Telegram: it is stored, its updates are
   * marked handled, and only then an agent is given it, into the running reply or
   * by a new round. The loop does not wait for the agent: the answer to an
   * agent's question comes through it. A crash between the two writes, the
   * message and the mark, stores it again when Telegram resends the update:
   * accepted, since twice is better than lost.
   */
  private async take(
    chatId: string,
    target: TelegramTarget,
    input: SendMessageInput,
    sender: ChatMessageSender,
    mark: () => void,
  ): Promise<boolean> {
    try {
      await this.chats.post(chatId, input, { sender, toRunning: true, stored: mark });
    } catch (error) {
      if (!(error instanceof MissingAgentError)) throw error;
      // Handled, so Telegram does not send it again: the person is told why nothing answers.
      mark();
      await this.sendLine(target, `${error.agent} is not installed on this computer.`);
      return false;
    }
    this.typing?.received(chatId, target);
    this.answer(chatId);
    return true;
  }

  /** Answers what the chat has unanswered, after any reply that runs. */
  private answer(chatId: string): void {
    void this.chats.run(chatId).catch((error: unknown) => {
      void this.log(`the reply in chat ${chatId} failed: ${messageOf(error)}`);
    });
  }

  /**
   * A message from Telegram that a server ended without answering is not sent
   * again by Telegram, and its writer waits for the reply: it is answered now.
   */
  private async answerLeft(): Promise<void> {
    for (const id of this.chats.ids()) {
      const left = (await this.chats.unanswered(id)).some(
        (message) => message.sender?.type === "person" && message.sender.telegram !== undefined,
      );
      if (left) this.answer(id);
    }
  }

  private albumKeyOf(update: TelegramUpdate): string | undefined {
    const message = update.message;
    if (message === undefined || message.media_group_id === undefined) return undefined;
    if (!this.isAllowed(message)) return undefined;
    if (mediaOf(message).length === 0) return undefined;
    const from = message.from?.id ?? message.chat.id;
    const thread = message.message_thread_id === undefined ? "" : `${message.message_thread_id}:`;
    return `${message.chat.id}:${thread}${from}:${message.media_group_id}`;
  }

  private async handleMedia(updates: readonly TelegramUpdate[]): Promise<void> {
    const items: { readonly update: TelegramUpdate; readonly message: TelegramMessage }[] = [];
    for (const update of updates) {
      if (update.message !== undefined) items.push({ update, message: update.message });
    }
    items.sort((left, right) => left.message.message_id - right.message.message_id);
    const first = items[0];
    if (first === undefined) return;
    if (!this.isAllowed(first.message) || items.some((item) => this.isForwarded(item.message))) {
      for (const item of items) markHandled(this.home, String(item.update.update_id), this.clock(), this.botId);
      return;
    }
    const keys = items.map((item) => String(item.update.update_id));
    if (keys.every((key) => wasHandled(this.home, key, this.botId))) return;
    const albumKey = this.albumKeyOf(first.update);
    const highest = Math.max(...items.map((item) => item.update.update_id));
    if (albumKey !== undefined) {
      const handled = readAlbums(this.home, this.botId)[albumKey];
      if (handled !== undefined && highest <= handled.max) {
        for (const item of items) markHandled(this.home, String(item.update.update_id), this.clock(), this.botId);
        return;
      }
    }
    const target = targetOfMessage(first.message);
    const said = items.find((item) => messageText(item.message) !== undefined);
    const caption = said === undefined ? undefined : messageText(said.message);
    const replied = items.find((item) => item.message.reply_to_message !== undefined);
    const replyTo = said?.message.reply_to_message ?? replied?.message.reply_to_message;
    if (this.pending !== undefined && replyTo !== undefined && replied !== undefined) {
      const handled = await this.pending.handleReply({
        ...(said?.message ?? replied.message),
        ...(caption === undefined ? {} : { caption }),
        reply_to_message: replyTo,
      });
      if (handled !== false) {
        if (handled === "answered") {
          await this.sendLine(target, "The caption was taken as your answer; the file was not passed on.");
        }
        for (const item of items) markHandled(this.home, String(item.update.update_id), this.clock(), this.botId);
        this.rememberAlbum(albumKey, highest);
        return;
      }
    }
    const attachments: AttachmentInput[] = [];
    const lines: string[] = [];
    for (const item of items) {
      for (const media of mediaOf(item.message)) {
        const outcome = await downloadMedia({
          api: this.api,
          media,
          messageId: item.message.message_id,
          signal: this.controller.signal,
          log: async (line) => {
            await this.log(line);
          },
        });
        if (outcome.ok) {
          attachments.push({ bytes: outcome.bytes, name: outcome.name, type: outcome.type });
        } else {
          lines.push(outcome.reason === "too-large" ? tooLargeLine(outcome.name) : failedLine(outcome.name));
        }
      }
    }
    if (attachments.length > 0) await this.afterDownload?.(first.message.message_id);
    if (this.controller.signal.aborted) throw new Error("the Telegram source stopped");
    if (caption === undefined && attachments.length === 0) {
      for (const item of items) markHandled(this.home, String(item.update.update_id), this.clock(), this.botId);
      this.rememberAlbum(albumKey, highest);
      await this.sendLines(target, lines);
      return;
    }
    const chatId = await this.openBotChat(target);
    const taken = await this.take(chatId, target, { text: caption ?? "", attachments }, personSender(said?.message ?? first.message), () => {
      for (const item of items) markHandled(this.home, String(item.update.update_id), this.clock(), this.botId);
      this.rememberAlbum(albumKey, highest);
    });
    for (const item of taken ? items : []) {
      await this.react(item.message);
    }
    await this.sendLines(target, lines);
  }

  private rememberAlbum(key: string | undefined, highest: number): void {
    if (key === undefined) return;
    writeAlbum(this.home, key, highest, this.clock(), this.botId);
  }

  private async sendLine(target: TelegramTarget, text: string): Promise<boolean> {
    try {
      await this.api.sendMessage({
        chatId: target.chatId,
        ...threadOf(target),
        text,
        signal: this.controller.signal,
      });
      return true;
    } catch (error) {
      if (this.controller.signal.aborted) return false;
      if (await dropGoneTopic(this.home, target, error, (line) => this.log(line))) return false;
      await this.log(`could not tell chat ${target.chatId} about a file: ${messageOf(error)}`);
      return true;
    }
  }

  private async sendLines(target: TelegramTarget, lines: readonly string[]): Promise<void> {
    for (const line of lines) {
      if (this.controller.signal.aborted) return;
      if (!(await this.sendLine(target, line))) return;
    }
  }

  private async react(message: TelegramMessage): Promise<void> {
    try {
      await this.api.setMessageReaction({
        chatId: message.chat.id,
        messageId: message.message_id,
        reaction: RECEIVED_REACTION,
        signal: this.controller.signal,
      });
    } catch (error) {
      if (this.controller.signal.aborted) return;
      if (await dropGoneTopic(this.home, targetOfMessage(message), error, (line) => this.log(line))) return;
      await this.log(`could not react to message ${message.message_id}: ${messageOf(error)}`);
    }
  }
}
