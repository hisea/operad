/** How a run of any ACP agent ends, one table row for each way. */

import { describe, expect, test } from "bun:test";
import type { AcpEnd } from "../../../src/agents/acp/acp.ts";
import {
  acpEndOf,
  acpSessionIdOf,
  acpStageMessage,
  acpUsageOf,
  type AcpEndMapping,
  type AcpEndRules,
  type AcpRunResult,
} from "../../../src/agents/acp/end.ts";

const RULES: AcpEndRules = {
  agent: "stand-in",
  resumeSession: "asked",
  signIn: { command: "stand-in login", said: (message) => message.includes("signed out") },
  usage: (end, context) => acpUsageOf(end.usage, context),
};

function stopped(stopReason: string, sessionId = "opened"): AcpEnd {
  return { kind: "stopped", stopReason, usage: { inputTokens: 3 }, meta: null, sessionId };
}

type ErrorEnd = Extract<AcpEnd, { kind: "error" }>;

function failed(stage: ErrorEnd["stage"], message: string, extra: Partial<ErrorEnd> = {}): ErrorEnd {
  return { kind: "error", stage, error: { code: -32000, message }, sessionId: "opened", ...extra };
}

function run(end: AcpEnd | undefined, extra: Partial<AcpRunResult> = {}): AcpRunResult {
  return {
    end,
    exit: { code: 0, signal: null, stderrTail: "" },
    text: "",
    context: undefined,
    stopRequested: false,
    ...extra,
  };
}

const USAGE = { inputTokens: 3, costMicros: null };

describe("the end of a run", () => {
  const cases: readonly (readonly [string, Partial<AcpEndRules>, AcpRunResult, AcpEndMapping])[] = [
    [
      "an end_turn is done",
      {},
      run(stopped("end_turn")),
      { reason: "done", sessionId: "opened", usage: USAGE },
    ],
    [
      "a turn the agent cancelled itself is cancelled, with its usage",
      {},
      run(stopped("cancelled")),
      { reason: "cancelled", sessionId: "opened", usage: USAGE },
    ],
    [
      "any other stop reason fails and is named",
      {},
      run(stopped("max_tokens")),
      { reason: "failed", sessionId: "opened", usage: USAGE, message: "stand-in stopped with max_tokens" },
    ],
    [
      "the agent's own reason to fail is asked before an end_turn is done",
      { failed: (_end, text) => (text === "" ? { message: "no word", retryable: true } : undefined) },
      run(stopped("end_turn")),
      { reason: "failed", sessionId: "opened", usage: USAGE, message: "no word", retryable: true },
    ],
    [
      "the agent's own reason to fail sees the text",
      { failed: (_end, text) => (text === "" ? { message: "no word" } : undefined) },
      run(stopped("end_turn"), { text: "a word" }),
      { reason: "done", sessionId: "opened", usage: USAGE },
    ],
    [
      "the usage is given the last context",
      {},
      run(stopped("end_turn"), { context: { used: 5, window: 9 } }),
      { reason: "done", sessionId: "opened", usage: { ...USAGE, contextUsed: 5, contextWindow: 9 } },
    ],
    [
      "a run a person stopped is cancelled, whatever its agent said",
      {},
      run(failed("prompt", "ECONNRESET"), { stopRequested: true }),
      { reason: "cancelled", sessionId: "opened" },
    ],
    [
      "a run stopped before a session was opened names the one it was asked to go on in",
      {},
      run(undefined, { stopRequested: true }),
      { reason: "cancelled", sessionId: "asked" },
    ],
    [
      "a failed stage fails with its message",
      {},
      run(failed("prompt", "no")),
      { reason: "failed", sessionId: "opened", message: "stand-in failed while answering: no" },
    ],
    [
      "a failed stage that passes is retryable",
      {},
      run(failed("prompt", "ECONNRESET")),
      { reason: "failed", sessionId: "opened", message: "stand-in failed while answering: ECONNRESET", retryable: true },
    ],
    [
      "the agent's words decide that, not the session the message names",
      { resumeSession: "529 overloaded" },
      run(failed("session", "no", { sessionId: null })),
      {
        reason: "failed",
        sessionId: "529 overloaded",
        message: "stand-in did not continue the session 529 overloaded: no",
      },
    ],
    [
      "a person who is signed out is told how to sign in, and it is not retryable",
      {},
      run(failed("session", "signed out: connection error")),
      {
        reason: "failed",
        sessionId: "opened",
        message: "stand-in did not continue the session asked: signed out: connection error",
        signInCommand: "stand-in login",
      },
    ],
    [
      "an agent with no sign-in of its own names none",
      { signIn: undefined },
      run(failed("prompt", "signed out")),
      { reason: "failed", sessionId: "opened", message: "stand-in failed while answering: signed out" },
    ],
    [
      "a process that ended first fails with its code and its last words",
      {},
      run(undefined, { exit: { code: 3, signal: null, stderrTail: " a panic \n" } }),
      { reason: "failed", sessionId: "asked", message: "stand-in ended without a result (exit code 3): a panic" },
    ],
    [
      "a process that ended without a word says only its code",
      {},
      run(undefined, { exit: { code: 1, signal: null, stderrTail: "" } }),
      { reason: "failed", sessionId: "asked", message: "stand-in ended without a result (exit code 1)" },
    ],
    [
      "a process whose last words pass is retryable",
      {},
      run(undefined, { exit: { code: 1, signal: null, stderrTail: "socket hang up" } }),
      {
        reason: "failed",
        sessionId: "asked",
        message: "stand-in ended without a result (exit code 1): socket hang up",
        retryable: true,
      },
    ],
  ];
  test.each([...cases])("%s", (_name, rules, result, expected) => {
    expect(acpEndOf({ ...RULES, ...rules }, result)).toEqual(expected);
  });
});

