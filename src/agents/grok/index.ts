/**
 * The grok adapter: starts the user's own Grok Build CLI as an ACP server and
 * judges every permission request by the access profile. Grok carries only the
 * full access level; every deny becomes a `--deny` rule of its own.
 */

import type {
  AgentAdapter,
  AgentMcpServer,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
  AgentUsage,
} from "../adapter.ts";
import { liveAccess, type AccessLevel, type AccessProfile } from "../access/index.ts";
import { isRecord, messageOf } from "../../platform/support.ts";
import type { watchDirectory } from "../../platform/watch.ts";
import { watchLevel } from "../runtime/level-watch.ts";
import { acpMcpServersOf, mcpServersOf } from "../runtime/mcp.ts";
import { GrantTracker, SessionRuntime } from "../runtime/session.ts";
import type { AcpEnd } from "../acp/acp.ts";
import {
  acpEndOf,
  acpSessionIdOf,
  acpUsageOf,
  type AcpContext,
  type AcpCounts,
  type AcpEndRules,
  type AcpStopped,
  type AcpTurnFailure,
} from "../acp/end.ts";
import type { AcpRunOptions } from "../acp/session.ts";
import {
  acpCommandOf,
  acpConfigOf,
  acpProfileOf,
  acpRunOf,
  acpServersOf,
  startAcp,
  type AcpAdapterOptions,
} from "../acp/start.ts";
import { grokDenyRules, grokGlobalArgs, grokRunEnv } from "./settings.ts";
import { grokVerdict, mapGrokCall } from "./refusal.ts";

export * from "./settings.ts";
export * from "./refusal.ts";

/** The oldest Grok Build this adapter's ACP shapes were read from. */
export const GROK_FLOOR = "2.0.21";
/** Grok's own command that signs a person in. */
export const SIGN_IN_COMMAND = "grok login";
/** The access levels Grok carries: it runs some calls without asking, so only `full` can be enforced. */
export const ACCESS_LEVELS_CARRIED: readonly AccessLevel[] = ["full"];
/** The reasoning levels Grok's `reasoning_effort` option offers. */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;

