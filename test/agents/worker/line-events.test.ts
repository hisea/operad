/** What each kind of a worker's line says, read without a worker or a session. */

import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "../../../src/agents/index.ts";
import { endOf, LineReader } from "../../../src/agents/worker/line-events.ts";

function read(lines: readonly unknown[], stopRequested = false): AgentEvent[] {
  const reader = new LineReader();
  return lines.flatMap((line) => reader.read(line, stopRequested));
}

const limit = { kind: "usage_limit", message: "used up", rateLimitType: null, resetsAt: 9, retry_after_secs: null, reported_at: null };

describe("a worker's lines", () => {
  const cases: readonly (readonly [string, readonly unknown[], readonly AgentEvent[]])[] = [
    ["what is not a line says nothing", [undefined, "text", [], {}, { type: 1 }], []],
    ["a kind not known, or of no use here, says nothing", [{ type: "new" }, { type: "log" }, { type: "blocked" }, { type: "tool_output" }, { type: "agent_settled" }], []],
    ["text comes as it is written", [{ type: "text_delta", text: "a" }, { type: "text_delta", text: "" }, { type: "text_delta", text: 1 }], [{ type: "text", text: "a" }]],
    ["a full text adds only what is new", [{ type: "text_delta", text: "ab" }, { type: "text_end", text: "abcd" }, { type: "text_end", text: "abcd" }], [{ type: "text", text: "ab" }, { type: "text", text: "cd" }]],
    ["a full text that differs is not said again", [{ type: "text_delta", text: "ab" }, { type: "text_end", text: "xy" }], [{ type: "text", text: "ab" }]],
    ["a full text alone is said whole, an empty one is not", [{ type: "text_end", text: "" }, { type: "text_end", text: "ab" }], [{ type: "text", text: "ab" }]],
    ["the next message starts anew", [{ type: "text_delta", text: "ab" }, { type: "message_end" }, { type: "text_end", text: "ab" }], [{ type: "text", text: "ab" }, { type: "text", text: "ab" }]],
    ["thinking that differs is not said again, and the next block is", [{ type: "thinking_delta", text: "a" }, { type: "thinking_end", text: "x" }, { type: "thinking_end", text: "b" }], [{ type: "thinking", text: "a" }, { type: "thinking", text: "b" }]],
    ["thinking says each block's text once, and a message end starts anew", [{ type: "thinking_delta", text: "first " }, { type: "thinking_end", text: "first block" }, { type: "thinking_end", text: "second block" }, { type: "thinking_delta", text: "third" }, { type: "message_end", role: "assistant" }, { type: "thinking_end", text: "fourth" }], [{ type: "thinking", text: "first " }, { type: "thinking", text: "block" }, { type: "thinking", text: "second block" }, { type: "thinking", text: "third" }, { type: "thinking", text: "fourth" }]],
    ["a new try", [{ type: "retry_start", attempt: 1, maxAttempts: 3, delayMs: 5, reason: "busy" }], [{ type: "retry-start", attempt: 1, maxAttempts: 3, delayMs: 5, reason: "busy" }]],
    ["a new try without a reason", [{ type: "retry_start", attempt: 1, maxAttempts: 3, delayMs: 5 }], [{ type: "retry-start", attempt: 1, maxAttempts: 3, delayMs: 5, reason: "the model request failed" }]],
    ["a new try without its numbers says nothing", [{ type: "retry_start", attempt: 1, maxAttempts: 3 }], []],
    ["the end of a try", [{ type: "retry_end", success: true }, { type: "retry_end" }], [{ type: "retry-end", success: true }, { type: "retry-end", success: false }]],
    ["a limit", [{ type: "rate_limit", status: "warning", rateLimitType: "week", resetsAt: 7 }], [{ type: "rate-limit", status: "warning", rateLimitType: "week", resetsAt: 7 }]],
    ["a limit with its status only, or without it", [{ type: "rate_limit", status: "ok" }, { type: "rate_limit" }], [{ type: "rate-limit", status: "ok", rateLimitType: null, resetsAt: null }]],
    ["a tool starts", [{ type: "tool_execution_start", toolCallId: "1", toolName: "bash", input: "date" }], [{ type: "tool-start", id: "1", name: "bash", summary: "date" }]],
    ["a tool without a name does not start", [{ type: "tool_execution_start", toolCallId: "1" }], []],
    ["a tool ends", [{ type: "tool_execution_end", toolCallId: "1", toolName: "bash", error: "not one", durationMs: 4 }], [{ type: "tool-end", id: "1", name: "bash", durationMs: 4 }]],
    ["a tool fails, with and without words", [{ type: "tool_execution_end", toolCallId: "1", isError: true, error: "no" }, { type: "tool_execution_end", toolCallId: "2", isError: true }, { type: "tool_execution_end" }], [{ type: "tool-end", id: "1", error: "no" }, { type: "tool-end", id: "2", error: "failed" }]],
    ["a message's tokens", [{ type: "message_end", usage: { input: 2, output_tokens: 3 } }], [{ type: "usage", usage: { inputTokens: 2, outputTokens: 3 } }]],
    ["the last message is said when nothing was", [{ type: "result", result: "done", finalMessage: "hi" }], [{ type: "text", text: "hi" }, { type: "end", reason: "done", sessionId: null, usage: {} }]],
    ["and not when something was", [{ type: "text_delta", text: "a" }, { type: "result", result: "done", finalMessage: "hi" }], [{ type: "text", text: "a" }, { type: "end", reason: "done", sessionId: null, usage: {} }]],
    ["a blank last message is not said", [{ type: "result", result: "done", finalMessage: " " }], [{ type: "end", reason: "done", sessionId: null, usage: {} }]],
    ["the session named before the end", [{ type: "session", sessionId: "s" }, { type: "session" }, { type: "result", result: "done" }], [{ type: "end", reason: "done", sessionId: "s", usage: {} }]],
    ["the session the result names", [{ type: "session", sessionId: "s" }, { type: "result", result: "done", sessionId: "t" }], [{ type: "end", reason: "done", sessionId: "t", usage: {} }]],
  ];
  test.each(cases)("%s", (_name, lines, events) => {
    expect(read(lines)).toEqual([...events]);
  });

  test("a stopped run ends cancelled with the tokens its messages counted", () => {
    const lines = [
      { type: "message_end", usage: { input: 2, output: 1 } },
      { type: "message_end", usage: { input: 3 } },
      { type: "result", result: "done", context: { used: 8 } },
    ];
    expect(read(lines, true).at(-1)).toEqual({
      type: "end",
      reason: "cancelled",
      sessionId: null,
      usage: { inputTokens: 5, outputTokens: 1, contextUsed: 8 },
    });
  });

  test("the reader knows whether the result came", () => {
    const reader = new LineReader();
    reader.read({ type: "text_delta", text: "a" }, false);
    expect(reader.resultSeen).toBe(false);
    reader.read({ type: "result" }, false);
    expect(reader.resultSeen).toBe(true);
  });
});

