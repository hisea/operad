/**
 * The codex adapter: starts the user's own `codex app-server` and speaks its
 * JSON-RPC over stdio, enforcing the access profile on approval requests.
 */

import { closeSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import type {
  AgentAdapter,
  AgentEvent,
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
  summarizeCall,
  withDefaultAccess,
  type AccessProfile,
} from "../access/index.ts";
import { isRecord } from "../../platform/support.ts";
import { isPassingFailureMessage } from "../failures.ts";
import { findProgram } from "../../platform/command-program.ts";
import { systemClock, type Clock } from "../../platform/process-group.ts";
import { DEFAULT_POLL_MS, watchDirectory } from "../../platform/watch.ts";
import { AgentProcess, directoryProblem, type AgentProcessExit } from "../runtime/process.ts";
import {
  GrantTracker,
  SessionRuntime,
} from "../runtime/session.ts";
import { mcpServersOf } from "../runtime/mcp.ts";
import { askQuestions, answerFor, isSkipped } from "../runtime/question-form.ts";
import {
  AppServerClient,
  personQuestions,
  type AppServerEnd,
  type AppServerError,
  type AppServerQuestionAnswers,
} from "./app-server.ts";
import type { AccessLevel } from "../access/index.ts";
import { decideAccess } from "./access.ts";
import { CodexEvents } from "./events.ts";

/** The sandbox a run uses: write access to the worktree and nothing outside it. */
export const SANDBOX_MODE = "workspace-write";

/** The approval policy that makes Codex ask operad instead of deciding. */
export const APPROVAL_POLICY = "on-request";

/** The access levels Codex carries: it runs inside its own workspace sandbox, so only `full` can be enforced. */
export const ACCESS_LEVELS_CARRIED: readonly AccessLevel[] = ["full"];

/** The reasoning efforts Codex knows. */
export const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh"] as const;

/** How long `codex app-server` has to answer `turn/interrupt` before it is ended. */
export const CANCEL_GRACE_MS = 10_000;

export const CODEX_FLOOR = "0.166.0";

/** How much of a command's file is read to see whether its shebang names node. */
const CODEX_HEAD_BYTES = 128;

function codexFileHead(path: string): string {
  const descriptor = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(CODEX_HEAD_BYTES);
    const read = readSync(descriptor, bytes, 0, CODEX_HEAD_BYTES, 0);
    return bytes.subarray(0, read).toString("utf8");
  } finally {
    closeSync(descriptor);
  }
}

/** The command that starts the user's app-server when no command is configured. */
export function defaultCodexCommand(
  path: string | undefined = process.env.PATH,
): readonly string[] {
  const key = path ?? "";
  const bun = Bun.which("bun", { PATH: key }) ?? process.execPath;
  const found = findProgram("codex", {
    platform: process.platform,
    path: key,
    cwd: process.cwd(),
    scriptRunner: bun,
  });
  if (found === undefined) {
    throw new Error(
      "no `codex` was found on PATH; install Codex or set the command option",
    );
  }
  const real = realpathSync(found.path);
  if (found.argv.length > 1) {
    return [...found.argv.map((word) => (word === found.path ? real : word)), "app-server"];
  }
  let command: readonly string[] = [real, "app-server"];
  try {
    const head = codexFileHead(real).split("\n")[0] ?? "";
    if (head.startsWith("#!") && head.includes("node")) {
      command = [bun, real, "app-server"];
    }
  } catch {
    // A native binary is not text.
  }
  return command;
}

function commandOf(setting: unknown): readonly string[] {
  if (setting === undefined) return defaultCodexCommand();
  if (
    !Array.isArray(setting) ||
    setting.length === 0 ||
    !setting.every((word) => typeof word === "string" && word.length > 0)
  ) {
    throw new Error("command must be a non-empty list of strings: the program and its arguments");
  }
  return setting.filter((word): word is string => typeof word === "string");
}

