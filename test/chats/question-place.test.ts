import { describe, expect, test } from "bun:test";
import { MESSAGE_FACT, QUESTION_END_FACT, QUESTION_FACT } from "../../src/chats/index.ts";
import {
  messageFactPayload,
  questionEndFactPayload,
  questionFactPayload,
  readChatFacts,
} from "../../src/chats/persistence.ts";
import type { Fact } from "../../src/index.ts";

const object = { type: "chat", id: "c1" } as const;

function message(seq: number, id: string, role: "person" | "agent"): Fact {
  return {
    seq,
    time: seq,
    kind: MESSAGE_FACT,
    cause: "test",
    object,
    payload: messageFactPayload({ id, role, text: id, attachments: [] }),
  };
}

describe("the place of a question in a chat read from its facts", () => {
  test("a question stored without a place follows the message stored before it, and one with a place keeps it", () => {
    const facts: Fact[] = [
      message(1, "m1", "person"),
      { seq: 2, time: 2, kind: QUESTION_FACT, cause: "test", object, payload: questionFactPayload({ id: "old", prompt: "Old?" }) },
      { seq: 3, time: 3, kind: QUESTION_END_FACT, cause: "test", object, payload: questionEndFactPayload("old", "answered", { text: "yes" }) },
      message(4, "m2", "agent"),
      { seq: 5, time: 5, kind: QUESTION_FACT, cause: "test", object, payload: questionFactPayload({ id: "new", prompt: "New?" }, {}, "m2") },
      message(6, "m3", "person"),
      { seq: 7, time: 7, kind: QUESTION_END_FACT, cause: "test", object, payload: questionEndFactPayload("new", "answered", { text: "no" }) },
    ];
    const read = readChatFacts(facts);
    expect(read.answered.map((one) => [one.id, one.after])).toEqual([
      ["old", "m1"],
      ["new", "m2"],
    ]);
    // A question asked before any message follows none.
    const first = readChatFacts([
      { seq: 1, time: 1, kind: QUESTION_FACT, cause: "test", object, payload: questionFactPayload({ id: "q0", prompt: "First?" }) },
    ]);
    expect(first.pending[0]?.after).toBe("");
  });
});
