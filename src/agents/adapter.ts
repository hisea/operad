/**
 * The one interface every agent implements. A chat or a task starts a session
 * in a folder with a prompt and an access profile, reads its events in order,
 * may send a message or answer a question while it runs, may resume it later,
 * and may stop it. The interface stays small: what every current agent can do,
 * with the parts an agent does not support answering false.
 */

import type { AccessProfile } from "./access/index.ts";

/** One choice a session's question offers a person. */
export interface AgentQuestionChoice {
  readonly label: string;
  readonly description?: string | undefined;
}

/** One labelled line of a question the server asks, shown as a row under the question. */
export interface QuestionDetail {
  readonly label: string;
  readonly value: string;
}

/** A question a session asks a person while it runs. */
export interface AgentQuestion {
  readonly id: string;
  readonly prompt: string;
  /** The facts the question is about, one row each; the prompt says the same in words for a client that shows no rows. */
  readonly details?: readonly QuestionDetail[] | undefined;
  readonly choices?: readonly AgentQuestionChoice[] | undefined;
  readonly multiple?: boolean | undefined;
  readonly freeText?: boolean | undefined;
  /** The call an ordinary command question is about; absent on every other question. Never stored or sent to a client. */
  readonly command?: { readonly tool: string; readonly value: string } | undefined;
}

/** A person's answer to one question. */
export interface AgentAnswer {
  readonly choices?: readonly string[] | undefined;
  readonly text?: string | undefined;
  readonly skipped?: boolean | undefined;
}

/** What one session used, as far as its agent reports it. */
export interface AgentUsage {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly cacheReadTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  /** The cost in millionths of a currency unit; null when the agent does not know it. */
  readonly costMicros?: number | null | undefined;
  /** True when some of the run's messages had no price, so the cost is only the priced part. */
  readonly costIncomplete?: true | undefined;
  readonly contextUsed?: number | undefined;
  readonly contextWindow?: number | undefined;
}

/** Why a session ended. */
export type AgentEndReason = "done" | "failed" | "cancelled" | "wall" | "stall";

/** What one compaction did, when the session compacted in or after its turn. */
export interface AgentCompaction {
  readonly reason: "threshold" | "manual";
  readonly before: number;
  readonly after?: number | undefined;
  readonly flushed: boolean;
}

/** Set when a run stopped at a usage limit or an unavailable model. */
export interface AgentModelError {
  readonly kind: "usage_limit" | "unavailable" | "protocol";
  readonly message: string;
  readonly status?: number | null | undefined;
  readonly rateLimitType?: string | null | undefined;
  readonly resetsAt?: number | null | undefined;
  /** How long until the reset, in seconds; null when the agent gave no reset time. */
  readonly retry_after_secs?: number | null | undefined;
  /** When the rate limit was reported, in epoch milliseconds; null without a reset time. */
  readonly reported_at?: number | null | undefined;
}

/** One MCP server an adapter starts for its agent. */
export interface AgentMcpServer {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>> | undefined;
  /** For the server named `operad` only: the tools it offers this session. */
  readonly tools?: readonly string[] | undefined;
  /** Names of variables the agent passes on from its own environment; Codex's config takes them. */
  readonly envVars?: readonly string[] | undefined;
}

/**
 * The server's own tools, as the one MCP server a session is given for them.
 * It is named `operad` and the name is its alone: a request's own servers may
 * not take it, so a tool of that name is known to be the server's. It has no
 * environment on purpose: claude hands its servers to its command line, which
 * other processes read, so a credential belongs in a file the command names.
 */
export interface AgentOperadServer {
  readonly command: string;
  readonly args: readonly string[];
  /** The tools the server offers this session, by name; the judges let only these pass as its own. */
  readonly tools: readonly string[];
}

/** The MCP servers a request names: either the named list or the older name-to-command map. */
export type AgentMcpServers =
  | readonly AgentMcpServer[]
  | Readonly<
      Record<
        string,
        {
          readonly command: string;
          readonly args?: readonly string[] | undefined;
          readonly env?: Readonly<Record<string, string>> | undefined;
          readonly envVars?: readonly string[] | undefined;
        }
      >
    >;

/** One event of a session's stream. */
export type AgentEvent =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "tool-start";
      readonly id: string;
      readonly name: string;
      readonly input?: unknown;
      readonly summary?: string | undefined;
    }
  | {
      readonly type: "tool-end";
      readonly id: string;
      readonly name?: string | undefined;
      readonly error?: string | undefined;
      readonly durationMs?: number | undefined;
    }
  | { readonly type: "question"; readonly question: AgentQuestion }
  | {
      /** The agent closed its own question, by resolving it or letting it time out. */
      readonly type: "question-end";
      readonly id: string;
    }
  | { readonly type: "usage"; readonly usage: AgentUsage }
  | {
      readonly type: "thinking";
      readonly text: string;
    }
  | {
      readonly type: "rate-limit";
      readonly status: string;
      readonly rateLimitType: string | null;
      readonly resetsAt: number | null;
    }
  | {
      readonly type: "retry-start";
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly delayMs: number;
      readonly reason: string;
    }
  | { readonly type: "retry-end"; readonly success: boolean }
  | { readonly type: "stuck"; readonly message: string }
  | {
      readonly type: "end";
      readonly reason: AgentEndReason;
      readonly sessionId?: string | null | undefined;
      readonly message?: string | undefined;
      readonly usage?: AgentUsage | undefined;
      readonly signInCommand?: string | undefined;
      readonly modelError?: AgentModelError | undefined;
      readonly compaction?: AgentCompaction | undefined;
      /** True when a failed run stopped on a passing failure (network or service). */
      readonly retryable?: boolean | undefined;
    };