/** The Codex error info of an error: a string, or the key of an object. */
function errorInfo(error: AppServerError): string | undefined {
  const data = error.data;
  if (!isRecord(data)) return undefined;
  const info = data["codexErrorInfo"];
  if (typeof info === "string") return info;
  if (isRecord(info)) return Object.keys(info)[0];
  return undefined;
}

function errorText(error: AppServerError): string {
  const data = error.data;
  if (isRecord(data) && typeof data["message"] === "string" && data["message"].length > 0) {
    return data["message"];
  }
  return error.message;
}

interface LegacyModelError {
  readonly kind: string;
  readonly status: number | null;
  readonly retry_after_secs: number | null;
}

/** How one app-server error ends the step. */
export interface Failure {
  readonly reason: string;
  readonly message: string;
  readonly retryable?: true | undefined;
  readonly modelError?: LegacyModelError;
  readonly signInCommand?: string;
}

const PASSING_INFO = new Set([
  "serverOverloaded",
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "internalServerError",
]);

function passingFailure(info: string | undefined, message: string, usage = false): boolean {
  if (usage) return false;
  if (info !== undefined && PASSING_INFO.has(info)) return true;
  return isPassingFailureMessage(message);
}

const UNAVAILABLE = /\b429\b|\b(?:503|529)\b|overloaded|rate[ _-]?limit|too many requests/i;
const USAGE_LIMIT =
  /usage[ _-]?limit|quota|exceeded your (?:current )?(?:usage|plan|quota)|insufficient[ _-]credit|out of credits/i;
const RETRY_AFTER =
  /\b(?:retry[- ]after|try again (?:in|after)|retry in|available(?: again)? in|resets? in)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|mo(?:nths?)?)?(?![a-z])/i;

function retryAfterSecs(message: string): number | undefined {
  const found = RETRY_AFTER.exec(message);
  if (found === null) return undefined;
  const unit = found[2];
  if (unit === undefined && /^\s*[a-z]/i.test(message.slice(found.index + found[0].length))) {
    return undefined;
  }
  const value = Number(found[1]);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const unitName = (unit ?? "s").toLowerCase();
  const factor =
    unitName.startsWith("millisecond") || unitName === "ms"
      ? 1 / 1000
      : unitName.startsWith("min") || unitName === "m"
        ? 60
        : unitName.startsWith("h")
          ? 60 * 60
          : unitName.startsWith("mo")
            ? 30 * 24 * 60 * 60
            : unitName.startsWith("w")
              ? 7 * 24 * 60 * 60
              : unitName.startsWith("d")
                ? 24 * 60 * 60
                : 1;
  const seconds = Math.ceil(value * factor);
  return seconds > 0 ? seconds : undefined;
}

function modelErrorFrom(kind: string, message: string): LegacyModelError {
  const status = /\b(429|503|529)\b/.exec(message);
  return {
    kind,
    status: status === null ? null : Number(status[1]),
    retry_after_secs: retryAfterSecs(message) ?? null,
  };
}

function modelErrorOf(message: string): LegacyModelError {
  const status = /\b(429|503|529)\b/.exec(message);
  let kind = "protocol";
  if (USAGE_LIMIT.test(message)) kind = "usage_limit";
  else if (UNAVAILABLE.test(message)) kind = "unavailable";
  return {
    kind,
    status: status === null ? null : Number(status[1]),
    retry_after_secs: retryAfterSecs(message) ?? null,
  };
}

function modelFailure(info: string | undefined, message: string): Failure | undefined {
  if (
    info === "usageLimitExceeded" ||
    info === "rateLimitExceeded" ||
    info === "contextWindowExceeded" ||
    info === "sessionBudgetExceeded"
  ) {
    return { reason: "model_error", message, modelError: modelErrorFrom("usage_limit", message) };
  }
  if (
    info === "serverOverloaded" ||
    info === "modelNotFound" ||
    info === "flexUnavailable" ||
    info === "policyCapacityUnavailable"
  ) {
    return { reason: "model_error", message, modelError: modelErrorFrom("unavailable", message) };
  }
  if (info === "unauthorized") {
    return {
      reason: "not_logged_in",
      message: "Codex is not logged in; run `codex login` first",
      signInCommand: "codex login",
    };
  }
  return undefined;
}

