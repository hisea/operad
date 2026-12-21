import type { AgentUsage } from "../agents/adapter.ts";
import type { ChatContext, ChatMessage, MemoryHint } from "./types.ts";

/**
 * The context a reply left behind, from what its agent reported: the later
 * report wins field by field. Both numbers must be known and the window above
 * zero, or there is no context at all. Never a guess, never zero by default.
 */
export function contextOfUsage(...reports: readonly (AgentUsage | undefined)[]): ChatContext | undefined {
  let used: number | undefined;
  let window: number | undefined;
  for (const report of reports) {
    if (report === undefined) continue;
    used = report.contextUsed ?? used;
    window = report.contextWindow ?? window;
  }
  if (used === undefined || window === undefined) return undefined;
  if (!Number.isFinite(used) || !Number.isFinite(window) || used < 0 || window <= 0) return undefined;
  return { used: Math.round(used), window: Math.round(window) };
}

/**
 * The context a chat shows: that of its latest agent reply. A reply of a new
 * session has its own numbers or none, so an older session's never carry over.
 */
export function chatContext(messages: readonly ChatMessage[]): ChatContext | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "agent") return message.context;
  }
  return undefined;
}

/** The agent replies of one session, oldest first. */
function repliesOf(messages: readonly ChatMessage[], sessionId: string | undefined): readonly ChatMessage[] {
  if (sessionId === undefined) return [];
  return messages.filter((message) => message.role === "agent" && message.sessionId === sessionId);
}

/** Whether the latest reply of a chat was in this session and its context was compacted then. */
export function compactedLast(messages: readonly ChatMessage[], sessionId: string): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "agent") return message.sessionId === sessionId && message.compacted === true;
  }
  return false;
}

/** Whether a reply's context is smaller than that of the latest earlier reply of its session that has one. */
export function contextDropped(
  messages: readonly ChatMessage[],
  sessionId: string | undefined,
  context: ChatContext | undefined,
): boolean {
  if (context === undefined) return false;
  const earlier = repliesOf(messages, sessionId).filter((message) => message.context !== undefined).at(-1);
  // A compacted reply may name the context from before its compaction: the next one is not compared with it.
  if (earlier?.compacted === true) return false;
  return earlier?.context !== undefined && context.used < earlier.context.used;
}

/**
 * The hint a bot's reply carries, that memory can be saved now: 90 the first
 * time its session reaches 90% of the window, 75 the first time it reaches
 * 75% (and not 90% yet). Once each per session.
 */
export function memoryHintFor(
  messages: readonly ChatMessage[],
  sessionId: string | undefined,
  context: ChatContext | undefined,
): MemoryHint | undefined {
  if (context === undefined || context.window <= 0) return undefined;
  const share = context.used / context.window;
  const given = new Set(repliesOf(messages, sessionId).map((message) => message.memoryHint));
  if (share >= 0.9) return given.has(90) ? undefined : 90;
  if (share >= 0.75) return given.has(75) || given.has(90) ? undefined : 75;
  return undefined;
}
