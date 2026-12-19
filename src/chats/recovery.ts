/**
 * Closes questions left open by an earlier process. The snapshot read does not
 * follow changes, so a home with many chats does not set up a store watch for
 * every one of them.
 */

import type { Fact, Store } from "../store/index.ts";
import { questionEndFactPayload, readChatFacts } from "./persistence.ts";
import { CHAT_OBJECT_TYPE, QUESTION_END_FACT, QUESTION_FACT } from "./types.ts";

function questionFactsByChat(facts: readonly Fact[]): Map<string, Fact[]> {
  const grouped = new Map<string, Fact[]>();
  for (const fact of facts) {
    if (fact.object?.type !== CHAT_OBJECT_TYPE) continue;
    if (fact.kind !== QUESTION_FACT && fact.kind !== QUESTION_END_FACT) continue;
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

/** Closes open questions now, from a snapshot that starts no watch. */
export function recoverOpenQuestionsNow(store: Store): void {
  const facts: Fact[] = [];
  const stop = store.watch(
    (fact) => {
      facts.push(fact);
    },
    { after: 0, follow: false },
  );
  stop();
  closeOpenQuestions(store, facts);
}

/**
 * Closes open questions after the current store listener returns, for a start
 * that happened inside one and could not see the snapshot at once.
 */
export async function recoverOpenQuestionsLater(store: Store): Promise<void> {
  const facts: Fact[] = [];
  for await (const fact of store.read()) facts.push(fact);
  closeOpenQuestions(store, facts);
}
