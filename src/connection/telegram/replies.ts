/**
 * The reply side of the Telegram connection: every new agent message of a bot's
 * chat bound to Telegram is sent to the bound Telegram chat once. What was sent
 * is recorded per message and per piece, so a restart neither resends a reply
 * nor skips one written while the process was down.
 */

import { readFile } from "node:fs/promises";
import type { Chats, ChatMessage } from "../../chats/index.ts";
import { CHAT_OBJECT_TYPE, MESSAGE_FACT } from "../../chats/index.ts";
import { messageOf } from "../../platform/support.ts";
import type { Store } from "../../store/index.ts";
import { BotApiError, isThreadGone, type BotApi, type SendFileRequest } from "./api.ts";
import { fileBaseName, goneLine, isPhoto, refusedLine, telegramCaption } from "./attachments.ts";
import { targetsOfChat, unbindTopic, type TelegramTarget } from "./bindings.ts";
import { telegramChunks, type TelegramChunk } from "./format.ts";
import {
  pruneSent,
  readSent,
  SENT_STATE_MARGIN_MS,
  writeSent,
  type SentRecord,
  type SentState,
} from "./state.ts";
import { delay } from "./wait.ts";

/** How a failed send is tried again. */
export interface RetryPolicy {
  /** How many sends of one chunk before giving up. */
  readonly attempts: number;
  /** The wait before the second send; each next wait doubles. */
  readonly baseMs: number;
  /** The longest wait. */
  readonly maxMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { attempts: 5, baseMs: 1_000, maxMs: 60_000 };

export interface ReplySenderOptions {
  readonly api: BotApi;
  readonly store: Store;
  readonly chats: Chats;
  readonly home: string;
  readonly clock?: (() => number) | undefined;
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  readonly retry?: RetryPolicy | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

interface Outgoing {
  readonly id: string;
  readonly at: number;
  readonly sequence: number;
  readonly text: string;
  readonly attachments: ChatMessage["attachments"];
}

/** The thread a send goes into; nothing for the user's own chat. */
function threadOf(target: TelegramTarget): { readonly messageThreadId?: number } {
  return target.threadId === undefined ? {} : { messageThreadId: target.threadId };
}

class SendGaveUp extends Error {
  constructor(
    readonly tries: number,
    readonly last: unknown,
  ) {
    super(messageOf(last));
    this.name = "SendGaveUp";
  }
}

export class ReplySender {
  private readonly api: BotApi;
  private readonly store: Store;
  private readonly chats: Chats;
  private readonly home: string;
  private readonly clock: () => number;
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly retry: RetryPolicy;
  private readonly logLine: (line: string) => void;
  private readonly controller = new AbortController();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly queuedSweeps = new Map<string, Promise<void>>();
  private state: SentState;
  private stopped = false;
  private unwatch: (() => void) | undefined;
  private watching: Promise<void> = Promise.resolve();

  constructor(options: ReplySenderOptions) {
    this.api = options.api;
    this.store = options.store;
    this.chats = options.chats;
    this.home = options.home;
    this.clock = options.clock ?? Date.now;
    this.wait = options.wait ?? delay;
    this.retry = options.retry ?? DEFAULT_RETRY;
    this.logLine = options.log ?? (() => undefined);
    const existing = readSent(this.home);
    this.state = existing ?? { since: this.clock(), sent: {} };
    if (existing === undefined) writeSent(this.home, this.state);
  }

  /** Sends what is waiting on every bound chat, then follows new messages. */
  start(): { readonly stop: () => Promise<void>; readonly ready: Promise<void> } {
    const initial = this.sweepAll().catch((error: unknown) =>
      this.log(`could not send replies: ${messageOf(error)}`),
    );
    this.unwatch = this.store.watch(
      (fact) => {
        if (this.stopping) return;
        if (fact.kind !== MESSAGE_FACT || fact.object?.type !== CHAT_OBJECT_TYPE) return;
        void this.sweepChat(fact.object.id).catch((error: unknown) =>
          this.log(`could not send replies: ${messageOf(error)}`),
        );
      },
      { object: undefined },
    );
    this.watching = initial;
    return {
      ready: initial,
      stop: async () => {
        this.stopped = true;
        this.controller.abort();
        this.unwatch?.();
        this.unwatch = undefined;
        await this.watching.catch(() => undefined);
        await Promise.all([...this.queues.values()]);
      },
    };
  }

  private get stopping(): boolean {
    return this.stopped || this.controller.signal.aborted;
  }

  /** Sweeps every bot chat that has a Telegram chat bound to it once. */
  async sweepAll(): Promise<void> {
    const startedAt = this.clock();
    const ids = (await this.chats.list())
      .map((chat) => chat.id)
      .filter((id) => this.targetsFor(id).length > 0);
    await Promise.all(ids.map((id) => this.sweepChat(id)));
    const since = Math.max(this.state.since, startedAt - SENT_STATE_MARGIN_MS);
    if (this.stopping || since <= this.state.since) return;
    this.state = pruneSent({ since, sent: this.state.sent });
    writeSent(this.home, this.state);
  }

