/**
 * What a run of an ACP agent is made of before the agent starts, where it is
 * the same for each of them. Every function throws the message a run that
 * cannot start ends with.
 */

import type { AgentAdapter, AgentMcpServer, AgentResumeRequest, AgentSession, AgentStartRequest } from "../adapter.ts";
import { readProfile, withDefaultAccess, type AccessProfile } from "../access/index.ts";
import { messageOf } from "../../platform/support.ts";
import { systemClock, type Clock } from "../../platform/process-group.ts";
import { directoryProblem } from "../runtime/process.ts";
import { mcpServersOf } from "../runtime/mcp.ts";
import { GrantTracker, SessionRuntime } from "../runtime/session.ts";
import { runAcpSession, type AcpRunOptions } from "./session.ts";

/** What every ACP adapter may be configured with. */
export interface AcpAdapterOptions {
  readonly now?: (() => number) | undefined;
  readonly clock?: Clock | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly secretValues?: readonly string[] | undefined;
  readonly cancelGraceMs?: number | undefined;
  /** Tells the caller that a one-time permission was used; a false answer refuses it. */
  readonly useGrant?: ((waitId: string) => boolean | Promise<boolean>) | undefined;
}

/** The access profile of a request whose folder is there. */
export function acpProfileOf(request: AgentStartRequest): AccessProfile {
  const read = readProfile(withDefaultAccess(request.access));
  if (!read.ok) throw new Error(`access.${read.message}`);
  const problem = directoryProblem(request.cwd);
  if (problem !== undefined) throw new Error(problem);
  return read.profile;
}

/** The program and its arguments of a `command` setting; `program` when it is unset. */
export function acpCommandOf(setting: unknown, program: string): readonly [string, ...string[]] {
  if (setting === undefined) return [program];
  const words = Array.isArray(setting)
    ? setting.filter((word): word is string => typeof word === "string" && word.length > 0)
    : [];
  const [first, ...rest] = words;
  if (first === undefined || !Array.isArray(setting) || words.length !== setting.length) {
    throw new Error("command must be a non-empty list of strings: the program and its arguments");
  }
  return [first, ...rest];
}

/** The session settings that choose the model and the effort; `effortId` is the agent's name for the second. */
export function acpConfigOf(
  model: string | undefined,
  effort: string | undefined,
  effortId: string,
): NonNullable<AcpRunOptions["config"]> {
  return [
    ...(model === undefined ? [] : [{ configId: "model", value: model }]),
    ...(effort === undefined ? [] : [{ configId: effortId, value: effort }]),
  ];
}

/** The MCP servers of a run: the request's, then those of the adapter's own that no server of it is named as. */
export function acpServersOf(
  request: AgentStartRequest,
  own: readonly (string | AgentMcpServer)[] = [],
): readonly AgentMcpServer[] {
  const given = mcpServersOf(request);
  const named = new Set(given.map((server) => server.name));
  return [
    ...given,
    ...own.filter((entry): entry is AgentMcpServer => typeof entry !== "string" && !named.has(entry.name)),
  ];
}

type SharedRunOptions = Pick<
  AcpRunOptions,
  | "runtime"
  | "cwd"
  | "prompt"
  | "env"
  | "resumeSession"
  | "secrets"
  | "now"
  | "clock"
  | "cancelGraceMs"
  | "useGrant"
  | "usedGrants"
>;

/** What a run takes from its request and its adapter's options as they are. */
export function acpRunOf(
  runtime: SessionRuntime,
  request: AgentStartRequest,
  resumeSession: string | undefined,
  options: AcpAdapterOptions,
  grants: GrantTracker,
): SharedRunOptions {
  return {
    runtime,
    cwd: request.cwd,
    prompt: request.prompt,
    env: options.env,
    resumeSession,
    secrets: options.secretValues,
    now: options.now ?? Date.now,
    clock: options.clock ?? systemClock,
    cancelGraceMs: options.cancelGraceMs,
    useGrant: (waitId) => grants.use(waitId),
    usedGrants: new Set<string>(),
  };
}

/** Runs what `prepare` makes; a run that cannot be prepared fails with the message of what it threw. */
export async function startAcp(
  runtime: SessionRuntime,
  resumeSession: string | undefined,
  prepare: () => AcpRunOptions | Promise<AcpRunOptions>,
): Promise<void> {
  let options: AcpRunOptions;
  try {
    options = await prepare();
  } catch (error) {
    runtime.end("failed", { sessionId: resumeSession ?? null, message: messageOf(error) });
    return;
  }
  await runAcpSession(options);
}

/** The adapter of an ACP agent: each says whether it takes messages and what a run of it is made of. */
export abstract class AcpAdapter<Options extends AcpAdapterOptions & { readonly model?: string | undefined }>
  implements AgentAdapter
{
  abstract readonly name: string;
  protected readonly supportsMessages: boolean = false;
  protected options: Options;
  protected readonly grants: GrantTracker;

  constructor(options: Options) {
    this.options = options;
    this.grants = new GrantTracker(options.useGrant);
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

  private open(request: AgentStartRequest, resumeSession?: string): AgentSession {
    const runtime = new SessionRuntime({ supportsMessages: this.supportsMessages });
    void startAcp(runtime, resumeSession, () => this.prepare(runtime, request, resumeSession));
    return runtime;
  }

  protected abstract prepare(
    runtime: SessionRuntime,
    request: AgentStartRequest,
    resumeSession: string | undefined,
  ): AcpRunOptions | Promise<AcpRunOptions>;
}