const SIGN_IN_HINT =
  /not logged in|not signed in|not authenticated|authentication required|run [`'"]?grok login/i;

/** Whether a message Grok wrote says the person is signed out. */
export function signedOutMessage(message: string): boolean {
  return SIGN_IN_HINT.test(message);
}

/** What an adapter may configure for every grok session it starts. */
export interface GrokAdapterOptions extends AcpAdapterOptions {
  /** The program and arguments that start grok; unset is `grok`. */
  readonly command?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  /** Watches the folder of a chat's level file; a test names its own to miss events. */
  readonly watchLevel?: typeof watchDirectory | undefined;
  /** A given MCP server or server name, for the run and its deny rules. */
  readonly mcpServers?: readonly (string | AgentMcpServer)[] | undefined;
}

/** The token counts Grok writes in the answer's `_meta` when it gives no usage of its own. */
function usageOfMeta(meta: Readonly<Record<string, unknown>> | null): AcpCounts | null {
  const usage = meta?.["usage"];
  if (!isRecord(usage)) return null;
  const number = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  return {
    inputTokens: number(usage["inputTokens"]),
    outputTokens: number(usage["outputTokens"]),
    cachedReadTokens: number(usage["cachedReadTokens"]),
    cachedWriteTokens: number(usage["cacheCreationTokens"]),
  };
}

/** The context Grok's answer tells of; Grok names no window. */
function contextOf(end: AcpStopped): AcpContext | undefined {
  const used = end.meta?.["totalTokens"];
  if (typeof used !== "number" || !Number.isFinite(used) || used <= 0) return undefined;
  return { used: Math.round(used) };
}

function usageOf(end: AcpStopped, told: AcpContext | undefined): AgentUsage {
  const context = contextOf(end) ?? told;
  return acpUsageOf(end.usage ?? usageOfMeta(end.meta), context === undefined ? undefined : { used: context.used });
}

/** The call Grok says ended its turn when a permission was refused. */
export function refusedCallOf(end: AcpEnd | undefined): string | undefined {
  if (
    end?.kind !== "stopped" ||
    end.stopReason !== "cancelled" ||
    end.meta === null
  ) {
    return undefined;
  }
  if (end.meta["cancellationCategory"] !== "PermissionRejected") return undefined;
  const context = end.meta["cancellationContext"];
  if (isRecord(context)) {
    const tool = context["tool_name"];
    if (typeof tool === "string" && tool.length > 0) return tool;
  }
  return "";
}

/** Grok ends a turn itself when a call was refused, and says so as a cancel. */
function refusedTurn(end: AcpStopped): AcpTurnFailure | undefined {
  const refused = refusedCallOf(end);
  if (refused === undefined) return undefined;
  const call = refused.length > 0 ? `the call ${refused}` : "a call";
  return { message: `grok ended the turn because ${call} was refused` };
}

/** Refuses a profile Grok cannot carry. */
function checkAccess(profile: AccessProfile): void {
  if (profile.level !== undefined && !ACCESS_LEVELS_CARRIED.includes(profile.level)) {
    throw new Error(
      "grok carries only the full access level: it runs some calls without asking, so a lower level cannot be enforced",
    );
  }
  if (profile.readOnly === true) {
    throw new Error(
      "a read-only working directory cannot be enforced for grok: it runs some calls without asking, so a write there could pass",
    );
  }
}

/** The grok adapter. */
export class GrokAdapter implements AgentAdapter {
  readonly name = "grok";
  private options: GrokAdapterOptions;
  private readonly grants: GrantTracker;

  constructor(options: GrokAdapterOptions = {}) {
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
    const runtime = new SessionRuntime({ supportsMessages: false });
    void startAcp(runtime, resumeSession, () => this.prepare(runtime, request, resumeSession));
    return runtime;
  }

  private async prepare(
    runtime: SessionRuntime,
    request: AgentStartRequest,
    resumeSession: string | undefined,
  ): Promise<AcpRunOptions> {
    const { options } = this;
    const baseProfile = acpProfileOf(request);
    const profile = liveAccess(baseProfile);
    checkAccess(profile);
    const [program, ...words] = acpCommandOf(options.command, "grok");
    const servers = acpServersOf(request, options.mcpServers);
    const deny = await this.denyRules(runtime, request, profile);
    const shared = acpRunOf(runtime, request, resumeSession, options, this.grants);
    const level = watchLevel({ runtime, profile: baseProfile, clock: shared.clock, watch: options.watchLevel });
    const rules: AcpEndRules = {
      agent: "grok",
      resumeSession,
      signIn: { command: SIGN_IN_COMMAND, said: signedOutMessage },
      usage: usageOf,
      failed: refusedTurn,
    };
    return {
      ...shared,
      profile,
      program,
      args: [...words, ...grokGlobalArgs(deny), "agent", "--no-leader", "stdio"],
      env: { ...grokRunEnv(), ...options.env },
      config: acpConfigOf(request.model ?? options.model, request.effort ?? options.effort, "reasoning_effort"),
      mcpServers: acpMcpServersOf(servers),
      mapCall: mapGrokCall,
      verdictOf: grokVerdict,
      onCleanup: () => level.stop(),
      stopImmediately: () => level.lowered !== undefined,
      mapEnd: (run) =>
        level.lowered === undefined
          ? acpEndOf(rules, run)
          : {
              reason: "failed",
              sessionId: acpSessionIdOf(run.end, resumeSession),
              message: `the chat's access level was lowered to ${level.lowered} while grok was running; grok runs some calls without asking, so the run was stopped`,
            },
    };
  }

  /** The profile's denies as Grok's own rules, for the tools of the servers it is given too. */
  private async denyRules(
    runtime: SessionRuntime,
    request: AgentStartRequest,
    profile: AccessProfile,
  ): Promise<readonly string[]> {
    // An adapter's own server counts by its name only when it is given as a name.
    const named = (this.options.mcpServers ?? []).filter((entry): entry is string => typeof entry === "string");
    const mcpServers = [...mcpServersOf(request).map((server) => server.name), ...named].filter(
      (name) => name !== "operad",
    );
    try {
      return await grokDenyRules(profile, request.cwd, {
        signal: runtime.signal,
        ...(mcpServers.length === 0 ? {} : { mcpServers }),
      });
    } catch (error) {
      throw new Error(`grok's deny rules could not be read from the access profile: ${messageOf(error)}`);
    }
  }
}

/** Creates a grok adapter with the given configuration. */
export function createGrokAdapter(options: GrokAdapterOptions = {}): GrokAdapter {
  return new GrokAdapter(options);
}

export default createGrokAdapter();
