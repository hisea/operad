/**
 * Dreaming (ADR 0002 D12): once a night, at 03:30 in the computer's time zone,
 * a bot with the switch on looks at the memory it has written and proposes how
 * to tidy it, in a session apart from its chats (`bot-apart.ts`, shared with
 * the review). It never writes memory. A missed night is made up once. It
 * waits while a chat of the bot writes a reply or a review of it runs, does
 * nothing while a proposal of an earlier one waits for the person, and calls no
 * model when the memory did not change and no file is near its cap. The
 * person's own start skips that last test only. The bot's chat gets one line
 * when it proposed something or failed, and none otherwise.
 *
 * A night, or the person's start, counts as dealt with only when its run ends,
 * so a server that stopped in the middle runs it again.
 */

import {
  dreamingChatId,
  dreamingPrompt,
  dreamingWork,
  filesNearCap,
  latestNight,
  memoryChanged,
  memoryFingerprint,
  newestForReview,
  pendingProposals,
  readDreamingState,
  readKnowledgeBase,
  readMemoryCaps,
  wikiNotes,
  writeDreamingState,
  type Bot,
  type DreamingState,
} from "../bots/index.ts";
import { messageOf } from "../platform/support.ts";
import { messagesSince, openBotApart, replyingNow, unaskedLine, type ApartOutcome, type BotApartOptions } from "./bot-apart.ts";

export interface BotDreamingOptions extends BotApartOptions {
  /** Whether a review of the bot runs. */
  readonly reviewing: (bot: string) => boolean;
  /** The time zone of the night; the computer's own by default. */
  readonly zone?: string | undefined;
}

export interface BotDreaming {
  /**
   * The person starts Dreaming of a bot now: true when it started, or starts
   * once no reply of the bot is being written and no review of it runs; false
   * when it runs or waits already. Throws `DreamingRefused` while a proposal of
   * an earlier one waits for the person.
   */
  request(bot: string): boolean;
  /** Starts Dreaming of each bot that has it due; the server's tick calls it. */
  check(): void;
  /** The run of the bot that goes on now, for a caller that waits for its end. */
  running(bot: string): Promise<void> | undefined;
  /** Ends the runs that go on, which run again at the next start, and starts no more. */
  stop(): Promise<void>;
}

/** Why the person's start is refused, in words the person reads. */
export class DreamingRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DreamingRefused";
  }
}

/** The refusal of a start while proposals of an earlier Dreaming wait (ADR 0002 D2). */
export const DREAMING_WAITS_LINE = "Answer what Dreaming proposed before it runs again.";

/** The one line the bot's chat gets, or undefined after a quiet run (ADR 0002 D2). */
export function dreamingLine(outcome: ApartOutcome): string | undefined {
  if (outcome.failed !== undefined) return `Dreaming failed: ${outcome.failed.replace(/\.+$/u, "")}.`;
  if (outcome.proposed === 0) return undefined;
  return `Dreaming ended: ${outcome.proposed} ${outcome.proposed === 1 ? "proposal" : "proposals"}.`;
}

