/**
 * The typing side of Telegram: a chat bound to Telegram shows the bot as
 * typing, in the topic the chat belongs to, while a reply is written. Telegram
 * shows the sign for about five seconds, so it is sent again every interval.
 * It starts when a message is accepted, and ends when the reply or a failure
 * is recorded, or when a run that was seen working has ended. A failed send is
 * logged once.
 */

import type { Chats } from "../../chats/index.ts";
import { CHAT_OBJECT_TYPE, MESSAGE_FACT } from "../../chats/index.ts";
import { messageOf } from "../../platform/support.ts";
import type { Store } from "../../store/index.ts";
import { isThreadGone, type BotApi } from "./api.ts";
import { targetsOfChat, unbindTopic, type TelegramTarget } from "./bindings.ts";
import { delay } from "./wait.ts";

/** How often the sign is renewed; Telegram shows it for about five seconds. */
export const TYPING_INTERVAL_MS = 4_000;

export interface TypingSenderOptions {
  readonly api: BotApi;
  readonly store: Store;
  readonly chats: Chats;
  readonly home: string;
  readonly intervalMs?: number | undefined;
  /** Waits `ms` unless `signal` aborts first; a test gives one it moves itself. */
  readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

interface Typing {
  readonly controller: AbortController;
  loop: Promise<void>;
  /** A run has been seen working on this chat since the sign started. */
  seenRunning: boolean;
}

export class TypingSender {
  private readonly api: BotApi;
  private readonly store: Store;
  private readonly chats: Chats;
  private readonly home: string;
  private readonly intervalMs: number;
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly logLine: (line: string) => void;
  private readonly controller = new AbortController();
  private readonly active = new Map<string, Typing>();
  private unwatch: (() => void) | undefined;
  private stopped = false;

  constructor(options: TypingSenderOptions) {
    this.api = options.api;
    this.store = options.store;
    this.chats = options.chats;
    this.home = options.home;
    this.intervalMs = options.intervalMs ?? TYPING_INTERVAL_MS;
    this.wait = options.wait ?? delay;
    this.logLine = options.log ?? (() => undefined);
  }

  /** Follows the chats: a recorded reply or failure ends the sign at once. */
  start(): { readonly stop: () => Promise<void> } {
    this.unwatch = this.store.watch(
      (fact) => {
        if (this.stopped || fact.kind !== MESSAGE_FACT || fact.object?.type !== CHAT_OBJECT_TYPE) return;
        const typing = this.active.get(fact.object.id);
        if (typing === undefined) return;
        void this.check(fact.object.id, typing);
      },
      { object: undefined },
    );
    return {
      stop: async () => {
        this.stopped = true;
        this.controller.abort();
        this.unwatch?.();
        this.unwatch = undefined;
        const loops = [...this.active.values()];
        for (const typing of loops) typing.controller.abort();
        await Promise.all(loops.map((typing) => typing.loop));
      },
    };
  }

  /** Resolves when the sign of this chat has ended; at once when it has none. */
  finished(chatId: string): Promise<void> {
    return this.active.get(chatId)?.loop ?? Promise.resolve();
  }

  /** Starts the sign for an accepted message, before its run is reported. */
  received(chatId: string, target: TelegramTarget): void {
    if (this.stopped || this.active.has(chatId)) return;
    const controller = new AbortController();
    const typing: Typing = { controller, seenRunning: false, loop: Promise.resolve() };
    this.active.set(chatId, typing);
    typing.loop = this.type(chatId, target, typing).catch((error: unknown) => {
      if (!controller.signal.aborted && !this.stopped) {
        this.logLine(`could not show typing in chat ${chatId}: ${messageOf(error)}`);
      }
    });
    void typing.loop.finally(() => {
      if (this.active.get(chatId) === typing) this.active.delete(chatId);
    });
  }

  /** Whether the reply is still being written: not answered, not failed, and a run seen is still working. */
  private async writing(chatId: string, typing: Typing): Promise<boolean> {
    const chat = await this.chats.get(chatId);
    if (chat === undefined) return false;
    const last = chat.messages.at(-1);
    if (last === undefined || last.role === "agent") return false;
    if (await this.chats.running(chatId)) {
      typing.seenRunning = true;
      return true;
    }
    return !typing.seenRunning;
  }

  private async check(chatId: string, typing: Typing): Promise<void> {
    try {
      if (!(await this.writing(chatId, typing))) typing.controller.abort();
    } catch (error) {
      this.logLine(`could not show typing in chat ${chatId}: ${messageOf(error)}`);
    }
  }

  private async type(
    chatId: string,
    target: TelegramTarget,
    typing: Typing,
  ): Promise<void> {
    const { controller } = typing;
    let warned = false;
    while (!controller.signal.aborted && !this.stopped) {
      if (!(await this.writing(chatId, typing))) return;
      if (!targetsOfChat(this.home, chatId).some((item) => item.chatId === target.chatId && item.threadId === target.threadId)) {
        return;
      }
      try {
        await this.api.sendChatAction({
          chatId: target.chatId,
          action: "typing",
          ...(target.threadId === undefined ? {} : { messageThreadId: target.threadId }),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted || this.stopped) return;
        if (target.threadId !== undefined && isThreadGone(error)) {
          if (unbindTopic(this.home, target)) {
            this.logLine(
              `the topic ${target.threadId} of Telegram chat ${target.chatId} is gone; its binding is dropped: ${messageOf(error)}`,
            );
          }
          return;
        }
        if (!warned) {
          warned = true;
          this.logLine(`could not show typing in chat ${chatId}: ${messageOf(error)}`);
        }
      }
      await this.wait(this.intervalMs, controller.signal);
    }
  }
}
