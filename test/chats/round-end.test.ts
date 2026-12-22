/** What a round stores at its end, one case a branch: no store, no chat and no agent. */

import { describe, expect, test } from "bun:test";
import { MessageItemBuilder } from "../../src/chats/items.ts";
import { brokenReply, replyOf, type RoundEnded, type UnstoredReply } from "../../src/chats/round-end.ts";
import { Heard } from "../../src/chats/round-events.ts";
import type { ChatMessage } from "../../src/chats/types.ts";
import type { AgentEvent } from "../../src/agents/index.ts";

const PLAIN: UnstoredReply = { id: "r", role: "agent", text: "hi", attachments: [], replyTo: ["p"] };

function ended(more: Partial<RoundEnded> = {}): RoundEnded {
  return {
    id: "r",
    replyTo: ["p"],
    text: "hi",
    end: { reason: "done" },
    startedAt: 100,
    built: { items: [], omitted: 0 },
    messages: [],
    keepsMemory: false,
    ...more,
  };
}

/** An earlier reply of session `s` that left this much of a window of 100. */
function earlier(used: number, more: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: `a${used}`,
    role: "agent",
    text: "x",
    attachments: [],
    sessionId: "s",
    context: { used, window: 100 },
    time: 1,
    seq: 1,
    ...more,
  };
}

const at = (contextUsed: number) => ({ contextUsed, contextWindow: 100 });

describe("the reply a round stores", () => {
  const cases: readonly (readonly [string, Partial<RoundEnded>, Partial<UnstoredReply>])[] = [
    ["one that ended well and said nothing more", {}, {}],
    ["the session it ended in", { end: { reason: "done", sessionId: "s" } }, { sessionId: "s" }],
    ["one that ended well may move to another session", { askedSession: "s", end: { reason: "done", sessionId: "t" } }, { sessionId: "t" }],
    [
      "a failed one keeps the session it asked for",
      { askedSession: "s", end: { reason: "failed", sessionId: "t" } },
      { sessionId: "s", failed: true, failureReason: "failed" },
    ],
    [
      "a failed one that named none leaves none",
      { askedSession: "s", end: { reason: "failed" } },
      { failed: true, failureReason: "failed" },
    ],
    [
      "a failed new session keeps its own",
      { end: { reason: "wall", sessionId: "t" } },
      { sessionId: "t", failed: true, failureReason: "wall" },
    ],
    [
      "why it failed, and that trying again may help",
      { end: { reason: "failed", message: "no network", retryable: true } },
      { failed: true, failureReason: "failed", failureMessage: "no network", retryable: true },
    ],
    ["a stopped one is a failed one", { end: { reason: "cancelled" } }, { failed: true, failureReason: "cancelled" }],
    ["a message with a good end is not kept", { end: { reason: "done", message: "x", retryable: true } }, {}],
    ["the time to its last piece", { lastPiece: 350 }, { tookMs: 250 }],
    ["never less than none", { lastPiece: 50 }, { tookMs: 0 }],
    ["the tokens in and out", { end: { reason: "done", usage: { inputTokens: 3, outputTokens: 4 } } }, { tokens: 7 }],
    ["no tokens when all are zero", { end: { reason: "done", usage: { inputTokens: 0 } } }, {}],
    ["the tokens reported on the way are not the turn's", { usage: { inputTokens: 9 } }, {}],
    [
      "the context at the end wins over the one on the way",
      { usage: at(10), end: { reason: "done", usage: at(20) } },
      { context: { used: 20, window: 100 } },
    ],
    ["the one on the way when the end has none", { usage: at(10) }, { context: { used: 10, window: 100 } }],
    [
      "its steps, and how many were left out",
      { built: { items: [{ kind: "text", text: "hi" }], omitted: 2 } },
      { items: [{ kind: "text", text: "hi" }], itemsOmitted: 2 },
    ],
  ];
  test.each(cases)("%s", (_name, more, expected) => {
    const reply = replyOf(ended(more));
    expect(reply).toEqual({ ...PLAIN, ...expected });
    // An absent field is absent, not undefined: the reply is stored as it is.
    expect(Object.values(reply)).not.toContain(undefined);
  });
});

