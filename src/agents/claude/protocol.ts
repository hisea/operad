/**
 * The wire shapes of the claude session runner.
 */

import type { AgentMcpServer } from "../adapter.ts";
import type { ImageInput } from "../worker/images.ts";
import type { SharedLine, WorkerUsage } from "../worker/lines.ts";

export type { WorkerUsage } from "../worker/lines.ts";

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type WorkerEffort = (typeof EFFORT_LEVELS)[number];

/** The context window of each model claude lists, in tokens. */
export const CLAUDE_CONTEXT_WINDOWS: Readonly<Record<string, number>> = {
  opus: 200_000,
  sonnet: 200_000,
  haiku: 200_000,
  "opus[1m]": 1_000_000,
  "sonnet[1m]": 1_000_000,
};

/** The context window a model name names, when claude's list knows it. */
export function claudeContextWindow(model: string | null | undefined): number | undefined {
  if (model === null || model === undefined) return undefined;
  const name = model.toLowerCase();
  if (name.startsWith("claude-") && name.endsWith("[1m]")) return 1_000_000;
  return CLAUDE_CONTEXT_WINDOWS[name];
}

/** What one claude session runs. */
export interface WorkerInput {
  readonly prompt: string;
  readonly cwd: string;
  /** The claude command (a name on PATH or a path); unset means `claude`. */
  readonly command?: string | undefined;
  /** A session id from an earlier Result.sessionId. */
  readonly resumeSession?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: WorkerEffort | undefined;
  readonly access?: unknown;
  /** The MCP servers claude starts for this session, beside its own tools. */
  readonly mcpServers?: readonly AgentMcpServer[] | undefined;
  readonly maxTurns?: number | undefined;
  readonly budgetUsd?: number | undefined;
  /** The longest a Bash call may run in the foreground, in seconds. */
  readonly bashTimeoutSecs?: number | undefined;
  /** Secret values of the operad secret store; a log line shows `***` where one appears. */
  readonly secretValues?: readonly string[] | undefined;
  /** Images sent with the prompt, read from these files. */
  readonly images?: readonly ImageInput[] | undefined;
  /** Skill directories to load; no other skills are discovered. */
  readonly skills?: readonly string[] | undefined;
  /** Load the owner's own agent settings; off unless true. */
  readonly useOwnSettings?: boolean | undefined;
}

/** A gate such as a full test run must finish in the foreground; claude's own default is 120 s. */
export const DEFAULT_BASH_TIMEOUT_SECS = 1800;

export type FailureReason = "invalid_input" | "session_missing" | "model_error";

/** `estimated` for a subscription login, `exact` for an API key. */
export type CostQuality = "estimated" | "exact";

/** Set when the run stopped at a rate limit. */
export interface WorkerModelError {
  readonly kind: "usage_limit";
  readonly message: string;
  readonly rateLimitType: string | null;
  readonly resetsAt: number | null;
  readonly retry_after_secs: number | null;
  readonly reported_at: number | null;
}

/** The last line of the run. */
export interface WorkerResult {
  readonly type: "result";
  readonly result: "done" | "failed" | "cancelled";
  readonly sessionId: string | null;
  readonly usage: WorkerUsage;
  readonly cost: { readonly micros: number; readonly quality: CostQuality } | null;
  readonly finalMessage: string | null;
  readonly model: string | null;
  readonly context?: { readonly used: number; readonly window?: number } | undefined;
  readonly reason?: FailureReason;
  readonly message?: string;
  readonly retryable?: true | undefined;
  readonly modelError?: WorkerModelError;
  readonly signInCommand?: string;
}

export type WorkerLine =
  | {
      readonly type: "session";
      readonly claudeVersion: string;
      readonly apiKeySource: string;
      readonly model: string;
      readonly sessionId?: string | null;
    }
  | {
      readonly type: "message_end";
      readonly role: "assistant";
      readonly text?: string;
      readonly stopReason: string | null;
      readonly usage: Required<WorkerUsage>;
      readonly cost: null;
    }
  | {
      readonly type: "rate_limit";
      readonly status: string;
      readonly rateLimitType: string | null;
      readonly resetsAt: number | null;
    }
  | SharedLine
  | WorkerResult;