export function openBotDreaming(options: BotDreamingOptions): BotDreaming {
  const { store, chats, home, log } = options;
  const now = options.clock ?? Date.now;
  const apart = openBotApart(options);
  const runs = new Map<string, Promise<void>>();
  let stopped = false;
  /** The nights' runs waiting for their turn, each with the mark of that wait. */
  const waiting = new Map<string, symbol>();
  const unasked = unaskedLine(chats);

  const busy = (bot: string): boolean => options.reviewing(bot) || replyingNow(chats, bot);
  const proposalsWait = (bot: string): boolean => pendingProposals(store, bot).some((proposal) => proposal.dreaming === true);

  /** What a run read of the memory and the chats, kept once it has ended well. */
  type Read = Pick<DreamingState, "memory" | "marks">;

  const dream = async (bot: Bot): Promise<void> => {
    const startedAt = now();
    const night = latestNight(startedAt, options.zone);
    /** The night and the person's start are dealt with. */
    const settle = (read: Partial<Read>): void => {
      const state = readDreamingState(store, bot.id);
      writeDreamingState(store, bot.id, { ...state, ...read, requested: false, night: state.night === undefined ? undefined : night });
    };
    let outcome: ApartOutcome;
    let read: Partial<Read> = {};
    try {
      const state = readDreamingState(store, bot.id);
      if (proposalsWait(bot.id)) return settle({});
      // Asked before the expired lines go: their removal alone calls no model.
      const changed = state.requested === true || memoryChanged(bot, state);
      apart.removeExpired(bot);
      const caps = readMemoryCaps(home);
      if (!changed && filesNearCap(bot, caps).length === 0) return settle({ memory: memoryFingerprint(bot) });
      writeDreamingState(store, bot.id, { ...state, startedAt });
      const cannot = apart.cannotPropose(bot);
      if (cannot !== undefined) outcome = { proposed: 0, failed: cannot };
      else {
        await apart.ownChat(bot);
        const since = await messagesSince(chats, bot.id, state.marks);
        const work = dreamingWork(bot, {
          now: startedAt,
          caps,
          messages: newestForReview(since.messages),
          wiki: () => wikiNotes(readKnowledgeBase(home)).map((note) => note.path),
        });
        read = { memory: memoryFingerprint(bot), marks: since.marks };
        // A reply may have begun while the messages were read: it stays due, and the next look starts it.
        if (stopped || busy(bot.id)) return;
        outcome = await apart.run(bot, dreamingChatId(bot.id), dreamingPrompt(work), startedAt, (proposal) => proposal.dreaming === true);
      }
    } catch (error) {
      outcome = { proposed: 0, failed: messageOf(error) };
    }
    // The server stops: the store is closing, and the run is made up at the next start.
    if (stopped) return;
    settle(outcome.failed === undefined ? read : {});
    if (outcome.failed !== undefined) log(`bot ${bot.id}: its Dreaming failed: ${outcome.failed}`);
    const line = dreamingLine(outcome);
    // A bot removed meanwhile gets no chat again.
    if (line !== undefined && options.bots().some((one) => one.id === bot.id)) chats.note(await apart.ownChat(bot), line);
  };

  const begin = (bot: Bot): void => {
    const keep = (begun: Promise<void>): void => {
      const run: Promise<void> = begun
        .catch((error: unknown) => log(`bot ${bot.id}: its Dreaming failed: ${messageOf(error)}`))
        .finally(() => {
          // A night's that the person's start took the place of leaves that run where it is.
          if (runs.get(bot.id) !== run) return;
          runs.delete(bot.id);
          waiting.delete(bot.id);
        });
      runs.set(bot.id, run);
    };
    // One the person asked for starts now.
    if (readDreamingState(store, bot.id).requested === true) {
      waiting.delete(bot.id);
      return keep(dream(bot));
    }
    // A night's waits its turn, and stays due when the bot is busy by then.
    const turn = Symbol(bot.id);
    waiting.set(bot.id, turn);
    keep(
      unasked(async () => {
        if (waiting.get(bot.id) !== turn) return;
        waiting.delete(bot.id);
        if (!stopped && !busy(bot.id)) await dream(bot);
      }),
    );
  };

  /** Whether Dreaming of the bot is due; a switch just turned on, or off, is noted, so no night before it is made up. */
  const due = (bot: Bot, night: number): boolean => {
    const state = readDreamingState(store, bot.id);
    if (bot.dreaming !== true) {
      if (state.night !== undefined) writeDreamingState(store, bot.id, { ...state, night: undefined });
      return state.requested === true;
    }
    if (state.night === undefined) writeDreamingState(store, bot.id, { ...state, night });
    return state.requested === true || (state.night !== undefined && state.night < night);
  };

  return {
    request(id) {
      const bot = options.bots().find((one) => one.id === id);
      if (bot === undefined || stopped || (runs.has(id) && !waiting.has(id))) return false;
      if (proposalsWait(id)) throw new DreamingRefused(DREAMING_WAITS_LINE);
      const state = readDreamingState(store, id);
      if (state.requested === true) return false;
      writeDreamingState(store, id, { ...state, requested: true });
      if (!busy(id)) begin(bot);
      return true;
    },
    check() {
      if (stopped) return;
      const night = latestNight(now(), options.zone);
      for (const bot of options.bots()) {
        try {
          if (!runs.has(bot.id) && due(bot, night) && !busy(bot.id)) begin(bot);
        } catch (error) {
          log(`bot ${bot.id}: looking for its Dreaming failed: ${messageOf(error)}`);
        }
      }
    },
    running: (bot) => runs.get(bot),
    async stop() {
      stopped = true;
      await Promise.all([...runs.keys()].map((id) => chats.stop(dreamingChatId(id))));
    },
  };
}
