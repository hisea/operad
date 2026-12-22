/** How a run of codex ends, one table row for each way, with no process. */

import { expect, test } from "bun:test";
import type { AppServerEnd } from "../../../src/agents/codex/app-server.ts";
import { codexEndingOf, type CodexEnding, type CodexRunResult } from "../../../src/agents/codex/end.ts";

function stopped(stopReason: string, extra: Partial<Extract<AppServerEnd, { kind: "stopped" }>> = {}): AppServerEnd {
  return { kind: "stopped", stopReason, usage: null, sessionId: "opened", error: null, ...extra };
}

function run(end: AppServerEnd | undefined, extra: Partial<CodexRunResult> = {}): CodexRunResult {
  return {
    end,
    exit: { code: 0, signal: null, stderrTail: "" },
    program: "codex",
    resumeSession: "asked",
    model: undefined,
    lowered: undefined,
    stopRequested: false,
    now: () => 5,
    ...extra,
  };
}

const NO_EXIT = { code: null, signal: null, stderrTail: "" };

const cases: readonly (readonly [string, CodexRunResult, CodexEnding])[] = [
  ["a completed turn is done", run(stopped("completed")), { reason: "done", sessionId: "opened" }],
  [
    "a completed turn carries its usage",
    run(stopped("completed", { usage: { inputTokens: 3, cachedReadTokens: 2, modelContextWindow: 9 } })),
    {
      reason: "done",
      sessionId: "opened",
      usage: { inputTokens: 3, cacheReadTokens: 2, costMicros: null, contextUsed: 5, contextWindow: 9 },
    },
  ],
  ["an interrupted turn is cancelled", run(stopped("interrupted")), { reason: "cancelled", sessionId: "opened" }],
  [
    "a failed turn without an error names its stop reason",
    run(stopped("failed")),
    { reason: "failed", sessionId: "opened", message: "Codex stopped the turn: failed" },
  ],
  [
    "a usage limit is a model error with the time it was reported",
    run(stopped("failed", { error: { code: 1, message: "used up; try again in 30 seconds", data: { codexErrorInfo: "usageLimitExceeded" } } })),
    {
      reason: "failed",
      sessionId: "opened",
      message: "used up; try again in 30 seconds",
      modelError: {
        kind: "usage_limit",
        message: "used up; try again in 30 seconds",
        status: null,
        retry_after_secs: 30,
        reported_at: 5,
      },
    },
  ],
  [
    "a stage that failed before a thread was open names the session asked for",
    run({ kind: "error", stage: "initialize", error: { code: 1, message: "ECONNRESET" }, sessionId: null }),
    { reason: "failed", sessionId: "asked", message: "Codex failed at initialize: ECONNRESET", retryable: true },
  ],
  [
    "a run a person stopped is cancelled, also when its program was not found",
    run(undefined, { stopRequested: true, exit: { ...NO_EXIT, missing: true } }),
    { reason: "cancelled", sessionId: "asked" },
  ],
  [
    "a lowered level is a failure, though it is what stopped the run",
    run(stopped("interrupted"), { stopRequested: true, lowered: "ask" }),
    {
      reason: "failed",
      sessionId: "opened",
      message:
        "the chat's access level was lowered to ask while codex was running; codex runs inside its own workspace sandbox, so the run was stopped",
    },
  ],
  [
    "a program that is not on PATH",
    run(undefined, { exit: { ...NO_EXIT, missing: true } }),
    { reason: "failed", sessionId: "asked", message: "codex was not found on PATH" },
  ],
  [
    "a program that could not be started",
    run(undefined, { exit: { ...NO_EXIT, spawnError: "EACCES" } }),
    { reason: "failed", sessionId: "asked", message: "the agent could not be started: EACCES" },
  ],
  [
    "a line longer than the limit",
    run(undefined, { exit: { ...NO_EXIT, lineTooLong: true } }),
    { reason: "failed", sessionId: "asked", message: "the agent printed a line longer than the limit" },
  ],
  [
    "a process that ended first, with its last words",
    run(undefined, { exit: { code: 3, signal: null, stderrTail: " a panic \n" } }),
    { reason: "failed", sessionId: "asked", message: "the agent ended without a result (exit code 3): a panic" },
  ],
  [
    "a process whose last words pass is retryable",
    run(undefined, { exit: { code: 1, signal: null, stderrTail: "socket hang up" }, resumeSession: undefined }),
    {
      reason: "failed",
      sessionId: null,
      message: "the agent ended without a result (exit code 1): socket hang up",
      retryable: true,
    },
  ],
];

test.each([...cases])("%s", (_name, result, expected) => {
  expect(codexEndingOf(result)).toEqual(expected);
});
