/**
 * The wire shapes of the pi session runner.
 */

import type { AgentMcpServer } from "../adapter.ts";
import type { ImageInput } from "../worker/images.ts";
import type { SharedLine, WorkerUsage } from "../worker/lines.ts";

export type { WorkerUsage } from "../worker/lines.ts";

/** The longest one bash call may run when the settings do not say, in seconds. */
export const DEFAULT_BASH_TIMEOUT_SECS = 1800;

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type WorkerThinkingLevel = (typeof THINKING_LEVELS)[number];

/** What one pi session runs. */
export interface WorkerInput {
  readonly prompt: string;
  readonly cwd: string;
  readonly authPath: string;
  /** Set on a worker node: only pi itself opens its sign-in file, operad's own code never does (ADR 0002 D8). */
  readonly authFileClosed?: boolean | undefined;
  readonly modelsPath: string;
  readonly agentDir: string;
  /** The pi command (a name on PATH or a path); unset means `pi`. */
  readonly piCommand?: string | undefined;
  /** The operad home: its plugin project may hold the pi operad installed. */
  readonly piHome?: string | undefined;
  readonly sessionDir: string;
  readonly resumeSession?: string | undefined;
  readonly model?: string | undefined;
  /** With no model: the provider to choose one from first, when it is signed in. */
  readonly preferProvider?: string | undefined;
  /** With no model: the `models` setting, whose usable ones are chosen first. */
  readonly offeredModels?: readonly string[] | undefined;
  readonly thinkingLevel?: WorkerThinkingLevel | undefined;
  readonly access?: unknown;
  /** The only MCP servers pi connects; pi's own `mcp.json` is not read. */
  readonly mcpServers?: readonly AgentMcpServer[] | undefined;
  readonly bashTimeoutSecs?: number | undefined;
  readonly secretValues?: readonly string[] | undefined;
  readonly images?: readonly ImageInput[] | undefined;
  readonly skills?: readonly string[] | undefined;
  readonly useOwnSettings?: boolean | undefined;
  readonly retry?: boolean | undefined;
  readonly compact?: WorkerCompact | undefined;
  readonly prune?: WorkerPrune | undefined;
}

export interface WorkerPrune {
  readonly cacheSecs?: number | undefined;
  readonly keepTurns?: number | undefined;
  readonly minChars?: number | undefined;
}

export interface WorkerCompact {
  readonly at: number;
  readonly flush?: string | undefined;
  readonly now?: boolean | undefined;
  readonly only?: boolean | undefined;
}

export interface WorkerCompaction {
  readonly reason: "threshold" | "manual";
  readonly before: number;
  readonly after?: number | undefined;
  readonly flushed: boolean;
}

export type FailureReason = "invalid_input" | "session_missing" | "model_missing" | "model_error";

/** The last line of the run. */
export interface WorkerResult {
  readonly type: "result";
  readonly result: "done" | "failed" | "cancelled";
  readonly sessionId: string | null;
  readonly usage: WorkerUsage;
  readonly cost: { readonly micros: number; readonly incomplete?: true } | null;
  readonly finalMessage: string | null;
  readonly compaction?: WorkerCompaction | undefined;
  readonly context?: { readonly used: number; readonly window?: number } | undefined;
  readonly reason?: FailureReason;
  readonly message?: string;
  readonly retryable?: true | undefined;
  readonly signInCommand?: string;
  readonly model?: string;
  readonly chosenModel?: string;
}

export type WorkerLine =
  | {
      readonly type: "message_end";
      readonly role: "assistant";
      readonly text?: string;
      readonly stopReason: string;
      readonly usage: Required<WorkerUsage>;
      readonly cost: { readonly total: number } | null;
    }
  | SharedLine
  | { readonly type: "agent_settled"; readonly aborted: boolean }
  | WorkerResult;