  /** Sends the unsent messages of one chat; at most one sweep waits per chat. */
  sweepChat(chatId: string): Promise<void> {
    const queued = this.queuedSweeps.get(chatId);
    if (queued !== undefined) return queued;
    const previous = this.queues.get(chatId) ?? Promise.resolve();
    const run = previous.then(() => {
      if (this.queuedSweeps.get(chatId) === run) this.queuedSweeps.delete(chatId);
      return this.sweep(chatId);
    });
    const settled = run.catch(() => undefined);
    this.queuedSweeps.set(chatId, run);
    this.queues.set(chatId, settled);
    void settled.then(() => {
      if (this.queues.get(chatId) === settled) this.queues.delete(chatId);
    });
    return run;
  }

  private targetsFor(chatId: string): readonly TelegramTarget[] {
    return targetsOfChat(this.home, chatId);
  }

  /** A topic Telegram reports gone: logged once, its binding dropped, nothing sent to the main chat instead. */
  private async dropGoneTopic(target: TelegramTarget, error: unknown): Promise<boolean> {
    if (target.threadId === undefined || !isThreadGone(error)) return false;
    if (unbindTopic(this.home, target)) {
      await this.log(
        `the topic ${target.threadId} of Telegram chat ${target.chatId} is gone; its binding is dropped: ${messageOf(error)}`,
      );
    }
    return true;
  }

  private isBound(chatId: string, target: TelegramTarget): boolean {
    return this.targetsFor(chatId).some(
      (item) => item.chatId === target.chatId && item.threadId === target.threadId,
    );
  }

  private async sweep(chatId: string): Promise<void> {
    if (this.stopping) return;
    const targets = this.targetsFor(chatId);
    if (targets.length === 0) return;
    const chat = await this.chats.get(chatId);
    if (chat === undefined) return;
    const outgoing: Outgoing[] = [];
    for (const message of chat.messages) {
      if (message.role !== "agent") continue;
      const text =
        message.text.length > 0
          ? message.text
          : message.failed === true
            ? (message.failureMessage ?? "")
            : "";
      if (text.length === 0 && message.attachments.length === 0) continue;
      outgoing.push({
        id: message.id,
        at: message.time,
        sequence: message.seq,
        text,
        attachments: message.attachments,
      });
    }
    outgoing.sort((left, right) => left.sequence - right.sequence);
    for (const target of targets) {
      for (const item of outgoing) {
        if (this.stopping) return;
        if (item.at < this.state.since) continue;
        if (target.threadId !== undefined && !this.isBound(chatId, target)) break;
        const key = `${chatId}/${item.id}/${target.chatId}`;
        const record = this.state.sent[key];
        if (record?.done === true) continue;
        await this.send(chatId, key, item, target, record);
      }
    }
  }

  private async send(
    chatId: string,
    key: string,
    message: Outgoing,
    target: TelegramTarget,
    record: SentRecord | undefined,
  ): Promise<void> {
    const chunks = telegramChunks(message.text);
    let sent = record?.chunks ?? 0;
    let files = record?.files ?? 0;
    let telegramId = record?.telegramId;
    let failed = record?.failed === true;
    while (sent < chunks.length) {
      const chunk = chunks[sent];
      if (chunk === undefined) break;
      let id: number;
      try {
        id = await this.sendChunk(target, chunk);
      } catch (error) {
        if (this.stopping) return;
        const tries = error instanceof SendGaveUp ? error.tries : 1;
        const last = error instanceof SendGaveUp ? error.last : error;
        if (await this.dropGoneTopic(target, last)) return;
        const part = chunks.length > 1 ? ` (part ${sent + 1} of ${chunks.length})` : "";
        await this.log(
          `reply ${message.id} of chat ${chatId}: could not send${part}; gave up after ${tries} ${
            tries === 1 ? "try" : "tries"
          }: ${messageOf(last)}`,
        );
        sent = chunks.length;
        failed = true;
        this.remember(key, {
          chunks: sent,
          ...(files === 0 ? {} : { files }),
          ...(telegramId === undefined ? {} : { telegramId }),
          done: files >= message.attachments.length,
          failed: true,
          at: message.at,
        });
        break;
      }
      sent += 1;
      telegramId = id;
      this.remember(key, {
        chunks: sent,
        ...(files === 0 ? {} : { files }),
        telegramId,
        done: sent >= chunks.length && files >= message.attachments.length,
        ...(failed ? { failed: true } : {}),
        at: message.at,
      });
    }
    while (files < message.attachments.length) {
      if (this.stopping) return;
      const file = message.attachments[files];
      if (file === undefined) break;
      const outcome = await this.sendFile(target, file, chatId, key, files);
      if (outcome === "stopped" || outcome === "gone") return;
      files += 1;
      this.remember(key, {
        chunks: sent,
        files,
        ...(telegramId === undefined ? {} : { telegramId }),
        done: files >= message.attachments.length,
        ...(failed ? { failed: true } : {}),
        at: message.at,
      });
    }
    this.remember(key, {
      chunks: sent,
      ...(files === 0 ? {} : { files }),
      ...(telegramId === undefined ? {} : { telegramId }),
      done: true,
      ...(failed ? { failed: true } : {}),
      at: message.at,
    });
  }

