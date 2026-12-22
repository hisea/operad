/**
 * How a run of codex ends: a plain function of how its turn ended, how its
 * process ended and what the run was told meanwhile.
 */

import type { AgentEvent, AgentModelError, AgentUsage } from "../adapter.ts";
import { isPassingFailureMessage } from "../failures.ts";
import { isRecord } from "../../platform/support.ts";
import type { AgentProcessExit } from "../runtime/process.ts";
import type { AppServerEnd, AppServerError } from "./app-server.ts";

/** The Codex error info of an error: a string, or the key of an object. */
function errorInfo(error: AppServerError): string | undefined {
  const data = error.data;
  if (!isRecord(data)) return undefined;
  const info = data["codexErrorInfo"];
  if (typeof info === "string") return info;
  if (isRecord(info)) return Object.keys(info)[0];
  return undefined;
}

function errorText(error: AppServerError): string {
  const data = error.data;
  if (isRecord(data) && typeof data["message"] === "string" && data["message"].length > 0) {
    return data["message"];
  }
  return error.message;
}

interface LegacyModelError {
  readonly kind: string;
  readonly status: number | null;
  readonly retry_after_secs: number | null;
}

/** How one app-server error ends the step. */
export interface Failure {
  readonly reason: string;
  readonly message: string;
  readonly retryable?: true | undefined;
  readonly modelError?: LegacyModelError;
  readonly signInCommand?: string;
}

const PASSING_INFO = new Set([
  "serverOverloaded",
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "internalServerError",
]);

function passingFailure(info: string | undefined, message: string, usage = false): boolean {
  if (usage) return false;
  if (info !== undefined && PASSING_INFO.has(info)) return true;
  return isPassingFailureMessage(message);
}

const UNAVAILABLE = /\b429\b|\b(?:503|529)\b|overloaded|rate[ _-]?limit|too many requests/i;
const USAGE_LIMIT =
  /usage[ _-]?limit|quota|exceeded your (?:current )?(?:usage|plan|quota)|insufficient[ _-]credit|out of credits/i;
const RETRY_AFTER =
  /\b(?:retry[- ]after|try again (?:in|after)|retry in|available(?: again)? in|resets? in)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|mo(?:nths?)?)?(?![a-z])/i;

function retryAfterSecs(message: string): number | undefined {
  const found = RETRY_AFTER.exec(message);
  if (found === null) return undefined;
  const unit = found[2];
  if (unit === undefined && /^\s*[a-z]/i.test(message.slice(found.index + found[0].length))) {
    return undefined;
  }
  const value = Number(found[1]);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const unitName = (unit ?? "s").toLowerCase();
  const factor =
    unitName.startsWith("millisecond") || unitName === "ms"
      ? 1 / 1000
      : unitName.startsWith("min") || unitName === "m"
        ? 60
        : unitName.startsWith("h")
          ? 60 * 60
          : unitName.startsWith("mo")
            ? 30 * 24 * 60 * 60
            : unitName.startsWith("w")
              ? 7 * 24 * 60 * 60
              : unitName.startsWith("d")
                ? 24 * 60 * 60
                : 1;
  const seconds = Math.ceil(value * factor);
  return seconds > 0 ? seconds : undefined;
}

function modelErrorFrom(kind: string, message: string): LegacyModelError {
  const status = /\b(429|503|529)\b/.exec(message);
  return {
    kind,
    status: status === null ? null : Number(status[1]),
    retry_after_secs: retryAfterSecs(message) ?? null,
  };
}

function modelErrorOf(message: string): LegacyModelError {
  const status = /\b(429|503|529)\b/.exec(message);
  let kind = "protocol";
  if (USAGE_LIMIT.test(message)) kind = "usage_limit";
  else if (UNAVAILABLE.test(message)) kind = "unavailable";
  return {
    kind,
    status: status === null ? null : Number(status[1]),
    retry_after_secs: retryAfterSecs(message) ?? null,
  };
}

