/**
 * The grok adapter: starts the user's own Grok Build CLI as an ACP server and
 * judges every permission request by the access profile. Grok carries only the
 * full access level; every deny becomes a `--deny` rule of its own.
 */

import { basename, dirname } from "node:path";
import type {
  AgentAdapter,
  AgentMcpServer,
  AgentModelError,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
  AgentUsage,
} from "../adapter.ts";
import {
  hasLiveAccess,
  liveAccess,
  readProfile,
  withDefaultAccess,
  type AccessProfile,
} from "../access/index.ts";
import { isRecord } from "../../platform/support.ts";
import { isPassingFailureMessage } from "../failures.ts";
import { DEFAULT_POLL_MS, watchDirectory } from "../../platform/watch.ts";
import { systemClock, type Clock } from "../../platform/process-group.ts";
import {
  GrantTracker,
  SessionRuntime,
} from "../runtime/session.ts";
import { directoryProblem } from "../runtime/process.ts";
import { acpMcpServersOf, mcpServersOf } from "../runtime/mcp.ts";
import {
  CANCEL_GRACE_MS,
  acpCountsOf,
  acpStageFailure,
  runAcpSession,
  type AcpEndMapping,
  type AcpUpdateTracker,
} from "../acp/session.ts";
import type { AcpEnd, AcpPermissionRequest } from "../acp/acp.ts";
import { grokDenyRules, grokGlobalArgs, grokRunEnv } from "./settings.ts";
import { grokVerdict, mapGrokCall, grokToolNameOf } from "./refusal.ts";

export * from "./settings.ts";
export * from "./refusal.ts";

/** The oldest Grok Build this adapter's ACP shapes were read from. */
export const GROK_FLOOR = "2.0.21";
/** Grok's own command that signs a person in. */
export const SIGN_IN_COMMAND = "grok login";
/** The reasoning levels Grok's `reasoning_effort` option offers. */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;

