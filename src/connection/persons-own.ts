/** Whose message it is. It imports nothing from this folder: the memory tools and the sessions apart from a chat both ask. */

import type { ChatMessage } from "../chats/index.ts";

/** A message of the person's own: sent in an app, or in Telegram by the person of the private chat; never "Save memory". */
export function isPersonsOwn(message: ChatMessage): boolean {
  if (message.role !== "person" || message.saveMemory === true) return false;
  const sender = message.sender;
  if (sender === undefined) return true;
  if (sender.type !== "person") return false;
  if (sender.telegram === undefined) return true;
  return sender.telegram.from !== undefined && sender.telegram.from === sender.telegram.chat;
}