function modelFailure(info: string | undefined, message: string): Failure | undefined {
  if (
    info === "usageLimitExceeded" ||
    info === "rateLimitExceeded" ||
    info === "contextWindowExceeded" ||
    info === "sessionBudgetExceeded"
  ) {
    return { reason: "model_error", message, modelError: modelErrorFrom("usage_limit", message) };
  }
  if (
    info === "serverOverloaded" ||
    info === "modelNotFound" ||
    info === "flexUnavailable" ||
    info === "policyCapacityUnavailable"
  ) {
    return { reason: "model_error", message, modelError: modelErrorFrom("unavailable", message) };
  }
  if (info === "unauthorized") {
    return {
      reason: "not_logged_in",
      message: "Codex is not logged in; run `codex login` first",
      signInCommand: "codex login",
    };
  }
  return undefined;
}

/** The infos of a model failure that no other try of the same run gets past. */
const LASTING_INFO = new Set([
  "modelNotFound",
  "usageLimitExceeded",
  "rateLimitExceeded",
  "contextWindowExceeded",
  "sessionBudgetExceeded",
]);

function retry(passes: boolean): Pick<Failure, "retryable"> {
  return passes ? { retryable: true } : {};
}

/** The failure Codex's own error info names. */
function knownFailure(info: string | undefined, message: string): Failure | undefined {
  const mapped = modelFailure(info, message);
  if (mapped?.reason !== "model_error" || info === undefined || LASTING_INFO.has(info)) return mapped;
  return { ...mapped, ...retry(passingFailure(info, message)) };
}

/** The failure of a model whose error only its words tell. */
function failureByText(info: string | undefined, message: string): Failure {
  const { kind } = modelErrorOf(message);
  return {
    reason: "model_error",
    message,
    ...retry(passingFailure(info, message, kind === "usage_limit")),
    modelError: modelErrorFrom(kind, message),
  };
}

function sessionFailure(info: string | undefined, message: string): Failure {
  const passes = retry(passingFailure(info, message));
  return /resume|thread|session/i.test(message)
    ? { reason: "session_missing", message, ...passes }
    : { reason: "protocol", message: `Codex failed to start a thread: ${message}`, ...passes };
}

/** How a stage that failed ends the step. */
function stageFailure(end: Extract<AppServerEnd, { kind: "error" }>, model: string | undefined): Failure {
  if (end.otherSession !== undefined) {
    return {
      reason: "session_missing",
      message: `codex did not continue the session ${end.sessionId}; it answered with ${end.otherSession}`,
    };
  }
  const info = errorInfo(end.error);
  const message = errorText(end.error);
  const known = knownFailure(info, message);
  if (known !== undefined) {
    return known.reason === "model_error" && end.stage === "session" && model !== undefined
      ? { ...known, message: `Codex does not offer the model ${model}: ${message}` }
      : known;
  }
  if (end.stage === "session") return sessionFailure(info, message);
  if (end.stage === "prompt") {
    return /effort|reasoning/i.test(message)
      ? { reason: "invalid_args", message: `Codex refused the reasoning effort: ${message}` }
      : failureByText(info, message);
  }
  return {
    reason: "protocol",
    message: `Codex failed at ${end.stage}: ${message}`,
    ...retry(passingFailure(info, message)),
  };
}

/** Maps an app-server failure to the step's failure. */
export function failureOf(end: AppServerEnd, model: string | undefined): Failure {
  if (end.kind === "error") return stageFailure(end, model);
  if (end.error === null) return { reason: "stop_reason", message: `Codex stopped the turn: ${end.stopReason}` };
  const info = errorInfo(end.error);
  const message = errorText(end.error);
  return knownFailure(info, message) ?? failureByText(info, message);
}

function modelErrorFor(message: string, legacy: LegacyModelError, now: () => number): AgentModelError {
  const retry = legacy.retry_after_secs;
  return {
    kind:
      legacy.kind === "usage_limit" || legacy.kind === "unavailable"
        ? legacy.kind
        : "protocol",
    message,
    status: legacy.status,
    retry_after_secs: retry,
    ...(retry === null ? {} : { reported_at: now() }),
  };
}

