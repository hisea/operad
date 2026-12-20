// What of a fact is masked: the texts from outside, in the fields each kind has them in, and nothing the module owns.

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { maskedFactPayload, openChats, openStore, SecretMask } from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { MESSAGE_FACT, QUESTION_END_FACT, QUESTION_FACT, WAITING_END_FACT, WAITING_FACT } from "../../src/chats/types.ts";
import type { NewFact } from "../../src/store/index.ts";

afterAll(cleanupTempRoots);

// Values that are words of the facts themselves.
const WORDS = ["reason", "answered", "choices", "prompt", "failed", "message", "person", "agent", "items"];

function masking(values: readonly string[]) {
  const mask = new SecretMask();
  mask.begin("test", values);
  return (fact: NewFact): NewFact => maskedFactPayload(fact, (text) => mask.text(text));
}

const object = { type: "chat", id: "bot-ada" };

describe("a secret that is a word the module uses itself", () => {
  const mask = masking(WORDS);

  test("changes no key, id, enum or number of a message, and masks its texts", () => {
    const fact: NewFact = {
      kind: MESSAGE_FACT,
      payload: {
        id: "m1",
        role: "agent",
        text: "it said answered and reason",
        sender: { type: "person" },
        failed: true,
        failureReason: "failed",
        failureMessage: "no message: prompt",
        tookMs: 12,
        attachments: [{ path: "a/b", name: "choices", type: "text", size: 3, caption: "items here" }],
        items: [
          { kind: "text", text: "the agent answered" },
          { kind: "tool", name: "reason", summary: "ran prompt", result: "failed", error: "choices broke" },
        ],
      },
      cause: "test",
      object,
    };
    expect(mask(fact).payload).toEqual({
      id: "m1",
      role: "agent",
      text: "it said *** and ***",
      sender: { type: "person" },
      failed: true,
      failureReason: "failed",
      failureMessage: "no ***: ***",
      tookMs: 12,
      attachments: [{ path: "a/b", name: "choices", type: "text", size: 3, caption: "*** here" }],
      items: [
        { kind: "text", text: "the *** ***" },
        { kind: "tool", name: "reason", summary: "ran ***", result: "failed", error: "*** broke" },
      ],
    });
  });

  test("changes no key of a question, and masks its prompt, choices and details", () => {
    const fact: NewFact = {
      kind: QUESTION_FACT,
      payload: {
        id: "q1",
        prompt: "the prompt says reason",
        choices: [{ label: "answered", description: "reason why" }],
        details: [{ label: "choices", value: "person" }],
        multiple: false,
        freeText: true,
      },
      cause: "test",
      object,
    };
    expect(mask(fact).payload).toEqual({
      id: "q1",
      prompt: "the *** says ***",
      choices: [{ label: "***", description: "*** why" }],
      details: [{ label: "***", value: "***" }],
      multiple: false,
      freeText: true,
    });
  });

  test("keeps the reason and id that end a question, and masks the answer", () => {
    const fact: NewFact = {
      kind: QUESTION_END_FACT,
      payload: { id: "q1", reason: "answered", relayedBy: "person", answer: { choices: ["Apply", "reason"], text: "because answered" } },
      cause: "test",
      object,
    };
    expect(mask(fact).payload).toEqual({
      id: "q1",
      reason: "answered",
      relayedBy: "person",
      answer: { choices: ["Apply", "***"], text: "because ***" },
    });
  });

  test("leaves the end of a waiting message and any other kind of fact as it is", () => {
    for (const fact of [
      { kind: WAITING_END_FACT, payload: { id: "m1", reason: "sent" }, cause: "test", object },
      { kind: "something.else", payload: { text: "reason" }, cause: "test", object },
    ] satisfies NewFact[]) {
      expect(mask(fact)).toBe(fact);
    }
  });

  test("masks the text of a waiting message", () => {
    const fact: NewFact = { kind: WAITING_FACT, payload: { id: "m1", role: "person", text: "say reason", attachments: [] }, cause: "test", object };
    expect(mask(fact).payload).toEqual({ id: "m1", role: "person", text: "say ***", attachments: [] });
  });
});

describe("in a chat whose secrets are words of the facts", () => {
  test("every message keeps its role and the chat reads back, with only its text masked", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite"), clock: () => 1_000 });
    const adapter = new AwaitedAdapter("fake");
    const mask = new SecretMask();
    mask.begin("test", ["person", "agent", "answered", "role"]);
    let sequence = 0;
    const chats = openChats({ store, adapters: [adapter], mask, clock: () => 1_000, newId: () => "c1", newMessageId: () => `m${(sequence += 1)}` });
    chats.open({ agent: "fake", folder: "/work" });
    const sending = chats.sendMessage("c1", { text: "the person says role" });
    const session = await adapter.session();
    session.text("the agent answered");
    session.end("done", { sessionId: "s1" });
    await sending;
    const chat = await chats.get("c1");
    expect(chat?.messages.map((message) => [message.role, message.text])).toEqual([
      ["person", "the *** says ***"],
      ["agent", "the *** ***"],
    ]);
    store.close();
  });
});