/** Maps an app-server failure to the step's failure. */
export function failureOf(end: AppServerEnd, model: string | undefined): Failure {
  if (end.kind === "error") {
    if (end.otherSession !== undefined) {
      return {
        reason: "session_missing",
        message: `codex did not continue the session ${end.sessionId}; it answered with ${end.otherSession}`,
      };
    }
    const info = errorInfo(end.error);
    const message = errorText(end.error);
    const mapped = modelFailure(info, message);
    if (mapped !== undefined) {
      const retryable =
        mapped.reason === "model_error" &&
        info !== "modelNotFound" &&
        info !== "usageLimitExceeded" &&
        info !== "rateLimitExceeded" &&
        info !== "contextWindowExceeded" &&
        info !== "sessionBudgetExceeded" &&
        passingFailure(info, message);
      if (mapped.reason === "model_error" && end.stage === "session" && model !== undefined) {
        return {
          ...mapped,
          message: `Codex does not offer the model ${model}: ${message}`,
          ...(retryable ? { retryable: true } : {}),
        };
      }
      return { ...mapped, ...(retryable ? { retryable: true } : {}) };
    }
    if (end.stage === "session") {
      if (/resume|thread|session/i.test(message)) {
        return {
          reason: "session_missing",
          message,
          ...(passingFailure(info, message) ? { retryable: true } : {}),
        };
      }
      return {
        reason: "protocol",
        message: `Codex failed to start a thread: ${message}`,
        ...(passingFailure(info, message) ? { retryable: true } : {}),
      };
    }
    if (end.stage === "prompt") {
      if (/effort|reasoning/i.test(message)) {
        return {
          reason: "invalid_args",
          message: `Codex refused the reasoning effort: ${message}`,
        };
      }
      const byText = modelErrorOf(message);
      return {
        reason: "model_error",
        message,
        ...(passingFailure(info, message, byText.kind === "usage_limit") ? { retryable: true } : {}),
        modelError: modelErrorFrom(byText.kind, message),
      };
    }
    return {
      reason: "protocol",
      message: `Codex failed at ${end.stage}: ${message}`,
      ...(passingFailure(info, message) ? { retryable: true } : {}),
    };
  }
  const error = end.error;
  if (error !== null) {
    const info = errorInfo(error);
    const message = errorText(error);
    const mapped = modelFailure(info, message);
    if (mapped !== undefined) {
      const retryable =
        mapped.reason === "model_error" &&
        info !== "modelNotFound" &&
        info !== "usageLimitExceeded" &&
        info !== "rateLimitExceeded" &&
        info !== "contextWindowExceeded" &&
        info !== "sessionBudgetExceeded" &&
        passingFailure(info, message);
      return { ...mapped, ...(retryable ? { retryable: true } : {}) };
    }
    const byText = modelErrorOf(message);
    return {
      reason: "model_error",
      message,
      ...(passingFailure(info, message, byText.kind === "usage_limit") ? { retryable: true } : {}),
      modelError: modelErrorFrom(byText.kind, message),
    };
  }
  return { reason: "stop_reason", message: `Codex stopped the turn: ${end.stopReason}` };
}

function modelErrorFor(message: string, legacy: LegacyModelError, now: () => number): AgentModelError {
  const retry = legacy.retry_after_secs;
  return {
    kind:
      legacy.kind === "usage_limit" || legacy.kind === "unavailable"
        ? legacy.kind
        : "protocol",
    message,
    status: legacy.status,
    retry_after_secs: retry,
    ...(retry === null ? {} : { reported_at: now() }),
  };
}

