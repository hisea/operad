/**
 * The agy adapter: starts the user's own Antigravity CLI as an ACP server in a
 * temporary Gemini directory whose settings carry the profile's path rules. A
 * read-only run gets its own agent there, whose tools all read or ask.
 */

import { randomBytes } from "node:crypto";
import type {
  AgentAdapter,
  AgentMcpServer,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
  AgentUsage,
} from "../adapter.ts";
import {
  readProfile,
  withDefaultAccess,
} from "../access/index.ts";
import type { AccessLevel } from "../access/index.ts";
import { systemClock, type Clock } from "../../platform/process-group.ts";
import { isPassingFailureMessage } from "../failures.ts";
import {
  GrantTracker,
  SessionRuntime,
} from "../runtime/session.ts";
import { directoryProblem } from "../runtime/process.ts";
import { acpMcpServersOf, mcpServersOf } from "../runtime/mcp.ts";
import {
  acpStageFailure,
  runAcpSession,
  type AcpEndMapping,
} from "../acp/session.ts";
import type { AcpEnd, AcpPermissionRequest } from "../acp/acp.ts";
import { mapAgyCall, agyVerdict } from "./refusal.ts";
import { agyReadOnlyMarker, createAgySettingsDir, removeAgySettingsDir, type AgyReadOnlyAgent } from "./settings.ts";
import { AGY_TOOL_TABLE, readOnlyToolsProblem } from "./tools.ts";

export * from "./settings.ts";
export * from "./refusal.ts";
export * from "./tools.ts";

/** The oldest Antigravity this adapter's ACP shapes were read from. */
export const AGY_FLOOR = "1.5.30";
/** Antigravity's own command that signs a person in. */
export const SIGN_IN_COMMAND = "agy login";
/** The access levels agy carries: `plan` runs read-only, and `full` asks for nothing; the levels between cannot be enforced. */
export const ACCESS_LEVELS_CARRIED: readonly AccessLevel[] = ["plan", "full"];
/** The reasoning levels Antigravity's `thought_level` option offers. */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;