  private async sendFile(
    target: TelegramTarget,
    file: ChatMessage["attachments"][number],
    chatId: string,
    key: string,
    index: number,
  ): Promise<"sent" | "stopped" | "gone"> {
    let bytes: Uint8Array;
    try {
      bytes = await readFile(file.path);
    } catch {
      await this.log(`the file ${fileBaseName(file.name)} of a reply is no longer there`);
      return this.sendFileLine(target, goneLine(file.name), file.name, chatId, key, index);
    }
    if (this.stopping) return "stopped";
    const caption = telegramCaption(file.caption);
    const request: SendFileRequest = {
      chatId: target.chatId,
      ...threadOf(target),
      name: fileBaseName(file.name),
      bytes,
      type: file.type,
      ...(caption === undefined ? {} : { caption }),
      signal: this.controller.signal,
    };
    const photo = isPhoto(file.type, bytes.byteLength);
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.sendFileOnce(request, photo);
        return "sent";
      } catch (error) {
        if (this.stopping) return "stopped";
        if (await this.dropGoneTopic(target, error)) return "gone";
        const retryable = error instanceof BotApiError ? error.retryable : true;
        if (!retryable || attempt >= this.retry.attempts) {
          await this.log(
            `could not send the file ${fileBaseName(file.name)}; gave up after ${attempt} ${
              attempt === 1 ? "try" : "tries"
            }: ${messageOf(error)}`,
          );
          return this.sendFileLine(target, refusedLine(file.name), file.name, chatId, key, index);
        }
        const backoff = Math.min(this.retry.maxMs, this.retry.baseMs * 2 ** (attempt - 1));
        const asked = error instanceof BotApiError && error.retryAfterSecs !== undefined ? error.retryAfterSecs * 1_000 : 0;
        await this.wait(Math.max(backoff, asked), this.controller.signal);
        if (this.stopping) return "stopped";
      }
    }
  }

  private async sendFileOnce(request: SendFileRequest, photo: boolean): Promise<void> {
    if (!photo) {
      await this.api.sendDocument(request);
      return;
    }
    try {
      await this.api.sendPhoto(request);
    } catch (error) {
      if (this.stopping) throw error;
      if (!(error instanceof BotApiError) || error.status !== 400) throw error;
      await this.api.sendDocument(request);
    }
  }

  private async sendFileLine(
    target: TelegramTarget,
    text: string,
    name: string,
    chatId: string,
    key: string,
    index: number,
  ): Promise<"sent" | "stopped" | "gone"> {
    try {
      await this.sendPlain(target, text);
      return "sent";
    } catch (error) {
      if (this.stopping) return "stopped";
      if (await this.dropGoneTopic(target, error)) return "gone";
      await this.log(
        `could not say that the file ${fileBaseName(name)} did not go (${chatId}/${key}/${index}): ${messageOf(error)}`,
      );
      return "sent";
    }
  }

  private async sendPlain(target: TelegramTarget, text: string): Promise<number> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.api.sendMessage({
          chatId: target.chatId,
          ...threadOf(target),
          text,
          signal: this.controller.signal,
        });
      } catch (error) {
        if (this.stopping) throw error;
        const retryable = error instanceof BotApiError ? error.retryable : true;
        if (isThreadGone(error) || !retryable || attempt >= this.retry.attempts) throw error;
        const backoff = Math.min(this.retry.maxMs, this.retry.baseMs * 2 ** (attempt - 1));
        const asked = error instanceof BotApiError && error.retryAfterSecs !== undefined ? error.retryAfterSecs * 1_000 : 0;
        await this.wait(Math.max(backoff, asked), this.controller.signal);
        if (this.stopping) throw error;
      }
    }
  }

  private async sendChunk(target: TelegramTarget, chunk: TelegramChunk): Promise<number> {
    let plain = false;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.api.sendMessage({
          chatId: target.chatId,
          ...threadOf(target),
          text: plain ? chunk.plain : chunk.html,
          ...(plain ? {} : { parseMode: "HTML" as const }),
          signal: this.controller.signal,
        });
      } catch (error) {
        if (this.stopping) throw error;
        if (error instanceof BotApiError && error.badMarkup && !plain) {
          plain = true;
          attempt -= 1;
          continue;
        }
        const retryable = error instanceof BotApiError ? error.retryable : true;
        if (isThreadGone(error) || !retryable || attempt >= this.retry.attempts) throw new SendGaveUp(attempt, error);
        const backoff = Math.min(this.retry.maxMs, this.retry.baseMs * 2 ** (attempt - 1));
        const asked = error instanceof BotApiError && error.retryAfterSecs !== undefined ? error.retryAfterSecs * 1_000 : 0;
        await this.wait(Math.max(backoff, asked), this.controller.signal);
        if (this.stopping) throw error;
      }
    }
  }

  private remember(key: string, record: SentRecord): void {
    this.state = pruneSent({ since: this.state.since, sent: { ...this.state.sent, [key]: record } });
    writeSent(this.home, this.state);
  }

  private async log(message: string): Promise<void> {
    this.logLine(message);
  }
}
