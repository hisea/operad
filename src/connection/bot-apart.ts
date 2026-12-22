/**
 * What a bot's review and its Dreaming share (ADR 0002 D12): a session of the
 * bot apart from its chats, in a chat of its own that no app lists, with only
 * the tools that search its chats and memory and propose a memory change. Its
 * proposals are asked in the bot's own chat. Here are the messages of the bot's
 * chats since a mark, the removal of the lines that ended on a day before
 * today, and one run of such a session.
 */

import { agentCapabilities } from "../agents/index.ts";
import {
  botAccessProfile,
  botChatInput,
  botOfChat,
  keepMemorySafe,
  listProposals,
  removeExpiredLines,
  type Bot,
  type BotProposal,
  type NewMessages,
  type ReviewedMessage,
} from "../bots/index.ts";
import { CHAT_OBJECT_TYPE, isPersonsOwn, type ChatMessage, type Chats } from "../chats/index.ts";
import { unansweredMessages } from "../chats/persistence.ts";
import type { Store } from "../store/index.ts";

export interface BotApartOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly home: string;
  /** The bots now. */
  readonly bots: () => readonly Bot[];
  readonly log: (line: string) => void;
  readonly clock?: (() => number) | undefined;
  /** Told of the memory files changed here without a session, so the check after a round takes them as accepted. */
  readonly memoryWritten?: ((bot: string, paths: readonly string[]) => void) | undefined;
  /** Whether a session of the agent can take operad's tools, without which it cannot propose; the agent's capabilities by default. */
  readonly canPropose?: ((agent: string) => boolean) | undefined;
}

// --- the messages since a mark -------------------------------------------------

/** A message such a session reads: the person's and the bot's, not the server's own lines nor Save memory. */
function reviewed(message: ChatMessage): boolean {
  if (message.role === "note" || message.saveMemory === true) return false;
  return message.sender?.type !== "server";
}

export interface Since {
  readonly messages: readonly ReviewedMessage[];
  readonly fresh: NewMessages;
  /** Each chat's last sequence number now. */
  readonly marks: Readonly<Record<string, number>>;
}

/** The bot's own chat and the chats beside it. */
export function chatsOf(chats: Chats, bot: string): readonly string[] {
  const own = `bot-${bot}`;
  return chats.ids().filter((id) => id === own || (id.startsWith(`${own}.`) && botOfChat(id) === bot));
}

/** Whether a chat of the bot writes a reply now. */
export function replyingNow(chats: Chats, bot: string): boolean {
  return chatsOf(chats, bot).some((chat) => chats.replying(chat));
}

/** The messages of the bot's chats after the marks, by chat the sequence number of the last message read. */
export async function messagesSince(chats: Chats, bot: string, given: Readonly<Record<string, number>>): Promise<Since> {
  const found: ReviewedMessage[] = [];
  const marks: Record<string, number> = { ...given };
  let person = 0;
  let oldestPerson: number | undefined;
  for (const chat of chatsOf(chats, bot)) {
    const mark = given[chat] ?? 0;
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

// --- a session apart -----------------------------------------------------------

/** What one session came to. */
export interface ApartOutcome {
  /** The memory changes it proposed. */
  readonly proposed: number;
  /** Why it failed, when it did. */
  readonly failed?: string | undefined;
}

export interface BotApart {
  /** The bot's own chat, opened when it has none yet: the proposals are asked there. */
  ownChat(bot: Bot): Promise<string>;
  /** Puts damaged memory files back, then removes the lines whose day has passed, without a model; how many lines went. */
  removeExpired(bot: Bot): number;
  /** Why no session of the bot can propose, or undefined when one can. */
  cannotPropose(bot: Bot): string | undefined;
  /**
   * Runs one new session in `chat` with the prompt and waits for its end.
   * `mine` tells its proposals from others made since `startedAt`.
   */
  run(bot: Bot, chat: string, prompt: string, startedAt: number, mine: (proposal: BotProposal) => boolean): Promise<ApartOutcome>;
}

type OneAtATime = <T>(run: () => Promise<T>) => Promise<T>;

// By the chats of a server, which its reviews and its Dreaming share.
const LINES = new WeakMap<Chats, OneAtATime>();

// Where what nobody asked for runs: one session at a time on a server, in the order it came.
export function unaskedLine(chats: Chats): OneAtATime {
  let line = LINES.get(chats);
  if (line === undefined) {
    let last: Promise<unknown> = Promise.resolve();
    line = <T>(run: () => Promise<T>): Promise<T> => {
      const next = last.then(run);
      last = next.catch(() => undefined);
      return next;
    };
    LINES.set(chats, line);
  }
  return line;
}

export function openBotApart(options: BotApartOptions): BotApart {
  const { store, chats, home, log } = options;
  const clock = { clock: options.clock ?? Date.now };
  const canPropose = options.canPropose ?? ((agent: string) => agentCapabilities(agent).mcp);

  /** The session's own chat, opened or brought in line with the bot. */
  const prepared = async (bot: Bot, id: string): Promise<void> => {
    const input = {
      agent: bot.agent,
      folder: bot.folder,
      access: botAccessProfile(bot, true, home, options.bots()),
      ...(bot.model === undefined ? {} : { model: bot.model }),
    };
    let known = await chats.get(id);
    if (known !== undefined && unansweredMessages(known.messages).length > 0) {
      // A server killed in the middle left the prompt of that run unanswered: it is not sent again with this one.
      store.purge([{ type: CHAT_OBJECT_TYPE, id }], "bots:apart-cut-short");
      chats.forget(id);
      known = undefined;
    }
    if (known === undefined) chats.open({ id, ...input });
    else chats.configure(id, input);
  };

  return {
    async ownChat(bot) {
      const id = `bot-${bot.id}`;
      if ((await chats.get(id)) === undefined) chats.open({ id, ...botChatInput(bot, home, options.bots()) });
      return id;
    },
    removeExpired(bot) {
      keepMemorySafe(home, bot, log, clock);
      const removed = removeExpiredLines(home, bot, clock);
      if (removed.length > 0) options.memoryWritten?.(bot.id, removed.map((file) => file.path));
      return removed.reduce((sum, file) => sum + file.lines.length, 0);
    },
    cannotPropose: (bot) => (canPropose(bot.agent) ? undefined : `${bot.agent} cannot take operad's tools, so it cannot propose`),
    async run(bot, chat, prompt, startedAt, mine) {
      await prepared(bot, chat);
      // The server's own message, not the person's: its round takes a place under the limit of sessions.
      await chats.sendMessage(chat, { text: prompt, newSession: true }, { sender: { type: "server" } });
      const reply = (await chats.messages(chat)).at(-1);
      const proposed = listProposals(store, { bot: bot.id, kind: "memory" }).filter((proposal) => mine(proposal) && proposal.createdAt >= startedAt).length;
      if (reply?.role === "agent" && reply.failed === true) {
        return { proposed, failed: reply.failureMessage ?? reply.failureReason ?? "the session failed" };
      }
      return { proposed };
    },
  };
}
