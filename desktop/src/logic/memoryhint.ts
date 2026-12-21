// The card under a reply of a bot's chat whose context reached 75% or 90% (the
// phone's BotContext75 and BotContext90 boards): how much is used, the line
// that says why to save now, and Save memory. Pure; the view draws it.
import { OperadApiError, type Message } from "../api/operad-api";
import { WORDS } from "./words";

/** What the card under a reply shows. */
export interface MemoryCard {
  /** `Context used: 75%`. */
  readonly used: string;
  /** Why to save now: before the chat is compacted (75%), or that it will be soon (90%). */
  readonly line: string;
}

/**
 * The card under a reply that carries a memory hint, or undefined for a
 * message without one (or with a share below 75, which no server sends).
 */
export function memoryCard(message: Pick<Message, "memoryHint">): MemoryCard | undefined {
  const hint = message.memoryHint;
  if (hint === undefined || hint < 75) return undefined;
  return { used: WORDS.contextUsed(hint), line: hint >= 90 ? WORDS.memoryHintSoon : WORDS.memoryHintSave };
}

/** The line a refused Save memory shows: the server's refusal of a chat that is not a bot's in the words of the app, any other in the server's words. */
export function saveMemoryRefusal(error: unknown, serverLine: string): string {
  return error instanceof OperadApiError && error.status === 409 && error.message === "Only a bot's chat has a memory to save."
    ? WORDS.saveMemoryRefused
    : serverLine;
}
