/**
 * Closes questions left open by an earlier process. Only the question facts are
 * read, so the cost at start grows with the questions ever asked, not with
 * chats or messages.
 */

import type { Fact, Store } from "../store/index.ts";
import { questionEndFactPayload, readChatFacts } from "./persistence.ts";
import { CHAT_OBJECT_TYPE, QUESTION_END_FACT, QUESTION_FACT } from "./types.ts";

const QUESTION_KINDS = [QUESTION_FACT, QUESTION_END_FACT] as const;

function questionFactsByChat(facts: readonly Fact[]): Map<string, Fact[]> {
  const grouped = new Map<string, Fact[]>();
  for (const fact of facts) {
    if (fact.object?.type !== CHAT_OBJECT_TYPE) continue;
    const id = fact.object.id;
    const existing = grouped.get(id);
    if (existing === undefined) grouped.set(id, [fact]);
    else existing.push(fact);
  }
  return grouped;
}

function closeOpenQuestions(store: Store, facts: readonly Fact[]): void {
  for (const [chatId, chatFacts] of questionFactsByChat(facts)) {
    const pending = readChatFacts(chatFacts).pending;
    if (pending.length === 0) continue;
    store.append(
      pending.map((question) => ({
        kind: QUESTION_END_FACT,
        payload: questionEndFactPayload(question.id, "closed"),
        cause: "chats:question-closed",
        object: { type: CHAT_OBJECT_TYPE, id: chatId },
      })),
    );
  }
}

/** Closes open questions now, from one read of only the question facts. */
export function recoverOpenQuestions(store: Store): void {
  closeOpenQuestions(store, store.readSync({ kinds: QUESTION_KINDS }));
}