function usageOf(end: AppServerEnd | undefined): AgentUsage | undefined {
  if (end?.kind !== "stopped" || end.usage === null) return undefined;
  const usage = end.usage;
  const contextUsed =
    usage === null
      ? undefined
      : (usage.inputTokens ?? 0) +
        (usage.cachedReadTokens ?? 0) +
        (usage.cachedWriteTokens ?? 0);
  return {
    ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
    ...(usage.cachedReadTokens === undefined ? {} : { cacheReadTokens: usage.cachedReadTokens }),
    ...(usage.cachedWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cachedWriteTokens }),
    costMicros: null,
    ...(contextUsed === undefined ? {} : { contextUsed }),
    ...(usage.modelContextWindow !== undefined && usage.modelContextWindow > 0
      ? { contextWindow: usage.modelContextWindow }
      : {}),
  };
}

/** What an adapter may configure for every codex session it starts. */
export interface CodexAdapterOptions {
  /** The program and arguments that start `codex app-server`; unset finds the `codex` of PATH. */
  readonly command?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly clock?: Clock | undefined;
  /** Watches the folder of a chat's level file; a test names its own to miss events. */
  readonly watchLevel?: typeof watchDirectory | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly secretValues?: readonly string[] | undefined;
  readonly cancelGraceMs?: number | undefined;
  /** Tells the caller that a one-time permission was used; a false answer refuses it. */
  readonly useGrant?: ((waitId: string) => boolean | Promise<boolean>) | undefined;
}

function envOf(extra: Readonly<Record<string, string | undefined>> | undefined): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...process.env, ...extra })) {
    if (value !== undefined) merged[name] = value;
  }
  return merged;
}

/** The codex adapter. */
export class CodexAdapter implements AgentAdapter {
  readonly name = "codex";
  private options: CodexAdapterOptions;
  private readonly grants: GrantTracker;

  constructor(options: CodexAdapterOptions = {}) {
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
    const runtime = new SessionRuntime({ supportsMessages: true });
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
    const startProfile = liveAccess(baseProfile);
    const grants = this.grants;
    if (
      startProfile.readOnly === true ||
      (startProfile.level !== undefined && !ACCESS_LEVELS_CARRIED.includes(startProfile.level))
    ) {
      runtime.end("failed", {
        sessionId: resumeSession ?? null,
        message:
          "codex carries only the full access level: it runs inside its own workspace sandbox, so a lower level or a read-only working directory cannot be enforced",
      });
      return;
    }
    const cwdProblem = directoryProblem(request.cwd);
    if (cwdProblem !== undefined) {
      runtime.end("failed", { sessionId: resumeSession ?? null, message: cwdProblem });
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
    const program = command[0] ?? "codex";
    const programArgs = command.slice(1);

    let client: AppServerClient | undefined;
    let process: AgentProcess | undefined;
    let graceTimer: unknown;
    let lowered: string | undefined;
    let stopLevelWatch: (() => void) | undefined;
    let settle: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });

    runtime.setStopHandler(async () => {
      const running = client;
      const proc = process;
      if (lowered !== undefined) {
        proc?.kill();
      } else if (running !== undefined && !running.finished) {
        if (!running.cancel()) void proc?.terminate();
        else {
          graceTimer = clock.setTimeout(() => {
            graceTimer = undefined;
            void proc?.terminate();
          }, this.options.cancelGraceMs ?? CANCEL_GRACE_MS);
        }
      } else {
        void proc?.terminate();
      }
      await settled;
    });

    const levelFile = hasLiveAccess(baseProfile) ? baseProfile.levelFile : undefined;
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

