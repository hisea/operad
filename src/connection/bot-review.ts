/**
 * A bot's reviews (ADR 0002 D12). A review is a session of the bot in a chat
 * of its own that no app lists (`review:<bot>`), with only the tools that
 * search its chats and memory and propose a memory change: it never writes
 * memory. It reads the messages of the bot's chats since its last review (the
 * newest 80) and the bot's memory, and its proposals are asked in the bot's own
 * chat like any other. Before the model is called, the lines that ended on a
 * day before today are removed, with a backup. The bot's chat says when a
 * review starts and ends.
 *
 * The person starts one at any time; a bot with `autoReview` also starts one
 * by itself on the server's tick, when `automaticReviewDue` says so and no chat
 * of the bot writes a reply.
 */

import { agentCapabilities } from "../agents/index.ts";
import {
  automaticReviewDue,
  botAccessProfile,
  botChatInput,
  botOfChat,
  keepMemorySafe,
  listProposals,
  loadMemorySnapshot,
  localDate,
  newestForReview,
  readMemoryCaps,
  readReviewState,
  removeExpiredLines,
  reviewChatId,
  reviewPrompt,
  reviewStarted,
  reviewTimeAllows,
  writeReviewState,
  type Bot,
  type NewMessages,
  type ReviewedMessage,
  type ReviewState,
} from "../bots/index.ts";
import type { ChatMessage, Chats } from "../chats/index.ts";
import { messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { isPersonsOwn } from "./bot-memory-tools.ts";

/** How a review came to start. */
export type ReviewStart = "person" | "automatic";

/** What a review came to. */
export interface ReviewOutcome {
  /** The memory changes it proposed. */
  readonly proposed: number;
  /** The lines removed because their day had passed. */
  readonly expired: number;
  /** The messages it read. */
  readonly read: number;
  /** Why it failed, when it did. */
  readonly failed?: string | undefined;
}

export interface BotReviewsOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly home: string;
  /** The bots now. */
  readonly bots: () => readonly Bot[];
  readonly log: (line: string) => void;
  readonly clock?: (() => number) | undefined;
  /** Told of the memory files a review changed itself, so the check after a round takes them as accepted. */
  readonly memoryWritten?: ((bot: string, paths: readonly string[]) => void) | undefined;
  /** Whether a session of the agent can take operad's tools, without which it cannot propose; the agent's capabilities by default. */
  readonly canPropose?: ((agent: string) => boolean) | undefined;
}

export interface BotReviews {
  /** Starts a review of the bot; undefined, starting nothing, while one of it runs. */
  start(bot: string, how: ReviewStart): Promise<ReviewOutcome> | undefined;
  /** Starts an automatic review of each bot that has one due; the server's tick calls it. */
  check(): Promise<void>;
  /** Whether a review of the bot runs. */
  running(bot: string): boolean;
}

// --- the lines the bot's chat shows --------------------------------------------

/** The line a review starts with, in the bot's chat (ADR 0002 D2). */
export const REVIEW_STARTED_LINE = "Reflection started: reading the recent chats.";

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The line a review ends with, in the bot's chat (ADR 0002 D2). */
export function reviewEndedLine(outcome: ReviewOutcome): string {
  if (outcome.failed !== undefined) return `Reflection failed: ${outcome.failed}.`;
  const proposed = outcome.proposed === 0 ? "nothing to propose" : plural(outcome.proposed, "proposal", "proposals");
  const expired = outcome.expired === 0 ? "" : `; ${plural(outcome.expired, "expired line", "expired lines")} removed`;
  return `Reflection ended: ${proposed}${expired}.`;
}

// --- the messages since the last review ---------------------------------------

/** A message a review reads: the person's and the bot's, not the server's own lines nor Save memory. */
function reviewed(message: ChatMessage): boolean {
  if (message.role === "note" || message.saveMemory === true) return false;
  return message.sender?.type !== "server";
}

interface Since {
  readonly messages: readonly ReviewedMessage[];
  readonly fresh: NewMessages;
  /** Each chat's last sequence number now. */
  readonly marks: Readonly<Record<string, number>>;
}

/** The bot's own chat and the chats beside it. */
function chatsOf(chats: Chats, bot: string): readonly string[] {
  const own = `bot-${bot}`;
  return chats.ids().filter((id) => id === own || (id.startsWith(`${own}.`) && botOfChat(id) === bot));
}

async function messagesSince(chats: Chats, bot: string, state: ReviewState): Promise<Since> {
  const found: ReviewedMessage[] = [];
  const marks: Record<string, number> = { ...state.marks };
  let person = 0;
  let oldestPerson: number | undefined;
  for (const chat of chatsOf(chats, bot)) {
    const mark = state.marks[chat] ?? 0;
    const messages = await chats.messages(chat);
    const last = messages.at(-1);
    if (last !== undefined) marks[chat] = Math.max(mark, last.seq);
    for (const message of messages) {
      if (message.seq <= mark || !reviewed(message)) continue;
      const own = isPersonsOwn(message);
      if (own) {
        person += 1;
        oldestPerson = oldestPerson === undefined ? message.time : Math.min(oldestPerson, message.time);
      }
      found.push({ chat, seq: message.seq, time: message.time, from: message.role === "agent" ? "bot" : "person", text: message.text });
    }
  }
  return { messages: found, fresh: { count: found.length, person, ...(oldestPerson === undefined ? {} : { oldestPerson }) }, marks };
}

