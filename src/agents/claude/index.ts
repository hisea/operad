/**
 * The claude adapter: runs sessions through the Claude Agent SDK and the
 * user's own `claude` command, enforcing the access profile on every tool call.
 */

import type {
  AgentAdapter,
  AgentMcpServer,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
} from "../adapter.ts";
import { createLocalSession, createRefusedSession } from "../worker/local.ts";
import { messageOf } from "../../platform/support.ts";
import { mcpServersOf } from "../runtime/mcp.ts";
import { workerEnvironmentEntries } from "../worker/environment.ts";
import {
  createWorkerProcessSession,
  type WorkerProcessProgram,
} from "../worker/process-session.ts";
import { runWorker, type WorkerHooks } from "./worker.ts";
import type { WorkerIo } from "./worker.ts";
import { EFFORT_LEVELS, type WorkerEffort, type WorkerInput } from "./protocol.ts";
import type { ImageInput } from "../worker/images.ts";

export { EFFORT_LEVELS, DEFAULT_BASH_TIMEOUT_SECS, claudeContextWindow } from "./protocol.ts";
export type { WorkerEffort, WorkerInput, WorkerLine } from "./protocol.ts";
export { findClaude, DEFAULT_CLAUDE_COMMAND, ClaudeNotFoundError } from "./claude-install.ts";
export * from "./access.ts";

function effortOf(value: string | undefined): WorkerEffort | undefined {
  return EFFORT_LEVELS.find((level) => level === value);
}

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
  readonly images?: readonly ImageInput[] | undefined;
  readonly secretValues?: readonly string[] | undefined;
  /** The clock for tool call times, in epoch milliseconds. */
  readonly now?: (() => number) | undefined;
  /** The environment the started `claude` inherits; the process's own when absent. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Test seam: replaces the process the SDK starts. */
  readonly spawnClaudeCodeProcess?: WorkerHooks["spawnClaudeCodeProcess"];
  /** Tells the caller that a one-time permission was used; a false answer refuses it. */
  readonly useGrant?: ((waitId: string) => boolean | Promise<boolean>) | undefined;
  /** Test seam: replaces the worker child program. */
  readonly workerProgram?: WorkerProcessProgram | undefined;
}

export class ClaudeAdapter implements AgentAdapter {
  readonly name = "claude";
  private options: ClaudeAdapterOptions;
  private readonly usedGrants = new Set<string>();

  constructor(options: ClaudeAdapterOptions = {}) {
    this.options = options;
  }

  setModel(model: string | undefined): void {
    this.options = { ...this.options, model };
  }

  start(request: AgentStartRequest): Promise<AgentSession> {
    return Promise.resolve(this.open(request));
  }

  resume(request: AgentResumeRequest): Promise<AgentSession> {
    return Promise.resolve(this.open(request, request.sessionId));
  }

  private async grantUsed(waitId: string): Promise<boolean> {
    if (this.usedGrants.has(waitId)) return false;
    if (this.options.useGrant !== undefined) {
      try {
        if (!(await this.options.useGrant(waitId))) return false;
      } catch {
        return false;
      }
    }
    this.usedGrants.add(waitId);
    return true;
  }

  private open(request: AgentStartRequest, resumeSession?: string): AgentSession {
    const options = this.options;
    let mcpServers: readonly AgentMcpServer[];
    try {
      mcpServers = mcpServersOf(request);
    } catch (error) {
      return createRefusedSession(messageOf(error), resumeSession ?? null);
    }
    const model = request.model ?? options.model;
    const effort = effortOf(request.effort) ?? options.effort;
    const skills = request.skills ?? options.skills;
    const input: WorkerInput = {
      prompt: request.prompt,
      cwd: request.cwd,
      access: request.access,
      ...(mcpServers.length === 0 ? {} : { mcpServers }),
      ...(options.command === undefined ? {} : { command: options.command }),
      ...(resumeSession === undefined ? {} : { resumeSession }),
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns }),
      ...(options.budgetUsd === undefined ? {} : { budgetUsd: options.budgetUsd }),
      ...(options.bashTimeoutSecs === undefined ? {} : { bashTimeoutSecs: options.bashTimeoutSecs }),
      ...(options.useOwnSettings === undefined ? {} : { useOwnSettings: options.useOwnSettings }),
      ...(skills === undefined ? {} : { skills }),
      ...(options.images === undefined ? {} : { images: options.images }),
      ...(options.secretValues === undefined ? {} : { secretValues: options.secretValues }),
    };
    const entries = workerEnvironmentEntries(options.env, input);
    const localEnv: Readonly<Record<string, string | undefined>> | undefined =
      options.env === undefined && entries.length === 0
        ? undefined
        : (() => {
            const merged: Record<string, string | undefined> = { ...process.env };
            for (const [name, value] of entries) {
              if (value === undefined) delete merged[name];
              else merged[name] = value;
            }
            return merged;
          })();
    const hooks: WorkerHooks = {
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(localEnv === undefined ? {} : { env: localEnv }),
      ...(options.spawnClaudeCodeProcess === undefined
        ? {}
        : { spawnClaudeCodeProcess: options.spawnClaudeCodeProcess }),
    };
    const local = options.spawnClaudeCodeProcess !== undefined;
    if (local) {
      return createLocalSession({
        grants: request.access.grants,
        useGrant: (waitId) => this.grantUsed(waitId),
        run: (io, cancel) =>
          runWorker(input, io as unknown as WorkerIo, cancel, hooks),
      });
    }
    return createWorkerProcessSession({
      agent: "claude",
      input,
      cwd: request.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      useGrant: (waitId) => this.grantUsed(waitId),
      ...(options.workerProgram === undefined ? {} : { workerProgram: options.workerProgram }),
    });
  }
}

/** Creates a claude adapter with the given configuration. */
export function createClaudeAdapter(options: ClaudeAdapterOptions = {}): ClaudeAdapter {
  return new ClaudeAdapter(options);
}
