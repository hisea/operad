/**
 * What the end of a round stores: the agent's reply, from what was heard of
 * its session. Plain functions: nothing here reads or writes the store.
 */

import type { AgentUsage } from "../agents/index.ts";
import { messageOf } from "../platform/support.ts";
import { contextDropped, contextOfUsage, memoryHintFor } from "./context.ts";
import type { BuiltItems } from "./items.ts";
import type { RoundEnd } from "./round-events.ts";
import type { ChatMessage } from "./types.ts";

/** An agent's reply before it is stored: the store gives it its time and place. */
export type UnstoredReply = Omit<ChatMessage, "time" | "seq">;

/** What a reply is made from. */
export interface RoundEnded {
  readonly id: string;
  /** The messages it answers. */
  readonly replyTo: readonly string[];
  /** The agent's text, without a secret value. */
  readonly text: string;
  readonly end: RoundEnd;
  /** The session the round asked to go on in; undefined when it started a new one. */
  readonly askedSession?: string | undefined;
  /** What the agent last reported while it ran. */
  readonly usage?: AgentUsage | undefined;
  /** When the turn started and the last piece of its text came. */
  readonly startedAt: number;
  readonly lastPiece?: number | undefined;
  readonly built: BuiltItems;
  /** The chat's messages when the round began. */
  readonly messages: readonly ChatMessage[];
  /** The chat is a bot's, which keeps its memory across a compaction. */
  readonly keepsMemory: boolean;
}

/**
 * The tokens a reply used: the input and output tokens its agent reported for
 * the turn. None reported (or all zero) is no number, never a guess.
 */
function tokensOf(usage: AgentUsage | undefined): number | undefined {
  if (usage === undefined) return undefined;
  const total = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  return total > 0 ? total : undefined;
}

function stepsOf(built: BuiltItems): Pick<ChatMessage, "items" | "itemsOmitted"> {
  return {
    ...(built.items.length === 0 ? {} : { items: built.items }),
    ...(built.omitted === 0 ? {} : { itemsOmitted: built.omitted }),
  };
}

function failureOf(end: RoundEnd): Partial<UnstoredReply> {
  if (end.reason === "done") return {};
  return {
    failed: true,
    failureReason: end.reason,
    ...(end.message === undefined ? {} : { failureMessage: end.message }),
    ...(end.retryable === true ? { retryable: true } : {}),
  };
}

/** What a bot's reply says of its context: that it was compacted, or a hint that memory can be saved now. */
function memoryMarks(
  round: RoundEnded,
  sessionId: string | undefined,
  context: ChatMessage["context"],
): Pick<ChatMessage, "compacted" | "memoryHint"> {
  if (!round.keepsMemory) return {};
  const { messages, end } = round;
  // Compacted when the agent says so, or when the context is smaller than the last reply's in the same session.
  if (end.compacted === true || contextDropped(messages, sessionId, context)) return { compacted: true };
  const memoryHint = end.reason === "done" ? memoryHintFor(messages, sessionId, context) : undefined;
  return memoryHint === undefined ? {} : { memoryHint };
}

/** The reply a round stores. */
export function replyOf(round: RoundEnded): UnstoredReply {
  const { end, askedSession, startedAt, lastPiece } = round;
  // A failed round never moves the chat to another session than the one it asked for.
  const stays = end.reason !== "done" && askedSession !== undefined && end.sessionId !== undefined;
  const sessionId = stays ? askedSession : end.sessionId;
  const tokens = tokensOf(end.usage);
  const context = contextOfUsage(round.usage, end.usage);
  return {
    id: round.id,
    role: "agent",
    text: round.text,
    attachments: [],
    replyTo: round.replyTo,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...failureOf(end),
    ...(lastPiece === undefined ? {} : { tookMs: Math.max(0, lastPiece - startedAt) }),
    ...(tokens === undefined ? {} : { tokens }),
    ...(context === undefined ? {} : { context }),
    ...stepsOf(round.built),
    ...memoryMarks(round, sessionId ?? askedSession, context),
  };
}

/** The reply of a round that broke before it had one: no text, the error, and the steps there were. */
export function brokenReply(
  id: string,
  replyTo: readonly string[],
  error: unknown,
  built?: BuiltItems | undefined,
): UnstoredReply {
  const detail = messageOf(error);
  return {
    id,
    role: "agent",
    text: "",
    attachments: [],
    replyTo,
    failed: true,
    failureReason: "failed",
    ...(detail.length === 0 ? {} : { failureMessage: detail }),
    ...(built === undefined ? {} : stepsOf(built)),
  };
}
