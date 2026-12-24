/**
 * The inbox side of Telegram: a pending task or a question an agent asks goes
 * to the owner's Telegram chat in one short message. A question with choices
 * offers one inline button per choice (the old package's `o:<index>` data), and
 * a reply to the message is the owner's own text. An answer reaches the waiting
 * session as the person's own answer through the chats module.
 */

import type { PendingQuestion, Chats } from "../../chats/index.ts";
import { ALLOW_ALL_CHOICE, CHAT_OBJECT_TYPE, QUESTION_END_FACT, QUESTION_FACT } from "../../chats/index.ts";
import { messageOf } from "../../platform/support.ts";
import type { Store } from "../../store/index.ts";
import { TASK_OBJECT_TYPE } from "../../tasks/persistence.ts";
import type { Task, Tasks } from "../../tasks/types.ts";
import type { BotApi, InlineButton, TelegramCallback, TelegramMessage } from "./api.ts";
import {
  prunePending,
  readPending,
  writePending,
  type PendingState,
  type SentItem,
  type SentOption,
} from "./state.ts";

/** What a reply to a message came to. */
export type ReplyResult = boolean | "withheld" | "answered";

/** What the source asks of the inbox side for a tap or a reply. */
export interface PendingResponder {
  handleCallback(callback: TelegramCallback): Promise<boolean>;
  handleReply(message: TelegramMessage): Promise<ReplyResult>;
}

export interface InboxSenderOptions {
  readonly api: BotApi;
  readonly store: Store;
  readonly chats: Chats;
  readonly tasks?: Tasks | undefined;
  readonly home: string;
  /** The allowed Telegram chat ids; inbox messages go to each one. */
  readonly targets: readonly number[];
  readonly clock?: (() => number) | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

export interface InboxItem {
  readonly key: string;
  readonly kind: "task" | "question";
  readonly task?: Task | undefined;
  readonly chatId?: string | undefined;
  readonly question?: PendingQuestion | undefined;
  /** Internal: this item stays in the app and is never sent to Telegram. */
  readonly localOnly?: true | undefined;
}

/** The text of one inbox message and the buttons it offers. */
interface BuiltMessage {
  readonly text: string;
  readonly options: readonly SentOption[];
}

const TEXT_MAX = 3_500;
const CALLBACK_TEXT_MAX = 200;
const ANSWERED_MAX = 200;

function clipped(words: string, max = ANSWERED_MAX): string {
  return words.length > max ? `${words.slice(0, Math.max(0, max - 1))}…` : words;
}

function bounded(text: string): string {
  return text.length <= TEXT_MAX ? text : `${text.slice(0, TEXT_MAX)}…`;
}

/** The words a person reads for the labels of a command question and of a send (ADR 0002 D2); the label is what is sent. */
const CHOICE_WORDS: ReadonlyMap<string, string> = new Map([
  ["allow_once", "Allow once"],
  ["reject_once", "Don't allow"],
  ["send_once", "Send once"],
]);

function choiceWord(label: string): string {
  return CHOICE_WORDS.get(label) ?? label;
}

function buttonData(index: number): string {
  return `o:${index}`;
}

function taskKey(task: Task): string {
  return `task:${task.id}:${task.reason ?? ""}:${task.head}:${task.messages.length}`;
}

function questionKey(chatId: string, question: PendingQuestion): string {
  return `question:${chatId}:${question.id}:${question.seq}`;
}

function keyOfSent(sent: SentItem): string {
  if (sent.itemKey !== undefined) return sent.itemKey;
  if (sent.kind === "question") {
    return `question:${sent.chat}:${sent.questionId ?? ""}:${sent.questionSeq ?? 0}`;
  }
  return `task:${sent.taskId ?? sent.chat}`;
}

function wordsOf(sent: SentItem, answer: { choices?: readonly string[]; text?: string; skipped?: boolean }): string {
  if (answer.skipped === true) return "skipped";
  if (answer.text !== undefined && answer.text.length > 0) return answer.text;
  return (answer.choices ?? []).map(choiceWord).join(", ");
}

export class InboxSender implements PendingResponder {
  private readonly api: BotApi;
  private readonly store: Store;
  private readonly chats: Chats;
  private readonly tasks: Tasks | undefined;
  private readonly home: string;
  private readonly targets: readonly number[];
  private readonly clock: () => number;
  private readonly logLine: (line: string) => void;
  private readonly controller = new AbortController();
  private state: PendingState;
  private stopped = false;
  private unwatch: (() => void) | undefined;
  private dirty = false;
  private draining: Promise<void> | undefined;
  private watching: Promise<void> = Promise.resolve();

  constructor(options: InboxSenderOptions) {
    this.api = options.api;
    this.store = options.store;
    this.chats = options.chats;
    this.tasks = options.tasks;
    this.home = options.home;
    this.targets = [...new Set(options.targets)];
    this.clock = options.clock ?? Date.now;
    this.logLine = options.log ?? (() => undefined);
    this.state = readPending(this.home);
  }