const SIGN_IN_HINT =
  /please sign in|not currently signed in|not signed in|authentication required|run [`'"]?agy login|sign in to view/i;

/** The one follow-up prompt a turn that ended with no answer gets. */
export const NO_ANSWER_FOLLOW_UP =
  "Your last turn gave no answer. Write your final answer now, without running any more tools.";
/** The one line a run fails with when the agent ended without an answer. */
export const NO_ANSWER_MESSAGE = "the agent ended without an answer";

/** Whether a message Antigravity wrote says the person is signed out. */
export function signedOutMessage(message: string): boolean {
  return SIGN_IN_HINT.test(message);
}

/** What an adapter may configure for every agy session it starts. */
export interface AgyAdapterOptions {
  /** The program and arguments that start agy; unset is `agy`. */
  readonly command?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly clock?: Clock | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly secretValues?: readonly string[] | undefined;
  readonly cancelGraceMs?: number | undefined;
  /** The user's Gemini directory to mirror for a run's settings; a test names its own. */
  readonly geminiDir?: string | undefined;
  readonly mcpServers?: readonly (string | AgentMcpServer)[] | undefined;
  /** Tells the caller that a one-time permission was used; a false answer refuses it. */
  readonly useGrant?: ((waitId: string) => boolean | Promise<boolean>) | undefined;
  /**
   * The person's narrower tool list for a read-only run (`agents.agy.readOnlyTools`
   * in `agents.json`); unset uses the list in `agy-tools.json`. A list naming an
   * unheld or unknown tool fails the run before agy starts.
   */
  readonly readOnlyTools?: readonly string[] | undefined;
}

function commandOf(setting: unknown): readonly string[] {
  if (setting === undefined) return ["agy"];
  if (
    !Array.isArray(setting) ||
    setting.length === 0 ||
    !setting.every((word) => typeof word === "string" && word.length > 0)
  ) {
    throw new Error("command must be a non-empty list of strings: the program and its arguments");
  }
  return setting.filter((word): word is string => typeof word === "string");
}

function usageFor(
  end: AcpEnd | undefined,
  context: { readonly used: number; readonly window?: number } | undefined,
): AgentUsage | undefined {
  if (end?.kind !== "stopped") return undefined;
  const usage = end.usage;
  return {
    ...(usage?.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
    ...(usage?.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
    ...(usage?.cachedReadTokens == null ? {} : { cacheReadTokens: usage.cachedReadTokens }),
    ...(usage?.cachedWriteTokens == null ? {} : { cacheWriteTokens: usage.cachedWriteTokens }),
    costMicros: null,
    ...(context === undefined ? {} : { contextUsed: context.used }),
    ...(context?.window === undefined ? {} : { contextWindow: context.window }),
  };
}

function sessionIdOf(end: AcpEnd | undefined, resume: string | undefined): string | null {
  if (end?.kind === "stopped") return end.sessionId.length > 0 ? end.sessionId : (resume ?? null);
  if (end?.kind === "error") return end.sessionId ?? resume ?? null;
  return resume ?? null;
}

/** The agy adapter. */
export class AgyAdapter implements AgentAdapter {
  readonly name = "agy";
  private options: AgyAdapterOptions;
  private readonly grants: GrantTracker;

  constructor(options: AgyAdapterOptions = {}) {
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
    // The plan level is the read-only run: the profile says it either way.
    const profile = read.profile.level === "plan" ? { ...read.profile, readOnly: true } : read.profile;
    const cwdProblem = directoryProblem(request.cwd);
    if (cwdProblem !== undefined) {
      runtime.end("failed", { sessionId: resumeSession ?? null, message: cwdProblem });
      return;
    }
    const readOnly = profile.readOnly === true;
    if (!readOnly && profile.level !== undefined && !ACCESS_LEVELS_CARRIED.includes(profile.level)) {
      runtime.end("failed", {
        sessionId: resumeSession ?? null,
        message:
          "agy carries only the full access level and readOnly, and cannot enforce a lower level",
      });
      return;
    }
    if (readOnly && resumeSession !== undefined) {
      // A loaded session keeps the agent it was opened with, whatever
      // `--agent` names, so a read-only one cannot be checked again.
      runtime.end("failed", {
        sessionId: resumeSession,
        message: "agy cannot continue a session under readOnly; start a new one",
      });
      return;
    }
    let readOnlyAgent: AgyReadOnlyAgent | undefined;
    if (readOnly) {
      const table = AGY_TOOL_TABLE;
      const tools = this.options.readOnlyTools ?? table.readOnlyAgent.tools;
      if (this.options.readOnlyTools !== undefined) {
        // The person's list narrows the shipped one; an unheld or unknown tool is refused.
        const problem = readOnlyToolsProblem(tools, table, "agents.agy.readOnlyTools");
        if (problem !== undefined) {
          runtime.end("failed", { sessionId: null, message: problem });
          return;
        }
      }
      readOnlyAgent = {
        // A name a project cannot guess, so no agent of its own takes its place.
        name: `operad-read-only-${randomBytes(8).toString("hex")}`,
        description: table.readOnlyAgent.description,
        instructions: table.readOnlyAgent.instructions,
        tools,
      };
    }
    const agentName = readOnlyAgent?.name;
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
    const program = command[0] ?? "agy";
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
    const optionServers = (this.options.mcpServers ?? []).filter(
      (entry): entry is AgentMcpServer => typeof entry !== "string",
    );
    const allServers = [
      ...requestServers,
      ...optionServers.filter(
        (server) => !requestServers.some((existing) => existing.name === server.name),
      ),
    ];
    let settingsDir: string;
    try {
      settingsDir = await createAgySettingsDir(profile, {
        ...(this.options.geminiDir === undefined
          ? {}
          : { geminiDir: this.options.geminiDir }),
        cwd: request.cwd,
        signal: runtime.signal,
        ...(readOnlyAgent === undefined ? {} : { readOnlyAgent }),
      });
    } catch (error) {
      runtime.end("failed", {
        sessionId: resumeSession ?? null,
        message: `agy's permission settings could not be prepared: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
      return;
    }
    if (runtime.stopped) {
      await removeAgySettingsDir(settingsDir, this.options.geminiDir);
      runtime.end("cancelled", { sessionId: resumeSession ?? null });
      return;
    }

    const model = request.model ?? this.options.model;
    const effort = request.effort ?? this.options.effort;
    const sequence =
      model === undefined && effort === undefined
        ? []
        : [
            ...(model === undefined
              ? []
              : [{ configId: "model", value: model }]),
            ...(effort === undefined
              ? []
              : [{ configId: "thought_level", value: effort }]),
          ];

    await runAcpSession({
      runtime,
      cwd: request.cwd,
      prompt: request.prompt,
      profile,
      program,
      args: [
        ...command.slice(1),
        "acp",
        "--disable-telemetry",
        "--gemini-dir",
        settingsDir,
        ...(agentName === undefined ? [] : ["--agent", agentName]),
      ],
      ...(agentName === undefined ? {} : { requireCommand: agyReadOnlyMarker(agentName) }),
      ...(this.options.env === undefined ? {} : { env: this.options.env }),
      ...(sequence.length === 0 ? {} : { config: sequence }),
      ...(allServers.length === 0 ? {} : { mcpServers: acpMcpServersOf(allServers) }),
      ...(resumeSession === undefined ? {} : { resumeSession }),
      secrets,
      now,
      clock,
      followUpWithoutText: NO_ANSWER_FOLLOW_UP,
      ...(this.options.cancelGraceMs === undefined
        ? {}
        : { cancelGraceMs: this.options.cancelGraceMs }),
      mapCall: mapAgyCall,
      verdictOf: agyVerdict,
      useGrant: (waitId) => this.grants.use(waitId),
      usedGrants: new Set<string>(),
      onQuestion: async (request: AcpPermissionRequest): Promise<boolean | string> => {
        void request;
        return false;
      },
      onCleanup: async () => {
        await removeAgySettingsDir(settingsDir, this.options.geminiDir);
      },
      mapEnd: ({ end, exit, text, context, stopRequested }): AcpEndMapping => {
        const sessionId = sessionIdOf(end, resumeSession);
        if (stopRequested) return { reason: "cancelled", sessionId };
        if (end === undefined) {
          const tail = exit.stderrTail.trim();
          const message =
            `agy ended without a result (exit code ${exit.code ?? 0})` +
            (tail.length > 0 ? `: ${tail}` : "");
          return {
            reason: "failed",
            sessionId,
            message,
            ...(isPassingFailureMessage(message) ? { retryable: true } : {}),
          };
        }
        if (end.kind === "error") {
          const failed = acpStageFailure(end, resumeSession, "agy");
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
        const usage = usageFor(end, context);
        if (
          resumeSession !== undefined &&
          end.stopReason !== "cancelled" &&
          end.sessionId !== resumeSession
        ) {
          return {
            reason: "failed",
            sessionId,
            ...(usage === undefined ? {} : { usage }),
            message: `agy did not continue the session ${resumeSession}; it answered with ${
              end.sessionId.length > 0 ? end.sessionId : "no session"
            }`,
          };
        }
        if (end.stopReason === "end_turn") {
          if (text.trim().length === 0) {
            return {
              reason: "failed",
              sessionId,
              ...(usage === undefined ? {} : { usage }),
              message: NO_ANSWER_MESSAGE,
            };
          }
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
          message: `agy stopped with ${end.stopReason}`,
        };
      },
    });
  }
}

/** Creates an agy adapter with the given configuration. */
export function createAgyAdapter(options: AgyAdapterOptions = {}): AgyAdapter {
  return new AgyAdapter(options);
}

export default createAgyAdapter();