test.each([
  ["the one the prompt ended in", stopped("end_turn"), "asked", "opened"],
  ["the one asked for when the end names none", stopped("end_turn", ""), "asked", "asked"],
  ["the one a failed stage was in", failed("prompt", "no"), "asked", "opened"],
  ["the one asked for when a failed stage had none", failed("session", "no", { sessionId: null }), "asked", "asked"],
  ["none at all", undefined, undefined, null],
] as const)("the session of an end: %s", (_name, end, resumeSession, expected) => {
  expect(acpSessionIdOf(end, resumeSession)).toBe(expected);
});

test.each([
  ["nothing told", undefined, undefined, undefined, { costMicros: null }],
  [
    "every count",
    { inputTokens: 1, outputTokens: 2, cachedReadTokens: 3, cachedWriteTokens: 4 },
    { used: 5, window: 6 },
    7,
    {
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
      costMicros: 7,
      contextUsed: 5,
      contextWindow: 6,
    },
  ],
  ["counts of nought are told", { inputTokens: 0, cachedReadTokens: 0 }, undefined, 0, { inputTokens: 0, cacheReadTokens: 0, costMicros: 0 }],
  ["a cache count of null is not", { cachedReadTokens: null, cachedWriteTokens: null }, undefined, null, { costMicros: null }],
  ["a context without a window", null, { used: 5 }, null, { costMicros: null, contextUsed: 5 }],
] as const)("the usage: %s", (_name, counts, context, cost, expected) => {
  expect(acpUsageOf(counts, context, cost)).toEqual(expected);
});

test.each([
  ["a session not opened", failed("session", "no"), undefined, "stand-in failed to open a session: no"],
  ["a session not continued", failed("session", "no"), "s1", "stand-in did not continue the session s1: no"],
  [
    "another session",
    failed("session", "no", { otherSession: "s2" }),
    "s1",
    "stand-in did not continue the session s1; it answered with s2",
  ],
  ["the first words", failed("initialize", "no"), undefined, "stand-in failed to initialize ACP: no"],
  ["a setting", failed("config", "no", { configId: "model" }), undefined, "stand-in refused the setting model: no"],
  ["a setting without a name", failed("config", "no"), undefined, "stand-in refused the setting it was given: no"],
  ["the answer", failed("prompt", "no"), "s1", "stand-in failed while answering: no"],
] as const)("the message of a failed stage: %s", (_name, end, resumeSession, expected) => {
  expect(acpStageMessage(end, resumeSession, "stand-in")).toBe(expected);
});