  /** Sends what waits now, then follows stored changes. */
  start(): { readonly stop: () => Promise<void>; readonly ready: Promise<void> } {
    const ready = this.sync();
    this.unwatch = this.store.watch((fact) => {
      if (this.stopped) return;
      const object = fact.object;
      if (object === undefined) return;
      if (object.type === TASK_OBJECT_TYPE) this.wake();
      else if (
        object.type === CHAT_OBJECT_TYPE &&
        (fact.kind === QUESTION_FACT || fact.kind === QUESTION_END_FACT)
      ) {
        this.wake();
      }
    });
    this.watching = ready.catch(() => undefined);
    return {
      ready,
      stop: async () => {
        this.stopped = true;
        this.controller.abort();
        this.unwatch?.();
        this.unwatch = undefined;
        await this.watching.catch(() => undefined);
        await this.draining?.catch(() => undefined);
      },
    };
  }

  private wake(): void {
    if (this.stopped) return;
    void this.sync().catch((error: unknown) => this.logLine(`could not send inbox items: ${messageOf(error)}`));
  }

  /** One pass, and another if a change came while it ran. Passes run one at a time. */
  sync(): Promise<void> {
    this.dirty = true;
    if (this.draining !== undefined) return this.draining;
    let work: Promise<void> | undefined;
    work = (async () => {
      while (this.dirty && !this.stopped) {
        this.dirty = false;
        try {
          await this.pass();
        } catch (error) {
          await this.logLine(`could not send inbox items: ${messageOf(error)}`);
        }
      }
      // Let go at once, in the same step that saw nothing new: a change that comes after it starts a pass of its own.
      if (this.draining === work) this.draining = undefined;
    })().finally(() => {
      if (this.draining === work) this.draining = undefined;
    });
    this.draining = work;
    return work;
  }

  private async currentItems(): Promise<readonly InboxItem[]> {
    const items: InboxItem[] = [];
    if (this.tasks !== undefined) {
      for (const task of this.tasks.list({ state: "pending" })) {
        items.push({
          key: taskKey(task),
          kind: "task",
          task,
          ...(task.localOnly === true ? { localOnly: true as const } : {}),
        });
      }
    }
    for (const [chatId, pending] of await this.chats.openQuestions()) {
      for (const question of pending) {
        items.push({
          key: questionKey(chatId, question),
          kind: "question",
          chatId,
          question,
          ...(question.localOnly === true ? { localOnly: true as const } : {}),
        });
      }
    }
    return items;
  }

  private async pass(): Promise<void> {
    const items = await this.currentItems();
    const waiting = new Set(items.map((item) => item.key));
    for (const item of items) {
      if (item.localOnly === true) continue;
      for (const target of this.targets) {
        if (this.stopped) return;
        const key = `${item.key}/${target}`;
        const sent = this.state[key];
        if (sent !== undefined && sent.answered === undefined) continue;
        const message = this.build(item);
        if (message === undefined) continue;
        await this.send(key, item, target, message);
      }
    }
    for (const [key, sent] of Object.entries(this.state)) {
      if (this.stopped) return;
      if (sent.answered !== undefined) continue;
      if (waiting.has(keyOfSent(sent))) continue;
      await this.settle(key, sent, undefined);
    }
  }

  private build(item: InboxItem): BuiltMessage | undefined {
    if (item.localOnly === true) return undefined;
    if (item.kind === "task") {
      const task = item.task;
      if (task === undefined) return undefined;
      const label = task.title === undefined ? task.id : `${task.title} (${task.id})`;
      const reason = task.reason === undefined ? "" : `: ${task.reason}`;
      return { text: bounded(`${label} is pending${reason}`), options: [] };
    }
    const question = item.question;
    if (question === undefined) return undefined;
    const lines = [question.prompt];
    // Access is raised in a person's app only, so Telegram does not offer it.
    const choices = (question.choices ?? []).filter((choice) => choice.label !== ALLOW_ALL_CHOICE);
    for (const choice of choices) {
      if (choice.description !== undefined && choice.description.trim().length > 0) {
        lines.push(`${choiceWord(choice.label)}: ${choice.description}`);
      }
    }
    const options: SentOption[] = choices.map((choice) => ({
      label: choice.label,
      choice: choice.label,
    }));
    return { text: bounded(lines.join("\n")), options };
  }

  private async send(
    key: string,
    item: InboxItem,
    target: number,
    message: BuiltMessage,
  ): Promise<void> {
    const keyboard: InlineButton[][] = message.options.map((option, index) => [
      { text: choiceWord(option.label), data: buttonData(index) },
    ]);
    let messageId: number;
    try {
      messageId = await this.api.sendMessage({
        chatId: target,
        text: message.text,
        ...(keyboard.length === 0 ? {} : { keyboard }),
        signal: this.controller.signal,
      });
    } catch (error) {
      if (this.stopped) return;
      await this.logLine(`could not send inbox item ${item.key} to ${target}: ${messageOf(error)}`);
      return;
    }
    this.remember(key, {
      itemKey: item.key,
      kind: item.kind,
      chat: item.kind === "task" ? (item.task?.id ?? "") : (item.chatId ?? ""),
      chatId: target,
      messageId,
      text: message.text,
      options: message.options,
      at: this.clock(),
      ...(item.kind === "task" && item.task !== undefined ? { taskId: item.task.id } : {}),
      ...(item.kind === "question" && item.question !== undefined && item.chatId !== undefined
        ? {
            questionId: item.question.id,
            questionSeq: item.question.seq,
            ...(this.tasks?.get(item.chatId) !== undefined ? { taskId: item.chatId } : {}),
          }
        : {}),
    });
  }