const SIGN_IN_HINT =
  /not logged in|not signed in|not authenticated|authentication required|run [`'"]?grok login/i;

/** Whether a message Grok wrote says the person is signed out. */
export function signedOutMessage(message: string): boolean {
  return SIGN_IN_HINT.test(message);
}

/** What an adapter may configure for every grok session it starts. */
export interface GrokAdapterOptions {
  /** The program and arguments that start grok; unset is `grok`. */
  readonly command?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly clock?: Clock | undefined;
  /** Watches the folder of a chat's level file; a test names its own to miss events. */
  readonly watchLevel?: typeof watchDirectory | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly secretValues?: readonly string[] | undefined;
  readonly cancelGraceMs?: number | undefined;
  /** A given MCP server or server name, for the run and its deny rules. */
  readonly mcpServers?: readonly (string | AgentMcpServer)[] | undefined;
  /** Tells the caller that a one-time permission was used; a false answer refuses it. */
  readonly useGrant?: ((waitId: string) => boolean | Promise<boolean>) | undefined;
}

function commandOf(setting: unknown): readonly string[] {
  if (setting === undefined) return ["grok"];
  if (
    !Array.isArray(setting) ||
    setting.length === 0 ||
    !setting.every((word) => typeof word === "string" && word.length > 0)
  ) {
    throw new Error("command must be a non-empty list of strings: the program and its arguments");
  }
  return setting.filter((word): word is string => typeof word === "string");
}

function usageOfMeta(meta: Readonly<Record<string, unknown>> | null): {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly cachedReadTokens?: number | undefined;
  readonly cachedWriteTokens?: number | undefined;
} | null {
  if (meta === null) return null;
  const usage = meta["usage"];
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

function countsOf(end: AcpEnd | undefined): {
  readonly input?: number | undefined;
  readonly output?: number | undefined;
  readonly cache_read?: number | undefined;
  readonly cache_write?: number | undefined;
} {
  if (end?.kind !== "stopped") return {};
  const usage = end.usage ?? usageOfMeta(end.meta);
  if (usage === null) return {};
  return {
    ...(usage.inputTokens === undefined ? {} : { input: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { output: usage.outputTokens }),
    ...(usage.cachedReadTokens == null ? {} : { cache_read: usage.cachedReadTokens }),
    ...(usage.cachedWriteTokens == null ? {} : { cache_write: usage.cachedWriteTokens }),
  };
}

function contextOf(end: AcpEnd | undefined): { readonly used: number } | undefined {
  if (end?.kind !== "stopped" || end.meta === null) return undefined;
  const used = end.meta["totalTokens"];
  if (typeof used !== "number" || !Number.isFinite(used) || used <= 0) return undefined;
  return { used: Math.round(used) };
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

function usageFor(end: AcpEnd | undefined, context: { readonly used: number } | undefined): AgentUsage | undefined {
  if (end?.kind !== "stopped") return undefined;
  const counts = countsOf(end);
  const usage: AgentUsage = {
    ...(counts.input === undefined ? {} : { inputTokens: counts.input }),
    ...(counts.output === undefined ? {} : { outputTokens: counts.output }),
    ...(counts.cache_read === undefined ? {} : { cacheReadTokens: counts.cache_read }),
    ...(counts.cache_write === undefined ? {} : { cacheWriteTokens: counts.cache_write }),
    costMicros: null,
    ...(context === undefined ? {} : { contextUsed: context.used }),
  };
  return usage;
}

function sessionIdOf(end: AcpEnd | undefined, resume: string | undefined): string | null {
  if (end?.kind === "stopped") return end.sessionId.length > 0 ? end.sessionId : (resume ?? null);
  if (end?.kind === "error") return end.sessionId ?? resume ?? null;
  return resume ?? null;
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
    void this.run(runtime, request, resumeSession);
    return runtime;
  }

  private async run(
    runtime: SessionRuntime,
    request: AgentStartRequest,
    resumeSession: string | undefined,
  ): Promise<void> {
    const now = this.options.now ?? Date.now;
    const clock = this.options.clock ?? systemClock;
    const secrets = this.options.secretValues ?? [];
    const read = readProfile(withDefaultAccess(request.access));
    if (!read.ok) {
      runtime.end("failed", {
        sessionId: resumeSession ?? null,
        message: `access.${read.message}`,
      });
      return;
    }
    const baseProfile = read.profile;
    const profile = liveAccess(baseProfile);
    const cwdProblem = directoryProblem(request.cwd);
    if (cwdProblem !== undefined) {
      runtime.end("failed", { sessionId: resumeSession ?? null, message: cwdProblem });
      return;
    }
    if (profile.level !== undefined && profile.level !== "full") {
      runtime.end("failed", {
        sessionId: resumeSession ?? null,
        message:
          "grok carries only the full access level: it runs some calls without asking, so a lower level cannot be enforced",
      });
      return;
    }
    if (profile.readOnly === true) {
      runtime.end("failed", {
        sessionId: resumeSession ?? null,
        message:
          "a read-only working directory cannot be enforced for grok: it runs some calls without asking, so a write there could pass",
      });
      return;
    }
    let command: readonly string[];
    try {
      command = commandOf(this.options.command);
    } catch (error) {
      runtime.end("failed", {
        sessionId: resumeSession ?? null,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const program = command[0] ?? "grok";
    let requestServers;
    try {
      requestServers = mcpServersOf(request);
    } catch (error) {
      runtime.end("failed", {
        sessionId: resumeSession ?? null,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const optionServers = this.options.mcpServers ?? [];
    const serverNames = [
      ...requestServers.filter((server) => server.name !== "operad").map((server) => server.name),
      ...optionServers
        .filter((entry): entry is string => typeof entry === "string")
        .filter((name) => name !== "operad"),
    ];
    const allServers = [
      ...requestServers,
      ...optionServers
        .filter((entry): entry is Exclude<typeof entry, string> => typeof entry !== "string")
        .filter((server) => !requestServers.some((existing) => existing.name === server.name)),
    ];
    let deny: readonly string[];
    try {
      deny = await grokDenyRules(profile, request.cwd, {
        signal: runtime.signal,
        ...(serverNames.length === 0 ? {} : { mcpServers: serverNames }),
      });
    } catch (error) {
      runtime.end("failed", {
        sessionId: resumeSession ?? null,
        message: `grok's deny rules could not be read from the access profile: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
      return;
    }
    if (runtime.stopped) {
      runtime.end("cancelled", { sessionId: resumeSession ?? null });
      return;
    }

    const model = request.model ?? this.options.model;
    const sequence = model === undefined && this.options.effort === undefined
      ? []
      : [
          ...(model === undefined
            ? []
            : [{ configId: "model", value: model }]),
          ...(this.options.effort === undefined
            ? []
            : [{ configId: "reasoning_effort", value: this.options.effort }]),
        ];

    const levelFile = hasLiveAccess(baseProfile) ? baseProfile.levelFile : undefined;
    let lowered: string | undefined;
    let stopLevelWatch: (() => void) | undefined;
    if (levelFile !== undefined) {
      const file = levelFile;
      const check = (): void => {
        if (runtime.finished || runtime.stopped || lowered !== undefined) return;
        const live = liveAccess(baseProfile);
        const below =
          live.level !== undefined && live.level !== "full"
            ? live.level
            : live.readOnly === true
              ? "read-only"
              : undefined;
        if (below === undefined) return;
        lowered = below;
        void runtime.stop();
      };
      // The watch is the fast path; a missed directory event is caught by the check on a timer.
      const stopWatch = (this.options.watchLevel ?? watchDirectory)(dirname(file), (name) => {
        if (name !== null && name !== basename(file)) return;
        check();
      });
      let timer: unknown;
      let polling = true;
      const poll = (): void => {
        timer = clock.setTimeout(() => {
          if (!polling) return;
          check();
          poll();
        }, DEFAULT_POLL_MS);
      };
      poll();
      stopLevelWatch = () => {
        polling = false;
        clock.clearTimeout(timer);
        stopWatch();
      };
    }

    await runAcpSession({
      runtime,
      cwd: request.cwd,
      prompt: request.prompt,
      profile,
      program,
      args: [...command.slice(1), ...grokGlobalArgs(deny), "agent", "--no-leader", "stdio"],
      env: { ...grokRunEnv(), ...(this.options.env ?? {}) },
      ...(sequence.length === 0 ? {} : { config: sequence }),
      ...(allServers.length === 0 ? {} : { mcpServers: acpMcpServersOf(allServers) }),
      ...(resumeSession === undefined ? {} : { resumeSession }),
      secrets,
      now,
      clock,
      ...(this.options.cancelGraceMs === undefined
        ? {}
        : { cancelGraceMs: this.options.cancelGraceMs }),
      mapCall: mapGrokCall,
      verdictOf: grokVerdict,
      useGrant: (waitId) => this.grants.use(waitId),
      usedGrants: new Set<string>(),
      onQuestion: async (request: AcpPermissionRequest): Promise<boolean | string> => {
        void request;
        return false;
      },
      onCleanup: () => {
        stopLevelWatch?.();
      },
      stopImmediately: () => lowered !== undefined,
      mapEnd: ({ end, exit, context, stopRequested, permissionRefused }): AcpEndMapping => {
        const sessionId = sessionIdOf(end, resumeSession);
        const endContext = contextOf(end) ?? context;
        if (lowered !== undefined) {
          return {
            reason: "failed",
            sessionId,
            message: `the chat's access level was lowered to ${lowered} while grok was running; grok runs some calls without asking, so the run was stopped`,
          };
        }
        if (stopRequested) {
          return { reason: "cancelled", sessionId };
        }
        if (end === undefined) {
          const tail = exit.stderrTail.trim();
          const message =
            `grok ended without a result (exit code ${exit.code ?? 0})` +
            (tail.length > 0 ? `: ${tail}` : "");
          return {
            reason: "failed",
            sessionId,
            message,
            ...(isPassingFailureMessage(message) ? { retryable: true } : {}),
          };
        }
        if (end.kind === "error") {
          const failed = acpStageFailure(end, resumeSession, "grok");
          const signedOut = signedOutMessage(end.error.message);
          const retryable = !signedOut && isPassingFailureMessage(end.error.message);
          return {
            reason: "failed",
            sessionId,
            message: failed.message,
            ...(retryable ? { retryable: true } : {}),
            ...(signedOut ? { signInCommand: SIGN_IN_COMMAND } : {}),
          };
        }
        const usage = usageFor(end, endContext);
        const refused = refusedCallOf(end);
        if (refused !== undefined) {
          if (!permissionRefused) {
            // Grok's own deny rule refused the call and ended the turn; the
            // client gave no permission answer, so the run ended normally.
            return {
              reason: "done",
              sessionId,
              ...(usage === undefined ? {} : { usage }),
            };
          }
          return {
            reason: "failed",
            sessionId,
            ...(usage === undefined ? {} : { usage }),
            message:
              refused.length > 0
                ? `grok ended the turn because the call ${refused} was refused`
                : "grok ended the turn because a call was refused",
          };
        }
        if (
          resumeSession !== undefined &&
          end.stopReason !== "cancelled" &&
          end.sessionId !== resumeSession
        ) {
          return {
            reason: "failed",
            sessionId,
            ...(usage === undefined ? {} : { usage }),
            message: `grok did not continue the session ${resumeSession}; it answered with ${
              end.sessionId.length > 0 ? end.sessionId : "no session"
            }`,
          };
        }
        if (end.stopReason === "end_turn") {
          return {
            reason: "done",
            sessionId,
            ...(usage === undefined ? {} : { usage }),
          };
        }
        if (end.stopReason === "cancelled") {
          return {
            reason: "cancelled",
            sessionId,
            ...(usage === undefined ? {} : { usage }),
          };
        }
        return {
          reason: "failed",
          sessionId,
          ...(usage === undefined ? {} : { usage }),
          message: `grok stopped with ${end.stopReason}`,
        };
      },
    });
  }
}

/** Creates a grok adapter with the given configuration. */
export function createGrokAdapter(options: GrokAdapterOptions = {}): GrokAdapter {
  return new GrokAdapter(options);
}

export default createGrokAdapter();