function usageOf(end: AppServerEnd | undefined): AgentUsage | undefined {
  if (end?.kind !== "stopped" || end.usage === null) return undefined;
  const usage = end.usage;
  const contextUsed =
    usage === null
      ? undefined
      : (usage.inputTokens ?? 0) +
        (usage.cachedReadTokens ?? 0) +
        (usage.cachedWriteTokens ?? 0);
  return {
    ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
    ...(usage.cachedReadTokens === undefined ? {} : { cacheReadTokens: usage.cachedReadTokens }),
    ...(usage.cachedWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cachedWriteTokens }),
    costMicros: null,
    ...(contextUsed === undefined ? {} : { contextUsed }),
    ...(usage.modelContextWindow !== undefined && usage.modelContextWindow > 0
      ? { contextWindow: usage.modelContextWindow }
      : {}),
  };
}

/** What is known of a run once its process is gone. */
export interface CodexRunResult {
  /** How the turn ended; undefined when the process ended first. */
  readonly end: AppServerEnd | undefined;
  readonly exit: AgentProcessExit;
  readonly program: string;
  readonly resumeSession: string | undefined;
  readonly model: string | undefined;
  /** What the chat's live level was lowered to, when that stopped the run. */
  readonly lowered: string | undefined;
  readonly stopRequested: boolean;
  readonly now: () => number;
}

/** The end event of a run. */
export type CodexEnding = Omit<Extract<AgentEvent, { type: "end" }>, "type">;

/** A run that broke: worth another try when its message says it passes. */
export function brokenEnding(message: string, sessionId: string | null): CodexEnding {
  return { reason: "failed", sessionId, message, ...retry(isPassingFailureMessage(message)) };
}

/** Why the process gave no answer; undefined when only its exit says so. */
function processProblem(exit: AgentProcessExit, program: string): string | undefined {
  if (exit.missing === true) return `${program} was not found on PATH`;
  if (exit.spawnError !== undefined) return `the agent could not be started: ${exit.spawnError}`;
  if (exit.lineTooLong === true) return "the agent printed a line longer than the limit";
  return undefined;
}

function failedEnding(failure: Failure, sessionId: string | null, now: () => number): CodexEnding {
  return {
    reason: "failed",
    sessionId,
    message: failure.message,
    ...retry(failure.retryable === true),
    ...(failure.signInCommand === undefined ? {} : { signInCommand: failure.signInCommand }),
    ...(failure.modelError === undefined
      ? {}
      : { modelError: modelErrorFor(failure.message, failure.modelError, now) }),
  };
}

/** The end event of a run whose process is gone. */
export function codexEndingOf(run: CodexRunResult): CodexEnding {
  const { end, exit } = run;
  const asked = run.resumeSession ?? null;
  const sessionId = end?.sessionId ?? asked;
  // The level first: lowering it is what stopped the run, and the run did not end as a person asked.
  if (run.lowered !== undefined) {
    return {
      reason: "failed",
      sessionId,
      message: `the chat's access level was lowered to ${run.lowered} while codex was running; codex runs inside its own workspace sandbox, so the run was stopped`,
    };
  }
  if (run.stopRequested) return { reason: "cancelled", sessionId };
  const problem = processProblem(exit, run.program);
  if (problem !== undefined) return { reason: "failed", sessionId: asked, message: problem };
  if (end === undefined) {
    const tail = exit.stderrTail.trim();
    const said = tail.length > 0 ? `: ${tail}` : "";
    return brokenEnding(`the agent ended without a result (exit code ${exit.code ?? 0})${said}`, asked);
  }
  if (end.kind === "stopped" && end.stopReason === "completed") {
    const usage = usageOf(end);
    return { reason: "done", sessionId, ...(usage === undefined ? {} : { usage }) };
  }
  if (end.kind === "stopped" && end.stopReason === "interrupted") return { reason: "cancelled", sessionId };
  return failedEnding(failureOf(end, run.model), sessionId, run.now);
}
