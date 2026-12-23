// The made chat as a server answers a read of it, for the measurements and the view tests: whole, or in the
// parts `limit` and `before` ask for.

import type { Chat } from "../src/api/operad-api";

export function partOf(chat: Chat, request: { readonly url: string }): { body: string; headers: Record<string, string> } {
  const query = new URL(request.url).searchParams;
  const before = query.get("before");
  const end = before === null ? chat.messages.length : chat.messages.findIndex((message) => message.id === before);
  const limit = Number(query.get("limit") ?? end);
  const from = Math.max(end - limit, 0);
  const read: Chat = { ...chat, messages: chat.messages.slice(from, end), ...(from > 0 ? { earlier: true } : {}) };
  return { body: JSON.stringify(read), headers: { "content-type": "application/json" } };
}
