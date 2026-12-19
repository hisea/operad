import type { AgentUsage } from "../agents/adapter.ts";
import type { ChatContext, ChatMessage } from "./types.ts";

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