describe("the end a result line says", () => {
  const seen = { stopRequested: false, sessionId: "s", usage: { inputTokens: 5 } };
  const cases: readonly (readonly [string, Record<string, unknown>, Partial<typeof seen>, Partial<AgentEvent>])[] = [
    ["done keeps its own tokens", { result: "done", usage: { input: 9 } }, {}, { reason: "done", usage: { inputTokens: 9 } }],
    ["done without tokens has none", { result: "done" }, {}, { reason: "done", usage: {} }],
    ["cancelled without tokens has those counted before", { result: "cancelled", cost: { micros: 4 } }, {}, { reason: "cancelled", usage: { inputTokens: 5, costMicros: 4 } }],
    ["cancelled with tokens keeps its own", { result: "cancelled", usage: { output: 1 } }, {}, { reason: "cancelled", usage: { outputTokens: 1 } }],
    ["a word not known is a failure", { result: "odd", message: "no" }, {}, { reason: "failed", message: "no", usage: {} }],
    ["a failure that may pass", { result: "failed", retryable: true }, {}, { reason: "failed", retryable: true, usage: {} }],
    ["only a failure may be tried again", { result: "failed", retryable: true }, { stopRequested: true }, { reason: "cancelled", usage: { inputTokens: 5 } }],
    ["how to sign in", { result: "failed", signInCommand: "login" }, {}, { reason: "failed", signInCommand: "login", usage: {} }],
    ["an empty way to sign in is none", { result: "failed", signInCommand: "" }, {}, { reason: "failed", usage: {} }],
    ["a used-up limit", { result: "failed", modelError: { ...limit, rateLimitType: 3 } }, {}, { reason: "failed", modelError: { ...limit, kind: "usage_limit" }, usage: {} }],
    ["a shortened conversation", { result: "done", compaction: { reason: "manual", before: 10, after: 2 } }, {}, { reason: "done", compaction: { reason: "manual", before: 10, after: 2, flushed: false }, usage: {} }],
    ["a cost not known in full", { result: "done", cost: { micros: null, incomplete: true } }, {}, { reason: "done", usage: { costMicros: null, costIncomplete: true } }],
  ];
  test.each(cases)("%s", (_name, line, more, end) => {
    expect(endOf(line, { ...seen, ...more })).toEqual({ type: "end", sessionId: "s", ...end } as ReturnType<typeof endOf>);
  });
});
