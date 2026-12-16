/**
 * The claude adapter: runs sessions through the Claude Agent SDK and the
 * user's own `claude` command, enforcing the access profile on every tool call.
 */

import type {
  AgentAdapter,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
} from "../adapter.ts";
import type { AccessProfile } from "../access/index.ts";
import { createLocalSession } from "../worker/local.ts";
import { runWorker, type WorkerHooks } from "./worker.ts";
import type { WorkerIo } from "./worker.ts";
import type { WorkerEffort, WorkerInput } from "./protocol.ts";
import { EFFORT_LEVELS } from "./protocol.ts";

export { EFFORT_LEVELS, DEFAULT_BASH_TIMEOUT_SECS, claudeContextWindow } from "./protocol.ts";
export type { WorkerEffort, WorkerInput, WorkerLine } from "./protocol.ts";
export { findClaude, DEFAULT_CLAUDE_COMMAND, ClaudeNotFoundError } from "./claude-install.ts";
export * from "./access.ts";

/** What an adapter may configure for every claude session it starts. */
export interface ClaudeAdapterOptions {
  /** The claude command: a name on PATH or a path; unset means `claude`. */
  readonly command?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: WorkerEffort | undefined;
  readonly maxTurns?: number | undefined;
  readonly budgetUsd?: number | undefined;
  readonly bashTimeoutSecs?: number | undefined;
  readonly useOwnSettings?: boolean | undefined;
  readonly skills?: readonly string[] | undefined;
  readonly secretValues?: readonly string[] | undefined;
  /** The clock for tool call times, in epoch milliseconds. */
  readonly now?: (() => number) | undefined;
  /** The environment the started `claude` inherits; the process's own when absent. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Test seam: replaces the process the SDK starts. */
  readonly spawnClaudeCodeProcess?: WorkerHooks["spawnClaudeCodeProcess"];
}

function accessRecord(access: AccessProfile): Readonly<Record<string, unknown>> {
  return { ...access };
}

export class ClaudeAdapter implements AgentAdapter {
  readonly name = "claude";
  private readonly options: ClaudeAdapterOptions;

  constructor(options: ClaudeAdapterOptions = {}) {
    this.options = options;
  }

  start(request: AgentStartRequest): Promise<AgentSession> {
    return Promise.resolve(this.open(request));
  }

  resume(request: AgentResumeRequest): Promise<AgentSession> {
    return Promise.resolve(this.open(request, request.sessionId));
  }

  private open(request: AgentStartRequest, resumeSession?: string): AgentSession {
    const options = this.options;
    const input: WorkerInput = {
      prompt: request.prompt,
      cwd: request.cwd,
      access: accessRecord(request.access),
      ...(options.command === undefined ? {} : { command: options.command }),
      ...(resumeSession === undefined ? {} : { resumeSession }),
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(options.effort === undefined ? {} : { effort: options.effort }),
      ...(options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns }),
      ...(options.budgetUsd === undefined ? {} : { budgetUsd: options.budgetUsd }),
      ...(options.bashTimeoutSecs === undefined ? {} : { bashTimeoutSecs: options.bashTimeoutSecs }),
      ...(options.useOwnSettings === undefined ? {} : { useOwnSettings: options.useOwnSettings }),
      ...(options.skills === undefined ? {} : { skills: options.skills }),
      ...(options.secretValues === undefined ? {} : { secretValues: options.secretValues }),
    };
    const hooks: WorkerHooks = {
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.spawnClaudeCodeProcess === undefined
        ? {}
        : { spawnClaudeCodeProcess: options.spawnClaudeCodeProcess }),
    };
    return createLocalSession({
      grants: request.access.grants,
      run: (io, cancel) =>
        runWorker(input, io as unknown as WorkerIo, cancel, hooks),
    });
  }
}

/** Creates a claude adapter with the given configuration. */
export function createClaudeAdapter(options: ClaudeAdapterOptions = {}): ClaudeAdapter {
  return new ClaudeAdapter(options);
}
