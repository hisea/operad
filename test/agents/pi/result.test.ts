/** The Result a pi run ends with, one table row for each way, with no pi. */

import { expect, test } from "bun:test";
import type { WorkerInput, WorkerResult } from "../../../src/agents/pi/protocol.ts";
import {
  endedResult,
  failedResult,
  failure,
  type PiFailure,
  type PiOutcome,
} from "../../../src/agents/pi/result.ts";

const INPUT: WorkerInput = {
  prompt: "hello",
  cwd: "/work",
  authPath: "/auth",
  modelsPath: "/models",
  agentDir: "/agent",
  sessionDir: "/sessions",
};

const OUTCOME: PiOutcome = {
  sessionId: "s1",
  usage: { input: 3 },
  cost: { micros: 7 },
  said: "a word",
  compaction: undefined,
  contextUsed: undefined,
  contextWindow: undefined,
  answering: undefined,
  chosen: undefined,
};

const COMPACTION = { reason: "threshold", before: 9, after: 4, flushed: false } as const;
const BASE = { type: "result", sessionId: "s1", usage: { input: 3 }, cost: { micros: 7 } } as const;

const ended: readonly (readonly [string, "done" | "cancelled", Partial<PiOutcome>, Partial<WorkerResult>])[] = [
  ["a done run", "done", {}, {}],
  ["a run that said nothing", "done", { said: null }, { finalMessage: null }],
  ["the context with its window", "done", { contextUsed: 4, contextWindow: 10 }, { context: { used: 4, window: 10 } }],
  ["the context without a window", "done", { contextUsed: 4, contextWindow: 0 }, { context: { used: 4 } }],
  ["a window without a context", "done", { contextWindow: 10 }, {}],
  ["the compaction", "cancelled", { compaction: COMPACTION }, { compaction: COMPACTION }],
  ["the model chosen here", "done", { answering: "p/m", chosen: "p/m" }, { model: "p/m", chosenModel: "p/m" }],
  ["a cancelled run chose no model for later", "cancelled", { answering: "p/m", chosen: "p/m" }, { model: "p/m" }],
];

test.each([...ended])("a run that did not fail: %s", (_name, name, outcome, expected) => {
  expect(endedResult(name, { ...OUTCOME, ...outcome })).toEqual({
    ...BASE,
    result: name,
    finalMessage: "a word",
    ...expected,
  });
});

const FULL: Partial<PiOutcome> = { compaction: COMPACTION, contextUsed: 4, contextWindow: 10 };

const failed: readonly (readonly [string, PiFailure, Partial<WorkerResult>])[] = [
  ["a prompt that could not be given has said nothing", { kind: "prompt", message: "no" }, { message: "no", finalMessage: null }],
  [
    "a model error keeps what was said, the compaction and the context",
    { kind: "model", message: "ECONNRESET" },
    {
      message: "ECONNRESET",
      retryable: true,
      finalMessage: "a word",
      compaction: COMPACTION,
      context: { used: 4, window: 10 },
    },
  ],
  [
    "a full context keeps what was said and the compaction",
    { kind: "full" },
    { message: "the context is full", finalMessage: "a word", compaction: COMPACTION },
  ],
];

test.each([...failed])("a run that failed: %s", (_name, why, expected) => {
  expect(failedResult(why, INPUT, { ...OUTCOME, ...FULL })).toEqual({
    ...BASE,
    result: "failed",
    reason: "model_error",
    finalMessage: null,
    ...expected,
  });
});

test("a failure is retryable only when the model failed, and names the sign-in of the provider without a key", () => {
  expect(failure("model_missing", "ECONNRESET").retryable).toBeUndefined();
  expect(failure("model_error", "ECONNRESET").retryable).toBe(true);
  expect(failure("model_error", "No API key found for acme.", INPUT).signInCommand).toBeString();
  expect(failure("model_error", "No API key found for acme.").signInCommand).toBeUndefined();
  expect(failure("model_error", "some other error", INPUT).signInCommand).toBeUndefined();
});
