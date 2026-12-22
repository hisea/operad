/** The Result a pi run ends with: plain functions of what the run did. */

import { isPassingFailureMessage } from "../failures.ts";
import { signInCommandFor } from "./pi-install.ts";
import type { FailureReason, WorkerCompaction, WorkerInput, WorkerResult } from "./protocol.ts";

/**
 * How pi words a model it has no key for: nobody signed in to its provider. The
 * group is the provider; pi says "the selected model" when it knows none.
 */
const NO_API_KEY = /^No API key found for (?:the selected model|(\S+?))\.(?:\s|$)/;

export const CONTEXT_FULL = "the context is full";

/** The command that signs pi in, when `message` says nobody is. */
function signInOf(message: string, input: WorkerInput): string | undefined {
  const found = NO_API_KEY.exec(message);
  if (found === null) return undefined;
  const slash = input.model?.indexOf("/") ?? -1;
  const provider = found[1] ?? (slash > 0 ? input.model?.slice(0, slash) : undefined);
  return signInCommandFor(provider, input.piCommand, {
    cwd: input.cwd,
    ...(input.piHome === undefined ? {} : { home: input.piHome }),
  });
}

/** A failed Result of a run with no session; `input` is given where the failure may be a missing sign-in. */
export function failure(reason: FailureReason, message: string, input?: WorkerInput): WorkerResult {
  const signInCommand = input === undefined ? undefined : signInOf(message, input);
  return {
    type: "result",
    result: "failed",
    sessionId: null,
    usage: {},
    cost: null,
    finalMessage: null,
    reason,
    message,
    ...(reason === "model_error" && isPassingFailureMessage(message) ? { retryable: true as const } : {}),
    ...(signInCommand === undefined ? {} : { signInCommand }),
  };
}

/** What a run did, as far as it got. */
export interface PiOutcome {
  readonly sessionId: string | null;
  readonly usage: WorkerResult["usage"];
  readonly cost: WorkerResult["cost"];
  /** What the reply said last; null when it said nothing. */
  readonly said: string | null;
  readonly compaction: WorkerCompaction | undefined;
  /** The context the reply ended with, and the window of its model. */
  readonly contextUsed: number | undefined;
  readonly contextWindow: number | undefined;
  /** The model a run told none runs with. */
  readonly answering: string | undefined;
  /** The model chosen here for a run told none. */
  readonly chosen: string | undefined;
}

function compactionOf(outcome: PiOutcome): Pick<WorkerResult, "compaction"> {
  return outcome.compaction === undefined ? {} : { compaction: outcome.compaction };
}

function contextOf({ contextUsed: used, contextWindow: window }: PiOutcome): Pick<WorkerResult, "context"> {
  if (used === undefined) return {};
  return { context: { used, ...(window !== undefined && window > 0 ? { window } : {}) } };
}

/** The Result of a run that did not fail. */
export function endedResult(name: "done" | "cancelled", outcome: PiOutcome): WorkerResult {
  return {
    type: "result",
    result: name,
    sessionId: outcome.sessionId,
    usage: outcome.usage,
    cost: outcome.cost,
    finalMessage: outcome.said,
    ...compactionOf(outcome),
    ...(outcome.answering === undefined ? {} : { model: outcome.answering }),
    ...(outcome.chosen === undefined || name !== "done" ? {} : { chosenModel: outcome.chosen }),
    ...contextOf(outcome),
  };
}

/** What stopped a run that failed after its session was open. */
export type PiFailure =
  /** The prompt could not be given to the model. */
  | { readonly kind: "prompt"; readonly message: string }
  /** The model's last message is an error. */
  | { readonly kind: "model"; readonly message: string }
  /** The turn stopped for lack of room, and a compaction did not help. */
  | { readonly kind: "full" };

/** The Result of a run that failed after its session was open. */
export function failedResult(why: PiFailure, input: WorkerInput, outcome: PiOutcome): WorkerResult {
  const failed: WorkerResult = {
    ...failure("model_error", why.kind === "full" ? CONTEXT_FULL : why.message, input),
    sessionId: outcome.sessionId,
    usage: outcome.usage,
    cost: outcome.cost,
  };
  switch (why.kind) {
    case "prompt":
      return failed;
    case "full":
      return { ...failed, finalMessage: outcome.said, ...compactionOf(outcome) };
    case "model":
      return { ...failed, finalMessage: outcome.said, ...compactionOf(outcome), ...contextOf(outcome) };
  }
}
