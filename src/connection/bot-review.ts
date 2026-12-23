/**
 * A bot's reviews (ADR 0002 D12). A review is a session of the bot in a chat
 * of its own that no app lists (`review:<bot>`), with only the tools that
 * search its chats and memory and propose a memory change: it never writes
 * memory (`bot-apart.ts`, shared with Dreaming). It reads the messages of the
 * bot's chats since its last review (the newest 80) and the bot's memory, and
 * its proposals are asked in the bot's own chat like any other. Before the
 * model is called, the lines that ended on a day before today are removed, with
 * a backup. The bot's chat says when a review starts and ends.
 *
 * The person starts one at any time; a bot with `autoReview` also starts one
 * by itself on the server's tick, when `automaticReviewDue` says so and no chat
 * of the bot writes a reply. The automatic ones of all bots, and the nightly
 * Dreaming, run one at a time (`unaskedLine`).
 */

import {
  automaticReviewDue,
  loadMemorySnapshot,
  localDate,
  newestForReview,
  readMemoryCaps,
  readReviewState,
  reviewChatId,
  reviewPrompt,
  reviewStarted,
  reviewTimeAllows,
  writeReviewState,
  type Bot,
} from "../bots/index.ts";
import { messageOf } from "../platform/support.ts";
import { messagesSince, openBotApart, replyingNow, unaskedLine, type BotApartOptions } from "./bot-apart.ts";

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

export interface BotReviewsOptions extends BotApartOptions {
  /** The run of Dreaming of the bot that goes on now, for an automatic review to wait for its end. */
  readonly dreaming?: ((bot: string) => Promise<void> | undefined) | undefined;
}

export interface BotReviews {
  /** Starts a review of the bot; undefined, starting nothing, while one of it runs. */
  start(bot: string, how: ReviewStart): Promise<ReviewOutcome> | undefined;
  /** Starts an automatic review of each bot that has one due; the server's tick calls it. */
  check(): Promise<void>;
  /** Whether a review of the bot runs. */
  running(bot: string): boolean;
  /** Ends the running ones and starts no other: the server stops. */
  stop(): Promise<void>;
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

// --- reviews ------------------------------------------------------------------

export function openBotReviews(options: BotReviewsOptions): BotReviews {
  const { store, chats, home, log } = options;
  const now = options.clock ?? Date.now;
  const apart = openBotApart(options);
  const runs = new Map<string, Promise<ReviewOutcome>>();
  /** The automatic ones waiting for their turn, each with the mark of that wait. */
  const waiting = new Map<string, symbol>();
  const unasked = unaskedLine(chats);
  let stopped = false;

  const botNamed = (id: string): Bot | undefined => options.bots().find((bot) => bot.id === id);

  const review = async (bot: Bot, how: ReviewStart): Promise<ReviewOutcome> => {
    const own = await apart.ownChat(bot);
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
    const expired = apart.removeExpired(bot);
    const since = await messagesSince(chats, bot.id, readReviewState(store, bot.id).marks);
    const messages = newestForReview(since.messages);
    const marked = (): void => writeReviewState(store, bot.id, { ...readReviewState(store, bot.id), marks: since.marks });
    if (messages.length === 0) {
      marked();
      return { proposed: 0, expired, read: 0 };
    }
    const cannot = apart.cannotPropose(bot);
    if (cannot !== undefined) return { proposed: 0, expired, read: 0, failed: cannot };
    const memory = loadMemorySnapshot(bot, { home, caps: readMemoryCaps(home), clock: now }).prompt;
    const prompt = reviewPrompt(memory, messages, localDate(startedAt));
    const ended = await apart.run(bot, reviewChatId(bot.id), prompt, startedAt, (proposal) => proposal.review === true);
    if (ended.failed === undefined) marked();
    return { ...ended, expired, read: messages.length };
  };

  const begin = (bot: Bot, how: ReviewStart): Promise<ReviewOutcome> => {
    const run = review(bot, how).finally(() => runs.delete(bot.id));
    runs.set(bot.id, run);
    return run;
  };

  const start = (id: string, how: ReviewStart): Promise<ReviewOutcome> | undefined => {
    const bot = botNamed(id);
    if (bot === undefined || stopped || runs.has(id)) return undefined;
    if (how === "person") {
      // The person's does not wait, and stands for the automatic one that did.
      waiting.delete(id);
      return begin(bot, how);
    }
    if (waiting.has(id)) return undefined;
    const turn = Symbol(id);
    waiting.set(id, turn);
    const nothing: ReviewOutcome = { proposed: 0, expired: 0, read: 0 };
    const takeTurn = async (): Promise<ReviewOutcome> => {
      for (;;) {
        const step = await unasked(async (): Promise<
          | { readonly kind: "done"; readonly outcome: ReviewOutcome }
          | { readonly kind: "dreaming"; readonly run: Promise<void> }
          | { readonly kind: "review"; readonly outcome: ReviewOutcome }
        > => {
          // It is left for a later look when the bot writes a reply by the time of its turn.
          if (waiting.get(id) !== turn) return { kind: "done", outcome: nothing };
          if (stopped || replyingNow(chats, id)) {
            waiting.delete(id);
            return { kind: "done", outcome: nothing };
          }
          const dreaming = options.dreaming?.(id);
          if (dreaming !== undefined) return { kind: "dreaming", run: dreaming };
          waiting.delete(id);
          return { kind: "review", outcome: await begin(bot, how) };
        });
        if (step.kind === "review" || step.kind === "done") return step.outcome;
        // The line is free while this bot's Dreaming ends; the bot's review keeps its mark for its next turn.
        await step.run;
      }
    };
    return takeTurn();
  };

  /** Whether an automatic review of the bot is due now. */
  const due = async (bot: Bot): Promise<boolean> => {
    if (bot.autoReview !== true || runs.has(bot.id) || waiting.has(bot.id)) return false;
    const state = readReviewState(store, bot.id);
    // Time is checked first, so a bot reviewed lately reads no messages.
    if (!reviewTimeAllows(state, now())) return false;
    if (replyingNow(chats, bot.id)) return false;
    const since = await messagesSince(chats, bot.id, state.marks);
    return automaticReviewDue(state, since.fresh, now());
  };

  return {
    start,
    running: (bot) => runs.has(bot),
    async stop() {
      stopped = true;
      await Promise.all([...runs.keys()].map((id) => chats.stop(reviewChatId(id))));
    },
    async check() {
      for (const bot of options.bots()) {
        try {
          if (!(await due(bot))) continue;
          // The chat may have begun a reply while its messages were read.
          if (replyingNow(chats, bot.id)) continue;
          void start(bot.id, "automatic")?.catch((error: unknown) => log(`bot ${bot.id}: its review failed: ${messageOf(error)}`));
        } catch (error) {
          log(`bot ${bot.id}: looking for a review failed: ${messageOf(error)}`);
        }
      }
    },
  };
}