describe("what a bot's reply says of its context", () => {
  const bot = (used: number, more: Partial<RoundEnded> = {}): RoundEnded =>
    ended({ keepsMemory: true, askedSession: "s", usage: at(used), end: { reason: "done", sessionId: "s" }, ...more });
  const cases: readonly (readonly [string, RoundEnded, Pick<UnstoredReply, "compacted" | "memoryHint">])[] = [
    ["nothing with room left", bot(50), {}],
    ["a hint at 75%", bot(75), { memoryHint: 75 }],
    ["a hint at 90%", bot(90), { memoryHint: 90 }],
    ["once a session", bot(80, { messages: [earlier(76, { memoryHint: 75 })] }), {}],
    ["no hint on a failed reply", bot(90, { end: { reason: "failed", sessionId: "s" } }), {}],
    ["no hint in a chat that keeps no memory", bot(90, { keepsMemory: false }), {}],
    ["compacted when the agent says so, with no hint", bot(90, { end: { reason: "done", sessionId: "s", compacted: true } }), { compacted: true }],
    ["compacted when the context became smaller", bot(40, { messages: [earlier(60)] }), { compacted: true }],
    ["compared in the asked session when the end named none", bot(40, { messages: [earlier(60)], end: { reason: "failed" } }), { compacted: true }],
    ["not compared with another session", bot(40, { messages: [earlier(60, { sessionId: "other" })] }), {}],
    [
      "never compacted in a chat that keeps no memory",
      bot(40, { keepsMemory: false, messages: [earlier(60)], end: { reason: "done", sessionId: "s", compacted: true } }),
      {},
    ],
  ];
  test.each(cases)("%s", (_name, round, expected) => {
    const { compacted, memoryHint } = replyOf(round);
    expect({ compacted, memoryHint }).toEqual({ compacted: undefined, memoryHint: undefined, ...expected });
  });
});

describe("the reply of a round that broke", () => {
  test("holds the error and the steps there were, and no text", () => {
    const built = { items: [{ kind: "text" as const, text: "half" }], omitted: 1 };
    expect(brokenReply("r", ["p"], new Error("broke"), built)).toEqual({
      ...PLAIN,
      text: "",
      failed: true,
      failureReason: "failed",
      failureMessage: "broke",
      items: built.items,
      itemsOmitted: 1,
    });
  });

  test("leaves out an empty error and steps that never were", () => {
    expect(brokenReply("r", ["p"], new Error(""))).toEqual({ ...PLAIN, text: "", failed: true, failureReason: "failed" });
  });
});

describe("what is heard of a session", () => {
  function hear(events: readonly AgentEvent[]) {
    const pushed: string[] = [];
    let now = 0;
    const heard = new Heard({
      clock: () => (now += 1),
      items: (length) => new MessageItemBuilder({ profile: {}, cwd: "/work", at: length }),
      push: (piece) => pushed.push(piece),
      mask: (text) => text.replaceAll("SECRET", "***"),
    });
    for (const event of events) heard.take(event);
    return { heard, pushed };
  }
  const say = (text: string): AgentEvent => ({ type: "text", text });
  const call: readonly AgentEvent[] = [
    { type: "tool-start", id: "t", name: "Read", summary: "Read a" },
    { type: "tool-end", id: "t" },
  ];

  const cases: readonly (readonly [string, readonly AgentEvent[], readonly string[]])[] = [
    ["pieces are joined as they are", [say("a"), say("b")], ["a", "b"]],
    ["an empty piece is nothing", [say(""), say("b")], ["b"]],
    ["text after a tool is a paragraph of its own", [say("a"), ...call, say("b"), say("c")], ["a", "\n\nb", "c"]],
    ["not when nothing was said before the tool", [...call, say("b")], ["b"]],
    ["not when the text before already ended one", [say("a\n\n"), ...call, say("b")], ["a\n\n", "b"]],
    ["not when the text after begins one", [say("a"), ...call, say("\n\nb")], ["a", "\n\nb"]],
  ];
  test.each(cases)("%s", (_name, events, pieces) => {
    const { heard, pushed } = hear(events);
    expect(pushed).toEqual([...pieces]);
    expect(heard.text).toBe(pieces.join(""));
  });

  test("the end is kept without a secret, and the last piece's time stays that of the text", () => {
    const { heard } = hear([
      say("a"),
      { type: "usage", usage: { inputTokens: 1 } },
      { type: "usage", usage: { inputTokens: 2 } },
      { type: "end", reason: "failed", sessionId: null, message: "bad SECRET", retryable: true },
    ]);
    expect(heard.usage).toEqual({ inputTokens: 2 });
    expect(heard.end).toEqual({ reason: "failed", message: "bad ***", retryable: true, compacted: false });
    expect(heard.lastPiece).toBe(1);
  });

  test("a session that says nothing has its end as the last piece", () => {
    const { heard } = hear([{ type: "end", reason: "done", compaction: { reason: "manual", before: 9, flushed: false } }]);
    expect(heard.lastPiece).toBe(1);
    expect(heard.end?.compacted).toBe(true);
  });
});