  private async settle(key: string, sent: SentItem, label: string | undefined): Promise<void> {
    const shown = label === undefined ? undefined : clipped(label);
    const words = shown === undefined ? "answered" : `answered: ${shown}`;
    await this.rewrite(sent, words);
    this.remember(key, { ...sent, answered: shown ?? "answered" });
  }

  private async rewrite(sent: SentItem, words: string): Promise<void> {
    try {
      await this.api.editMessage({
        chatId: sent.chatId,
        messageId: sent.messageId,
        text: `${sent.text}\n\n${words}`,
        signal: this.controller.signal,
      });
    } catch (error) {
      if (this.stopped) return;
      await this.logLine(`could not change the inbox message of ${keyOfSent(sent)}: ${messageOf(error)}`);
    }
  }

  private remember(key: string, item: SentItem): void {
    this.state = prunePending({ ...this.state, [key]: item });
    writePending(this.home, this.state);
  }

  private find(chatId: number, messageId: number): { readonly key: string; readonly sent: SentItem } | undefined {
    for (const [key, sent] of Object.entries(this.state)) {
      if (sent.chatId === chatId && sent.messageId === messageId) return { key, sent };
    }
    return undefined;
  }

  private allowed(userId: number | undefined): userId is number {
    return userId !== undefined && this.targets.includes(userId);
  }

  private async tell(callbackId: string, text: string | undefined): Promise<void> {
    try {
      await this.api.answerCallback({
        callbackId,
        ...(text === undefined ? {} : { text }),
        signal: this.controller.signal,
      });
    } catch (error) {
      if (!this.stopped) await this.logLine(`could not answer a tap: ${messageOf(error)}`);
    }
  }

  private async say(chatId: number, text: string): Promise<void> {
    try {
      await this.api.sendMessage({ chatId, text, signal: this.controller.signal });
    } catch (error) {
      if (!this.stopped) await this.logLine(`could not send a line to ${chatId}: ${messageOf(error)}`);
    }
  }

  async handleCallback(callback: TelegramCallback): Promise<boolean> {
    const message = callback.message;
    if (message === undefined) {
      await this.tell(callback.id, undefined);
      return false;
    }
    const found = this.find(message.chat.id, message.message_id);
    if (found === undefined) {
      await this.tell(callback.id, undefined);
      return false;
    }
    if (!this.allowed(callback.from.id)) {
      await this.tell(callback.id, undefined);
      return true;
    }
    const { key, sent } = found;
    if (sent.answered !== undefined) {
      await this.tell(callback.id, clipped(`already answered: ${choiceWord(sent.answered)}`, CALLBACK_TEXT_MAX));
      return true;
    }
    const index = /^o:(\d+)$/.exec(callback.data ?? "")?.[1];
    const option = index === undefined ? undefined : sent.options[Number(index)];
    if (option === undefined || sent.kind !== "question" || sent.questionId === undefined) {
      await this.tell(callback.id, "this button is no longer valid");
      return true;
    }
    try {
      const accepted = await this.chats.answerQuestion(sent.chat, sent.questionId, {
        choices: [option.choice ?? option.label],
      });
      if (!accepted) {
        await this.tell(callback.id, "this question is no longer open");
        void this.sync().catch(() => undefined);
        return true;
      }
    } catch (error) {
      await this.tell(callback.id, clipped(messageOf(error), CALLBACK_TEXT_MAX));
      return true;
    }
    await this.settle(key, sent, choiceWord(option.label));
    await this.tell(callback.id, undefined);
    return true;
  }

  async handleReply(message: TelegramMessage): Promise<ReplyResult> {
    const replyTo = message.reply_to_message?.message_id;
    if (replyTo === undefined) return false;
    const found = this.find(message.chat.id, replyTo);
    if (found === undefined || !this.allowed(message.from?.id)) return false;
    const text = (message.text ?? message.caption ?? "").trim();
    if (text.length === 0) return false;
    const { key, sent } = found;
    if (sent.kind !== "question" || sent.questionId === undefined) return false;
    if (sent.answered !== undefined) {
      await this.say(message.chat.id, `already answered: ${clipped(choiceWord(sent.answered))}`);
      return true;
    }
    const answer = { text };
    try {
      const accepted = await this.chats.answerQuestion(sent.chat, sent.questionId, answer);
      if (!accepted) {
        await this.say(message.chat.id, "this question is no longer open");
        void this.sync().catch(() => undefined);
        return true;
      }
    } catch (error) {
      await this.say(message.chat.id, clipped(messageOf(error)));
      return true;
    }
    await this.settle(key, sent, wordsOf(sent, answer));
    return "answered";
  }
}
