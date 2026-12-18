/** The pi worker child program: reads one input object and runs one session. */

import { isRecord } from "../../platform/support.ts";
import { isPassingFailureMessage } from "../failures.ts";
import { runChildMain } from "../worker/child.ts";
import { runWorker, type WorkerIo } from "./worker.ts";
import type { WorkerInput } from "./protocol.ts";

function parse(value: unknown): { ok: true; input: WorkerInput } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: "the input must be a JSON object" };
  const prompt = value["prompt"];
  const cwd = value["cwd"];
  if (typeof prompt !== "string" || prompt.length === 0) {
    return { ok: false, message: "prompt must be a non-empty string" };
  }
  if (typeof cwd !== "string" || cwd.length === 0) {
    return { ok: false, message: "cwd must be a non-empty string" };
  }
  return { ok: true, input: value as unknown as WorkerInput };
}

function failure(reason: string, message: string): unknown {
  return {
    type: "result",
    result: "failed",
    sessionId: null,
    usage: {},
    cost: null,
    finalMessage: null,
    reason,
    message,
    ...(reason === "model_error" && isPassingFailureMessage(message) ? { retryable: true } : {}),
  };
}

if (import.meta.main) {
  await runChildMain({
    parse,
    failure,
    error: (message) => failure("model_error", message),
    cwd: process.argv[2],
    envToDelete: ["BASH_ENV", "ENV"],
    run: (input, io, cancel) => runWorker(input, io as unknown as WorkerIo, cancel, {}),
  });
}