    try {
      if (runtime.stopped) {
        runtime.end("cancelled", { sessionId: resumeSession ?? null });
        return;
      }
      const events = new CodexEvents({
        runtime,
        now,
        cwd: request.cwd,
        profile: startProfile,
        secrets,
        active: () => client?.active === true,
      });
      const model = request.model ?? this.options.model;
      const effort = request.effort ?? this.options.effort;
      const mcpServers = mcpServersOf(request);
      const server = new AppServerClient({
        cwd: request.cwd,
        prompt: [{ type: "text", text: request.prompt, text_elements: [] }],
        ...(resumeSession === undefined ? {} : { resumeSession }),
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        ...(mcpServers.length === 0
          ? {}
          : {
              mcpServers: mcpServers.map((entry) => ({
                name: entry.name,
                command: entry.command,
                args: [...entry.args],
                ...(entry.env === undefined ? {} : { env: entry.env }),
                ...(entry.envVars === undefined ? {} : { envVars: entry.envVars }),
              })),
            }),
        approvalPolicy: APPROVAL_POLICY,
        sandbox: SANDBOX_MODE,
        clientName: "operad",
        onNotification: (method, params) => events.handle(method, params),
        async onQuestion(qrequest) {
          const answers: Record<string, readonly string[]> = {};
          for (const question of qrequest.questions) {
            if (question.isSecret === true) answers[question.id] = [];
          }
          if (liveAccess(startProfile).background === true) {
            for (const question of qrequest.questions) answers[question.id] = [];
            return answers;
          }
          const asked = personQuestions(qrequest);
          const quoted = asked.flatMap((question) => [
            question.id,
            question.question,
            question.header ?? "",
            ...(question.options ?? []).flatMap((option) => [
              option.label,
              option.description ?? "",
            ]),
          ]);
          if (
            secrets.some(
              (secret) =>
                secret.length > 0 && quoted.some((value) => value.includes(secret)),
            )
          ) {
            for (const question of asked) answers[question.id] = [];
            return answers;
          }
          const form = askQuestions(
            asked.map((question) => ({
              id: question.id,
              text: question.question,
              ...(question.header === undefined ? {} : { header: question.header }),
              ...(question.options === undefined ? {} : { choices: question.options }),
              freeText: true,
            })),
          );
          if (form.length === 0) return answers;
          const got = await runtime.askForm({
            questions: form,
            session: client?.sessionId ?? null,
          });
          if (got.decision === "stop") return undefined;
          for (const [index, question] of form.entries()) {
            const key = asked[index]?.id ?? question.id;
            const answer = answerFor(got.answers, question.id);
            answers[key] = isSkipped(answer)
              ? []
              : [
                  ...(answer?.choices ?? []),
                  ...(answer?.text === undefined ? [] : [answer.text]),
                ];
          }
          return answers;
        },
        async onPermission(permission) {
          const decision = await decideAccess(
            liveAccess(startProfile),
            permission.method,
            permission.params,
            permission.item,
            request.cwd,
            {
              useGrant: (waitId) => grants.use(waitId),
              ask: async (question) => {
                const shown =
                  summarizeCall(
                    liveAccess(startProfile),
                    question.tool ?? "bash",
                    question.tool === "edit"
                      ? { path: question.value }
                      : { command: question.value },
                    request.cwd,
                    { secrets, forQuestion: true },
                  ) ?? question.shown ?? question.value;
                if (
                  secrets.some(
                    (secret) =>
                      secret.length > 0 &&
                      (question.value.includes(secret) || shown.includes(secret)),
                  )
                ) {
                  return {
                    decision: "deny",
                    reason: "the call holds a secret value, so nobody is asked about it",
                  };
                }
                return await runtime.askCall({
                  kind: question.kind,
                  value: question.value,
                  ...(question.tool === undefined ? {} : { tool: question.tool }),
                  ...(question.outward === undefined ? {} : { outward: question.outward }),
                  shown,
                  session: client?.sessionId ?? null,
                });
              },
              shown: (call) =>
                summarizeCall(
                  liveAccess(startProfile),
                  call.tool,
                  call.input,
                  request.cwd,
                  { secrets, keepLines: true, forQuestion: true },
                ) ?? call.tool,
            },
          );
          if (!decision.allow) {
            events.blocked(permission.toolCallId);
          }
          return decision.allow;
        },
      });
      client = server;
      void server.turnKnown.then(() => {
        if (server.finished || runtime.stopped) return;
        runtime.setMessageHandler((text) => {
          if (server.finished) return false;
          return server.steer(text);
        });
      });

      process = new AgentProcess({
        program,
        args: programArgs,
        cwd: request.cwd,
        env: envOf(this.options.env),
        clock,
        onLine: (line) => {
          server.handleLine(line, (text) => {
            process?.writeLine(text);
          });
        },
        onOverflow: () => {
          process?.kill();
        },
      });
      const proc = process;
      proc.writeLine(server.first);

      let end: AppServerEnd | undefined;
      void server.ended.then((value) => {
        end = value;
        void process?.terminate();
      });
      const exit: AgentProcessExit = await proc.done;
      if (end === undefined && server.finished) end = await server.ended;
      while (graceTimer !== undefined) {
        clock.clearTimeout(graceTimer);
        graceTimer = undefined;
      }
      if (runtime.finished) return;

      const sessionId = end?.kind === "stopped" ? end.sessionId : (end?.sessionId ?? resumeSession ?? null);
      if (lowered !== undefined) {
        runtime.end("failed", {
          sessionId: sessionId ?? resumeSession ?? null,
          message: `the chat's access level was lowered to ${lowered} while codex was running; codex runs inside its own workspace sandbox, so the run was stopped`,
        });
        return;
      }
      const finishFailure = (failure: Failure): void => {
        const modelError =
          failure.modelError === undefined
            ? undefined
            : modelErrorFor(failure.message, failure.modelError, now);
        runtime.end("failed", {
          sessionId: sessionId ?? resumeSession ?? null,
          message: failure.message,
          ...(failure.retryable === true ? { retryable: true } : {}),
          ...(failure.signInCommand === undefined ? {} : { signInCommand: failure.signInCommand }),
          ...(modelError === undefined ? {} : { modelError }),
        });
      };

      if (runtime.stopped) {
        runtime.end("cancelled", { sessionId: sessionId ?? resumeSession ?? null });
        return;
      }
      if (exit.missing === true) {
        runtime.end("failed", {
          sessionId: resumeSession ?? null,
          message: `${program} was not found on PATH`,
        });
        return;
      }
      if (exit.spawnError !== undefined) {
        runtime.end("failed", {
          sessionId: resumeSession ?? null,
          message: `the agent could not be started: ${exit.spawnError}`,
        });
        return;
      }
      if (exit.lineTooLong === true) {
        runtime.end("failed", {
          sessionId: resumeSession ?? null,
          message: "the agent printed a line longer than the limit",
        });
        return;
      }
      if (end === undefined) {
        const tail = exit.stderrTail.trim();
        const message =
          `the agent ended without a result (exit code ${exit.code ?? 0})` +
          (tail.length > 0 ? `: ${tail}` : "");
        runtime.end("failed", {
          sessionId: resumeSession ?? null,
          message,
          ...(isPassingFailureMessage(message) ? { retryable: true } : {}),
        });
        return;
      }
      if (end.kind === "error") {
        finishFailure(failureOf(end, model));
        return;
      }
      if (end.stopReason === "completed") {
        const usage = usageOf(end);
        if (usage !== undefined) runtime.emit({ type: "usage", usage });
        runtime.end("done", {
          sessionId: sessionId ?? resumeSession ?? null,
          ...(usage === undefined ? {} : { usage }),
        });
        return;
      }
      if (end.stopReason === "interrupted") {
        runtime.end("cancelled", { sessionId: sessionId ?? resumeSession ?? null });
        return;
      }
      finishFailure(failureOf(end, model));
    } catch (error) {
      if (!runtime.finished) {
        const message = error instanceof Error ? error.message : String(error);
        runtime.end("failed", {
          sessionId: resumeSession ?? null,
          message,
          ...(isPassingFailureMessage(message) ? { retryable: true } : {}),
        });
      }
    } finally {
      stopLevelWatch?.();
      while (graceTimer !== undefined) {
        clock.clearTimeout(graceTimer);
        graceTimer = undefined;
      }
      settle();
    }
  }
}

/** Creates a codex adapter with the given configuration. */
export function createCodexAdapter(options: CodexAdapterOptions = {}): CodexAdapter {
  return new CodexAdapter(options);
}

export default createCodexAdapter();
