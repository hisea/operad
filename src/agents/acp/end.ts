/**
 * How a run of an ACP agent ends: what is the same for every one of them, from
 * the stop reason, a failed stage or the process that ended. What one agent
 * says of its own (its usage, its sign-in, a turn it stopped for a reason of
 * its own) it gives in `AcpEndRules`.
 */

import type { AgentEndReason, AgentModelError, AgentUsage } from "../adapter.ts";
import { isPassingFailureMessage } from "../failures.ts";
import type { AgentProcessExit } from "../runtime/process.ts";
import type { AcpEnd } from "./acp.ts";

/** A prompt the agent answered. */
export type AcpStopped = Extract<AcpEnd, { kind: "stopped" }>;

/** The context an agent's `usage_update` told of. */
export interface AcpContext {
  readonly used: number;
  readonly window?: number | undefined;
}

/** What is known of a run once its process is gone. */
export interface AcpRunResult {
  /** How the prompt ended; undefined when the process ended first. */
  readonly end: AcpEnd | undefined;
  readonly exit: AgentProcessExit;
  /** The text the agent sent, without a secret value. */
  readonly text: string;
  readonly context: AcpContext | undefined;
  readonly stopRequested: boolean;
}

/** The end event of a run. */
export interface AcpEndMapping {
  readonly reason: AgentEndReason;
  readonly sessionId?: string | null | undefined;
  readonly message?: string | undefined;
  readonly retryable?: true | undefined;
  readonly signInCommand?: string | undefined;
  readonly modelError?: AgentModelError | undefined;
  readonly usage?: AgentUsage | undefined;
}

/** What a failed turn says beside its session and its usage. */
export type AcpTurnFailure = Pick<AcpEndMapping, "message" | "retryable" | "modelError">;

/** What one agent says of its own ends. */
export interface AcpEndRules {
  /** The agent's name, as the messages say it. */
  readonly agent: string;
  readonly resumeSession?: string | undefined;
  /** The command that signs a person in, and which messages say that they are not. */
  readonly signIn?: { readonly command: string; readonly said: (message: string) => boolean } | undefined;
  /** What an answered prompt used. */
  readonly usage: (end: AcpStopped, context: AcpContext | undefined) => AgentUsage;
  /** The agent's own reason to fail an answered prompt; undefined leaves it to the stop reason. */
  readonly failed?: ((end: AcpStopped, text: string) => AcpTurnFailure | undefined) | undefined;
}

/** The session a run ended in: the one the agent names, else the one it was asked to go on in. */
export function acpSessionIdOf(end: AcpEnd | undefined, resumeSession: string | undefined): string | null {
  const named = end?.kind === "stopped" && end.sessionId.length === 0 ? null : end?.sessionId;
  return named ?? resumeSession ?? null;
}

/** Token counts as an agent's prompt response writes them. */
export interface AcpCounts {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly cachedReadTokens?: number | null | undefined;
  readonly cachedWriteTokens?: number | null | undefined;
}

/** The usage of a run, from what its agent told; a cost no agent told is null. */
export function acpUsageOf(
  counts: AcpCounts | null | undefined,
  context: AcpContext | undefined,
  costMicros: number | null = null,
): AgentUsage {
  return {
    ...(counts?.inputTokens === undefined ? {} : { inputTokens: counts.inputTokens }),
    ...(counts?.outputTokens === undefined ? {} : { outputTokens: counts.outputTokens }),
    ...(counts?.cachedReadTokens == null ? {} : { cacheReadTokens: counts.cachedReadTokens }),
    ...(counts?.cachedWriteTokens == null ? {} : { cacheWriteTokens: counts.cachedWriteTokens }),
    costMicros,
    ...(context === undefined ? {} : { contextUsed: context.used }),
    ...(context?.window === undefined ? {} : { contextWindow: context.window }),
  };
}

/** What a failed stage says to the person. */
export function acpStageMessage(
  end: Extract<AcpEnd, { kind: "error" }>,
  resumeSession: string | undefined,
  agent: string,
): string {
  const { message } = end.error;
  if (end.otherSession !== undefined) {
    return `${agent} did not continue the session ${resumeSession}; it answered with ${end.otherSession}`;
  }
  switch (end.stage) {
    case "session":
      return resumeSession === undefined
        ? `${agent} failed to open a session: ${message}`
        : `${agent} did not continue the session ${resumeSession}: ${message}`;
    case "initialize":
      return `${agent} failed to initialize ACP: ${message}`;
    case "config":
      return `${agent} refused the setting ${end.configId ?? "it was given"}: ${message}`;
    case "prompt":
      return `${agent} failed while answering: ${message}`;
  }
}

/** A failure that is worth another try when its message says it passes. */
export function acpPassingFailure(message: string, sessionId: string | null): AcpEndMapping {
  return {
    reason: "failed",
    sessionId,
    message,
    ...(isPassingFailureMessage(message) ? { retryable: true } : {}),
  };
}

function exitedEnd(rules: AcpEndRules, exit: AgentProcessExit, sessionId: string | null): AcpEndMapping {
  const tail = exit.stderrTail.trim();
  const said = tail.length > 0 ? `: ${tail}` : "";
  return acpPassingFailure(`${rules.agent} ended without a result (exit code ${exit.code ?? 0})${said}`, sessionId);
}

function stageEnd(
  rules: AcpEndRules,
  end: Extract<AcpEnd, { kind: "error" }>,
  sessionId: string | null,
): AcpEndMapping {
  // The agent's own words decide, not the message made of them, which names a session.
  const said = end.error.message;
  const signedOut = rules.signIn?.said(said) === true;
  return {
    reason: "failed",
    sessionId,
    message: acpStageMessage(end, rules.resumeSession, rules.agent),
    ...(!signedOut && isPassingFailureMessage(said) ? { retryable: true } : {}),
    ...(signedOut ? { signInCommand: rules.signIn?.command } : {}),
  };
}

function stoppedEnd(
  rules: AcpEndRules,
  end: AcpStopped,
  run: AcpRunResult,
  sessionId: string | null,
): AcpEndMapping {
  const usage = rules.usage(end, run.context);
  const failure = rules.failed?.(end, run.text);
  if (failure !== undefined) return { reason: "failed", sessionId, usage, ...failure };
  if (end.stopReason === "end_turn") return { reason: "done", sessionId, usage };
  if (end.stopReason === "cancelled") return { reason: "cancelled", sessionId, usage };
  return { reason: "failed", sessionId, usage, message: `${rules.agent} stopped with ${end.stopReason}` };
}

/** The end event of a run whose agent was started. */
export function acpEndOf(rules: AcpEndRules, run: AcpRunResult): AcpEndMapping {
  const { end } = run;
  const sessionId = acpSessionIdOf(end, rules.resumeSession);
  if (run.stopRequested) return { reason: "cancelled", sessionId };
  if (end === undefined) return exitedEnd(rules, run.exit, sessionId);
  if (end.kind === "error") return stageEnd(rules, end, sessionId);
  return stoppedEnd(rules, end, run, sessionId);
}