/** What starts a new session: a folder, a prompt and the access profile in force. */
export interface AgentStartRequest {
  readonly cwd: string;
  readonly prompt: string;
  readonly access: AccessProfile;
  /** The model for this session; unset uses the adapter's configured model or its default. */
  readonly model?: string | undefined;
  /** The reasoning effort for this session; it wins over the adapter's own option. An agent without efforts ignores it. */
  readonly effort?: string | undefined;
  /** The skill folders for this session; they win over the adapter's own option. An agent that cannot take skills ignores them. */
  readonly skills?: readonly string[] | undefined;
  /**
   * The session that goes on was compacted, so an agent that was told its
   * skills in a prompt (codex, grok, agy) is told them again.
   */
  readonly skillsAgain?: boolean | undefined;
  /** The named MCP servers to start for the agent. */
  readonly mcpServers?: AgentMcpServers | undefined;
  /** The server's own tools for this session; started beside `mcpServers` under the name `operad`. */
  readonly operad?: AgentOperadServer | undefined;
  /**
   * Compact the session after a turn once its context reaches `at` of the
   * window, after one silent turn with the `flush` prompt. Only an agent whose
   * compaction operad starts (pi) takes it; the others compact on their own and ignore it.
   */
  readonly compact?: AgentCompactRequest | undefined;
  /** The worker node this session runs on, in a folder of the node's; unset runs it on this machine in `cwd`. */
  readonly node?: AgentNode | undefined;
}

/** The agents a worker node runs (ADR 0002 D8). */
export const NODE_AGENTS = ["claude", "pi"] as const;

export type NodeAgentName = (typeof NODE_AGENTS)[number];

export function isNodeAgent(name: unknown): name is NodeAgentName {
  return NODE_AGENTS.some((agent) => agent === name);
}

/**
 * A worker node with the work ready on it (ADR 0002 D8). The folder, the
 * agent's program, its sessions and its sign-in are the node's own, so a
 * request to it names no path of this machine.
 */
export interface AgentNode {
  readonly name: string;
  /** Starts the agent's program there. */
  run(request: AgentNodeRequest): AgentNodeRun;
  /**
   * Once the run ended there: what the agent left in its tree comes back to
   * this machine, before the session ends. Without a signal it tries once and
   * does not wait for a node that is away. Absent when the agent only reads.
   */
  bringBack?(signal: AbortSignal | undefined): Promise<AgentNodeFailure | undefined>;
}

/** Why what an agent did on another machine is not on this one. */
export interface AgentNodeFailure {
  readonly message: string;
  /** Trying again may bring it: the other machine still has it. */
  readonly retryable: boolean;
}

export interface AgentNodeRequest {
  readonly agent: NodeAgentName;
  /** What the agent's program reads first, without any path: the node adds its own. */
  readonly input: Readonly<Record<string, unknown>>;
  /** The node's own name for the earlier session to go on with. */
  readonly resume?: string | undefined;
  /** Aborting ends every process the session started there. */
  readonly signal: AbortSignal;
  /** The program's output, each piece once and in order, across dropped connections. */
  readonly onOutput: (text: string) => void;
}

export interface AgentNodeRun {
  /** Sends the program one line on its stdin; a line sent while the node is away reaches it when it is back. */
  send(line: string): void;
  readonly ended: Promise<AgentNodeEnd>;
}

export interface AgentNodeEnd {
  readonly exitCode: number | null;
  /** The node lost the run, or does not answer: its daemon ended while the agent worked, or the node was removed. */
  readonly lost: boolean;
  /** Why there is no result, as the program or the server says it. */
  readonly problem?: string | undefined;
}

/** When a session compacts after a turn, and the turn that runs before it. */
export interface AgentCompactRequest {
  readonly at: number;
  readonly flush?: string | undefined;
}

/** What resumes an earlier session: the same start fields and the session's id. */
export interface AgentResumeRequest extends AgentStartRequest {
  readonly sessionId: string;
}

/** One running (or finished) agent session. */
export interface AgentSession {
  /** The stream of events in order, ending with one `end` event. */
  readonly events: AsyncIterable<AgentEvent>;
  /**
   * Sends the person's message to a running session, and resolves once it is
   * known whether it was taken. True: the agent's program took it into the
   * running turn, which does not say the model obeyed it. False: this agent
   * cannot take mid-run messages, it refused it, the turn ended first, the run
   * was stopped, or the agent is gone. It may resolve only at the agent's next
   * step; the run's end settles it at the latest.
   */
  sendMessage(text: string): Promise<boolean>;
  /**
   * Answers an open question. False when the question id is not open on this
   * session (for example after its `question-end` event) or the session has
   * already ended.
   */
  answerQuestion(questionId: string, answer: AgentAnswer): Promise<boolean>;
  /** Stops the session; it ends with a `cancelled` event. Idempotent. */
  stop(): Promise<void>;
}

/** One agent: it starts and resumes sessions, each as its own stream. */
export interface AgentAdapter {
  /** The name the home's settings use for this agent. */
  readonly name: string;
  /** Changes the model later sessions use; a running session keeps its own. */
  setModel?(model: string | undefined): void;
  start(request: AgentStartRequest): Promise<AgentSession>;
  resume(request: AgentResumeRequest): Promise<AgentSession>;
}