// --- reviews ------------------------------------------------------------------

export function openBotReviews(options: BotReviewsOptions): BotReviews {
  const { store, chats, home, log } = options;
  const now = options.clock ?? Date.now;
  const canPropose = options.canPropose ?? ((agent: string) => agentCapabilities(agent).mcp);
  const runs = new Map<string, Promise<ReviewOutcome>>();

  const botNamed = (id: string): Bot | undefined => options.bots().find((bot) => bot.id === id);

  /** The bot's own chat, opened when it has none yet: the review's proposals are asked there. */
  const ownChat = async (bot: Bot): Promise<string> => {
    const id = `bot-${bot.id}`;
    if ((await chats.get(id)) === undefined) chats.open({ id, ...botChatInput(bot, home, options.bots()) });
    return id;
  };

  /** The review's own chat, opened or brought in line with the bot, and a new session for this review. */
  const reviewChat = async (bot: Bot): Promise<string> => {
    const id = reviewChatId(bot.id);
    const input = {
      agent: bot.agent,
      folder: bot.folder,
      access: botAccessProfile(bot, true, home, options.bots()),
      ...(bot.model === undefined ? {} : { model: bot.model }),
    };
    if ((await chats.get(id)) === undefined) chats.open({ id, ...input });
    else chats.configure(id, input);
    chats.startNewSession(id);
    return id;
  };

  const review = async (bot: Bot, how: ReviewStart): Promise<ReviewOutcome> => {
    const own = await ownChat(bot);
    chats.note(own, REVIEW_STARTED_LINE);
    const startedAt = now();
    const state = readReviewState(store, bot.id);
    writeReviewState(store, bot.id, reviewStarted(state, startedAt, how === "automatic"));
    let outcome: ReviewOutcome;
    try {
      outcome = await reviewOnce(bot, startedAt);
    } catch (error) {
      outcome = { proposed: 0, expired: 0, read: 0, failed: messageOf(error) };
    }
    chats.note(own, reviewEndedLine(outcome));
    if (outcome.failed !== undefined) log(`bot ${bot.id}: its review failed: ${outcome.failed}`);
    return outcome;
  };

  const reviewOnce = async (bot: Bot, startedAt: number): Promise<ReviewOutcome> => {
    const clock = { clock: now };
    keepMemorySafe(home, bot, log, clock);
    const removed = removeExpiredLines(home, bot, clock);
    if (removed.length > 0) options.memoryWritten?.(bot.id, removed.map((file) => file.path));
    const expired = removed.reduce((sum, file) => sum + file.lines.length, 0);
    const since = await messagesSince(chats, bot.id, readReviewState(store, bot.id));
    const messages = newestForReview(since.messages);
    const marked = (): void => writeReviewState(store, bot.id, { ...readReviewState(store, bot.id), marks: since.marks });
    if (messages.length === 0) {
      marked();
      return { proposed: 0, expired, read: 0 };
    }
    if (!canPropose(bot.agent)) return { proposed: 0, expired, read: 0, failed: `${bot.agent} cannot take operad's tools, so it cannot propose` };
    const memory = loadMemorySnapshot(bot, { home, caps: readMemoryCaps(home), clock: now }).prompt;
    const chat = await reviewChat(bot);
    await chats.sendMessage(chat, { text: reviewPrompt(memory, messages, localDate(startedAt)) });
    const reply = (await chats.messages(chat)).at(-1);
    const proposed = listProposals(store, { bot: bot.id, kind: "memory" }).filter((proposal) => proposal.review === true && proposal.createdAt >= startedAt).length;
    if (reply?.role === "agent" && reply.failed === true) {
      return { proposed, expired, read: messages.length, failed: reply.failureMessage ?? reply.failureReason ?? "the session failed" };
    }
    marked();
    return { proposed, expired, read: messages.length };
  };

  const start = (id: string, how: ReviewStart): Promise<ReviewOutcome> | undefined => {
    const bot = botNamed(id);
    if (bot === undefined || runs.has(id)) return undefined;
    const run = review(bot, how).finally(() => runs.delete(id));
    runs.set(id, run);
    return run;
  };

  /** Whether an automatic review of the bot is due now. */
  const due = async (bot: Bot): Promise<boolean> => {
    if (bot.autoReview !== true || runs.has(bot.id)) return false;
    const state = readReviewState(store, bot.id);
    // Time is checked first, so a bot reviewed lately reads no messages.
    if (!reviewTimeAllows(state, now())) return false;
    const ids = chatsOf(chats, bot.id);
    if (ids.some((chat) => chats.replying(chat))) return false;
    const since = await messagesSince(chats, bot.id, state);
    return automaticReviewDue(state, since.fresh, now());
  };

  return {
    start,
    running: (bot) => runs.has(bot),
    async check() {
      for (const bot of options.bots()) {
        try {
          if (!(await due(bot))) continue;
          // The chat may have begun a reply while its messages were read.
          if (chatsOf(chats, bot.id).some((chat) => chats.replying(chat))) continue;
          void start(bot.id, "automatic")?.catch((error: unknown) => log(`bot ${bot.id}: its review failed: ${messageOf(error)}`));
        } catch (error) {
          log(`bot ${bot.id}: looking for a review failed: ${messageOf(error)}`);
        }
      }
    },
  };
}
