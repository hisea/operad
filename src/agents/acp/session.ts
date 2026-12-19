/**
 * The shared session runner for the ACP adapters: it owns the agent process,
 * turns the `session/update` stream into AgentEvents, answers permission
 * requests from the access profile, and maps the prompt answer to one end
 * event.
 */

import {
  MCP_TOOL,
  findGrant,
  firstErrorLine,
  liveAccess,
  summarizeCall,
  type AccessProfile,
  type ToolCall,
  type Verdict,
} from "../access/index.ts";
import type {
  AgentEndReason,
  AgentEvent,
  AgentModelError,
  AgentUsage,
} from "../adapter.ts";
import { isRecord } from "../../platform/support.ts";
import { isPassingFailureMessage } from "../failures.ts";
import { AgentProcess, type AgentProcessExit } from "../runtime/process.ts";
import {
  SessionRuntime,
  maskSecrets,
  type CallAnswer,
} from "../runtime/session.ts";
import type { Clock } from "../../platform/process-group.ts";
import { TextBlocks } from "../worker/lines.ts";
import {
  AcpClient,
  type AcpEnd,
  type AcpPermissionAnswer,
  type AcpPermissionOption,
  type AcpPermissionRequest,
  type AcpUsage,
} from "./acp.ts";

/** How long a cancel waits for the agent to answer before the process is ended. */
export const CANCEL_GRACE_MS = 10_000;

/** The text of one ACP content block, or empty when it holds none. */
export function acpContentText(value: unknown): string {
  if (!isRecord(value)) return "";
  const text = value["text"];
  return typeof text === "string" ? text : "";
}

/** The name of the tool an ACP call is about. */
export function acpToolNameOf(toolCall: Readonly<Record<string, unknown>>): string | undefined {
  const named = toolCall["name"];
  if (typeof named === "string" && named.trim().length > 0) return named.trim();
  const title = toolCall["title"];
  if (typeof title === "string") {
    const trimmed = title.trim();
    if (trimmed.length > 0) {
      const colon = trimmed.indexOf(": ");
      if (colon > 0) {
        const prefix = trimmed.slice(0, colon).trim();
        if (prefix.length > 0) return prefix;
      }
      return trimmed;
    }
  }
  switch (toolCall["kind"]) {
    case "execute":
      return "shell";
    case "edit":
      return "write";
    case "read":
    case "search":
      return "read";
    default:
      return undefined;
  }
}

/** The question one `ask_user` permission request carries. */
export function acpQuestionOf(request: AcpPermissionRequest): Record<string, unknown> | undefined {
  const raw = request.toolCall["rawInput"];
  if (!isRecord(raw)) return undefined;
  if (typeof raw["prompt"] === "string" && typeof raw["id"] === "string") return raw;
  const questions = raw["questions"];
  if (Array.isArray(questions) && isRecord(questions[0])) return questions[0];
  return undefined;
}

/** Whether a request is an agent's own question rather than a permission for a call. */
export function acpIsQuestion(request: AcpPermissionRequest): boolean {
  const raw = request.toolCall["rawInput"];
  if (!isRecord(raw)) return false;
  return (
    (typeof raw["prompt"] === "string" && Array.isArray(raw["options"])) ||
    Array.isArray(raw["questions"])
  );
}

/** The option a person's answer selects, or the question's refusal option. */
export function acpChosenOption(
  request: AcpPermissionRequest,
  question: Record<string, unknown>,
  label: string | undefined,
): AcpPermissionOption | undefined {
  if (label !== undefined && label.length > 0) {
    const found = request.options.find((option) => option.name === label);
    if (found !== undefined) return found;
  }
  return (
    request.options.find((option) => option.kind === "reject_once") ??
    request.options.find((option) => option.optionId.endsWith(":__decline"))
  );
}

function toolEnded(status: unknown): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "declined" ||
    status === "cancelled"
  );
}

export interface AcpUpdateTrackerOptions {
  readonly runtime: SessionRuntime;
  readonly profile: AccessProfile;
  readonly cwd: string;
  readonly now: () => number;
  readonly secrets: readonly string[];
  readonly mapCall: (
    name: string,
    input: Record<string, unknown>,
  ) => { readonly mapped: string; readonly input: Record<string, unknown> };
  readonly onText?: ((text: string) => void) | undefined;
}

/** Turns one ACP `session/update` stream into AgentEvents. */
export class AcpUpdateTracker {
  private readonly open = new Map<string, { readonly at: number; readonly name: string; denied: boolean }>();
  private readonly blocks = new TextBlocks();
  private latestContext: { used: number; window?: number } | undefined;
  private readonly options: AcpUpdateTrackerOptions;

  constructor(options: AcpUpdateTrackerOptions) {
    this.options = options;
  }

  /** The context from the last `usage_update`. */
  get context(): { readonly used: number; readonly window?: number } | undefined {
    return this.latestContext;
  }

  update(update: Readonly<Record<string, unknown>>): void {
    const kind = update["sessionUpdate"];
    if (kind === "agent_message_chunk") {
      const text = acpContentText(update["content"]);
      if (text.length > 0) {
        const masked = maskSecrets(this.blocks.join(text), this.options.secrets);
        this.options.onText?.(masked);
        this.options.runtime.emit({ type: "text", text: masked });
      }
      return;
    }
    if (kind === "agent_thought_chunk") {
      const text = acpContentText(update["content"]);
      if (text.length > 0) {
        this.options.runtime.emit({
          type: "thinking",
          text: maskSecrets(text, this.options.secrets),
        });
      }
      return;
    }
    if (kind === "tool_call") {
      this.blocks.end();
      const id = typeof update["toolCallId"] === "string" ? update["toolCallId"] : "";
      const name = acpToolNameOf(update) ?? "tool";
      const raw = update["rawInput"];
      const mapped = this.options.mapCall(name, isRecord(raw) ? raw : {});
      const summary = summarizeCall(
        this.options.profile,
        mapped.mapped,
        mapped.input,
        this.options.cwd,
        { secrets: this.options.secrets, keepLines: true },
      );
      this.open.set(id, { at: this.options.now(), name, denied: false });
      this.options.runtime.emit({
        type: "tool-start",
        id,
        name,
        ...(summary === undefined ? {} : { summary }),
      });
      return;
    }
    if (kind === "tool_call_update") {
      const status = update["status"];
      if (!toolEnded(status)) return;
      const id = typeof update["toolCallId"] === "string" ? update["toolCallId"] : "";
      const begun = this.open.get(id);
      this.open.delete(id);
      const isError = status === "failed" || status === "declined";
      const rawOutput = update["rawOutput"];
      const output =
        typeof rawOutput === "string"
          ? rawOutput
          : isRecord(rawOutput)
            ? typeof rawOutput["text"] === "string"
              ? rawOutput["text"]
              : typeof rawOutput["output"] === "string"
                ? rawOutput["output"]
                : undefined
            : undefined;
      const error =
        isError && begun?.denied !== true
          ? firstErrorLine(output, { secrets: this.options.secrets })
          : undefined;
      const named = update["name"];
      const title = update["title"];
      const name =
        typeof named === "string" && named.length > 0
          ? named
          : typeof title === "string" && title.length > 0
            ? title
            : (begun?.name ?? "tool");
      this.options.runtime.emit({
        type: "tool-end",
        id,
        name,
        ...(isError ? { error: error ?? "failed" } : {}),
        durationMs: begun === undefined ? 0 : Math.max(0, this.options.now() - begun.at),
      });
      return;
    }
    if (kind === "usage_update") {
      const used = update["used"];
      const size = update["size"];
      if (typeof used === "number" && Number.isFinite(used) && used >= 0) {
        this.latestContext = {
          used,
          ...(typeof size === "number" && Number.isFinite(size) && size > 0 ? { window: size } : {}),
        };
      }
    }
  }

  /** Marks the open call a permission request named as refused. */
  denied(toolCallId: string): void {
    const begun = this.open.get(toolCallId);
    if (begun !== undefined) begun.denied = true;
  }
}

export interface AcpPermissionOptions {
  readonly request: AcpPermissionRequest;
  readonly profile: AccessProfile;
  readonly cwd: string;
  readonly secrets: readonly string[];
  readonly session: string | null;
  readonly tracker: AcpUpdateTracker;
  readonly verdictOf: (
    profile: AccessProfile,
    name: string,
    raw: unknown,
    cwd: string,
  ) => { readonly call: ToolCall; readonly verdict: Verdict };
  readonly name: string;
  readonly usedGrants: Set<string>;
  readonly useGrant: (waitId: string) => Promise<boolean>;
  readonly runtime: SessionRuntime;
}

/** Answers one permission request from the run's access profile. */
export async function answerAcpPermission(options: AcpPermissionOptions): Promise<boolean> {
  const id = String(options.request.toolCall["toolCallId"] ?? "");
  const deny = (): boolean => {
    options.tracker.denied(id);
    return false;
  };
  const raw = options.request.toolCall["rawInput"];
  const live = liveAccess(options.profile);
  const { call, verdict } = options.verdictOf(live, options.name, raw, options.cwd);
  if (verdict.allow) return true;
  if (verdict.ask !== true) return deny();
  const grant = findGrant(live, call);
  if (grant !== undefined && !options.usedGrants.has(grant.waitId)) {
    let used = false;
    try {
      used = await options.useGrant(grant.waitId);
    } catch {
      used = false;
    }
    if (used) {
      options.usedGrants.add(grant.waitId);
      return true;
    }
  }
  if (live.background === true) return deny();
  const shown =
    summarizeCall(live, call.tool, call.input, options.cwd, {
      secrets: options.secrets,
      forQuestion: true,
    }) ?? verdict.value;
  if (
    options.secrets.some(
      (secret) => secret.length > 0 && (verdict.value.includes(secret) || shown.includes(secret)),
    )
  ) {
    return deny();
  }
  const answer: CallAnswer = await options.runtime.askCall({
    kind: verdict.kind,
    value: verdict.value,
    ...(verdict.tool === undefined ? {} : { tool: verdict.tool }),
    ...(verdict.outward === undefined ? {} : { outward: verdict.outward }),
    shown,
    session: options.session,
  });
  if (answer.decision === "allow") return true;
  return deny();
}

/** The reason and message a stage error names. */
export function acpStageFailure(
  end: Extract<AcpEnd, { kind: "error" }>,
  resumeSession: string | undefined,
  harness: string,
): { readonly reason: string; readonly message: string } {
  const message = end.error.message;
  if (resumeSession !== undefined && end.stage === "session") {
    return {
      reason: "session_missing",
      message: `${harness} did not continue the session ${resumeSession}: ${message}`,
    };
  }
  if (end.stage === "session") {
    return { reason: "protocol", message: `${harness} failed to open a session: ${message}` };
  }
  if (end.stage === "initialize") {
    return { reason: "protocol", message: `${harness} failed to initialize ACP: ${message}` };
  }
  if (end.stage === "config") {
    return {
      reason: "invalid_args",
      message: `${harness} refused the setting ${end.configId ?? "it was given"}: ${message}`,
    };
  }
  return { reason: "protocol", message: `${harness} failed while answering: ${message}` };
}

const UNAVAILABLE = /\b429\b|\b(?:503|529)\b|overloaded|rate[ _-]?limit|too many requests/i;
const USAGE_LIMIT =
  /usage[ _-]?limit|quota|exceeded your (?:current )?(?:usage|plan|quota)|insufficient[ _-]credit|out of credits/i;
const RETRY_AFTER =
  /\b(?:retry[- ]after|try again (?:in|after)|retry in|available(?: again)? in|resets? in)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|mo(?:nths?)?)?(?![a-z])/i;

/** The seconds a model's message says to wait. */
export function retryAfterSecsOf(message: string): number | undefined {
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

/** The model error a message names, in the adapter's model-error shape. */
export function modelErrorFromText(message: string, kindOverride?: string): AgentModelError {
  const status = /\b(429|503|529)\b/.exec(message);
  let kind: AgentModelError["kind"] = "protocol";
  if (USAGE_LIMIT.test(message)) kind = "usage_limit";
  else if (UNAVAILABLE.test(message)) kind = "unavailable";
  if (kindOverride === "usage_limit" || kindOverride === "unavailable" || kindOverride === "protocol") {
    kind = kindOverride;
  }
  return {
    kind,
    message,
    status: status === null ? null : Number(status[1]),
    retry_after_secs: retryAfterSecsOf(message) ?? null,
  };
}

/** The token counts of an ACP prompt response. */
export function acpCountsOf(usage: AcpUsage | null | undefined): {
  readonly input?: number;
  readonly output?: number;
  readonly cache_read?: number;
  readonly cache_write?: number;
} {
  if (usage === null || usage === undefined) return {};
  return {
    ...(usage.inputTokens === undefined ? {} : { input: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { output: usage.outputTokens }),
    ...(usage.cachedReadTokens == null ? {} : { cache_read: usage.cachedReadTokens }),
    ...(usage.cachedWriteTokens == null ? {} : { cache_write: usage.cachedWriteTokens }),
  };
}

export interface AcpEndMapping {
  readonly reason: AgentEndReason;
  readonly sessionId?: string | null | undefined;
  readonly message?: string | undefined;
  readonly retryable?: true | undefined;
  readonly signInCommand?: string | undefined;
  readonly modelError?: AgentModelError | undefined;
  readonly usage?: AgentUsage | undefined;
}

export interface AcpRunOptions {
  readonly runtime: SessionRuntime;
  readonly cwd: string;
  readonly prompt: string;
  readonly profile: AccessProfile;
  readonly program: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly config?: readonly { readonly configId: string; readonly value: string }[] | undefined;
  readonly mcpServers?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly resumeSession?: string | undefined;
  /** A command the agent must offer before the prompt is sent (`AcpClientOptions.requireCommand`). */
  readonly requireCommand?: string | undefined;
  readonly secrets?: readonly string[] | undefined;
  readonly now: () => number;
  readonly clock: Clock;
  readonly cancelGraceMs?: number | undefined;
  /**
   * A follow-up prompt sent once in the same session when a turn ends
   * `end_turn` with no message text; unset leaves the turn as it was.
   */
  readonly followUpWithoutText?: string | undefined;
  readonly mapCall: (
    name: string,
    input: Record<string, unknown>,
  ) => { readonly mapped: string; readonly input: Record<string, unknown> };
  readonly verdictOf: (
    profile: AccessProfile,
    name: string,
    raw: unknown,
    cwd: string,
  ) => { readonly call: ToolCall; readonly verdict: Verdict };
  readonly useGrant: (waitId: string) => Promise<boolean>;
  readonly usedGrants: Set<string>;
  readonly onReady?: ((sessionId: string, client: AcpClient) => void) | undefined;
  readonly onQuestion?:
    | ((
        request: AcpPermissionRequest,
        client: AcpClient,
        tracker: AcpUpdateTracker,
      ) => Promise<AcpPermissionAnswer>)
    | undefined;
  readonly onTooOld?: ((stderr: string) => string | undefined) | undefined;
  readonly missingMessage?: ((program: string) => string) | undefined;
  /** Stops the process at once on a session stop instead of asking the agent to cancel. */
  readonly stopImmediately?: (() => boolean) | undefined;
  readonly mapEnd: (context: {
    readonly end: AcpEnd | undefined;
    readonly exit: AgentProcessExit;
    readonly text: string;
    readonly context: { readonly used: number; readonly window?: number } | undefined;
    readonly stopRequested: boolean;
    /** True when the ACP client refused a permission request in this run. */
    readonly permissionRefused: boolean;
    readonly client: AcpClient;
  }) => AcpEndMapping;
  readonly mapEndText?: ((text: string) => string) | undefined;
  readonly onCleanup?: (() => void | Promise<void>) | undefined;
}

function hasUsage(usage: AgentUsage | undefined): usage is AgentUsage {
  return (
    usage !== undefined &&
    (usage.inputTokens !== undefined ||
      usage.outputTokens !== undefined ||
      usage.cacheReadTokens !== undefined ||
      usage.cacheWriteTokens !== undefined ||
      usage.costMicros !== undefined ||
      usage.contextUsed !== undefined ||
      usage.contextWindow !== undefined)
  );
}

/** Runs one ACP session to its end event. */
export async function runAcpSession(options: AcpRunOptions): Promise<void> {
  const runtime = options.runtime;
  const secrets = options.secrets ?? [];
  let finalText = "";
  let permissionRefused = false;
  const tracker = new AcpUpdateTracker({
    runtime,
    profile: options.profile,
    cwd: options.cwd,
    now: options.now,
    secrets,
    mapCall: options.mapCall,
    onText: (text) => {
      finalText += text;
    },
  });
  let client: AcpClient | undefined;
  let process: AgentProcess | undefined;
  let graceTimer: unknown;
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  let cleaned = false;
  let cleaning: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    if (cleaning !== undefined) return cleaning;
    cleaning = (async () => {
      if (cleaned) return;
      cleaned = true;
      if (graceTimer !== undefined) options.clock.clearTimeout(graceTimer);
      await options.onCleanup?.();
    })();
    return cleaning;
  };

  runtime.setStopHandler(async () => {
    const running = client;
    const proc = process;
    if (options.stopImmediately?.() === true) {
      proc?.kill();
    } else if (running !== undefined && !running.finished) {
      if (!running.cancel()) void proc?.terminate();
      else {
        graceTimer = options.clock.setTimeout(() => {
          graceTimer = undefined;
          void proc?.terminate();
        }, options.cancelGraceMs ?? CANCEL_GRACE_MS);
      }
    } else {
      void proc?.terminate();
    }
    await settled;
  });

  try {
    if (runtime.stopped) {
      await cleanup();
      runtime.end("cancelled", { sessionId: options.resumeSession ?? null });
      return;
    }
    const followUpPrompt = options.followUpWithoutText;
    let followedUp = false;
    client = new AcpClient({
      cwd: options.cwd,
      prompt: [{ type: "text", text: options.prompt }],
      ...(options.resumeSession === undefined ? {} : { resumeSession: options.resumeSession }),
      ...(options.config === undefined ? {} : { config: options.config }),
      ...(options.mcpServers === undefined ? {} : { mcpServers: options.mcpServers }),
      ...(options.requireCommand === undefined ? {} : { requireCommand: options.requireCommand }),
      clientName: "operad",
      clientVersion: "0.1.0",
      onReady: (sessionId) => {
        if (client !== undefined) options.onReady?.(sessionId, client);
      },
      onUpdate: (update) => {
        tracker.update(update);
      },
      ...(followUpPrompt === undefined
        ? {}
        : {
            nextPrompt: (stopped) => {
              if (runtime.stopped) return undefined;
              if (stopped.stopReason !== "end_turn") return undefined;
              if (finalText.trim().length > 0) return undefined;
              if (followedUp) return undefined;
              followedUp = true;
              return [{ type: "text", text: followUpPrompt }];
            },
          }),
      onPermission: async (request) => {
        const running = client;
        if (running === undefined) return false;
        if (options.onQuestion !== undefined && acpIsQuestion(request)) {
          return await options.onQuestion(request, running, tracker);
        }
        const name = acpToolNameOf(request.toolCall);
        if (name === undefined) {
          permissionRefused = true;
          tracker.denied(String(request.toolCall["toolCallId"] ?? ""));
          return false;
        }
        const allowed = await answerAcpPermission({
          request,
          profile: options.profile,
          cwd: options.cwd,
          secrets,
          session: running.sessionId,
          tracker,
          verdictOf: options.verdictOf,
          name,
          usedGrants: options.usedGrants,
          useGrant: options.useGrant,
          runtime,
        });
        if (!allowed) permissionRefused = true;
        return allowed;
      },
    });
    const startedClient = client;
    let end: AcpEnd | undefined;
    void startedClient.ended.then((value) => {
      end = value;
      void process?.terminate();
    });

    process = new AgentProcess({
      program: options.program,
      args: options.args,
      cwd: options.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
      clock: options.clock,
      onLine: (line) => {
        client?.handleLine(line, (text) => {
          process?.writeLine(text);
        });
      },
      onOverflow: () => {
        process?.kill();
      },
    });
    const proc = process;
    proc.writeLine(startedClient.first);

    const exit = await proc.done;
    if (end === undefined && startedClient.finished) {
      end = await startedClient.ended;
    }
    await cleanup();
    if (runtime.finished) return;

    if (runtime.stopped) {
      const mapped = options.mapEnd({
        end,
        exit,
        text: (options.mapEndText ?? ((value: string) => value))(finalText),
        context: tracker.context,
        stopRequested: true,
        permissionRefused,
        client: startedClient,
      });
      runtime.end(mapped.reason, {
        ...(mapped.sessionId === undefined ? {} : { sessionId: mapped.sessionId }),
        ...(mapped.message === undefined ? {} : { message: mapped.message }),
        ...(mapped.signInCommand === undefined ? {} : { signInCommand: mapped.signInCommand }),
        ...(mapped.modelError === undefined ? {} : { modelError: mapped.modelError }),
        ...(mapped.usage === undefined ? {} : { usage: mapped.usage }),
      });
      return;
    }
    if (exit.missing === true) {
      const program = options.program;
      runtime.end("failed", {
        sessionId: options.resumeSession ?? null,
        message: options.missingMessage?.(program) ?? `${program} was not found on PATH`,
      });
      return;
    }
    if (exit.spawnError !== undefined) {
      runtime.end("failed", {
        sessionId: options.resumeSession ?? null,
        message: `the agent could not be started: ${exit.spawnError}`,
      });
      return;
    }
    const tooOld = options.onTooOld?.(exit.stderrTail);
    if (end === undefined && tooOld !== undefined) {
      runtime.end("failed", { sessionId: options.resumeSession ?? null, message: tooOld });
      return;
    }

    const mapped = options.mapEnd({
      end,
      exit,
      text: (options.mapEndText ?? ((value: string) => value))(finalText),
      context: tracker.context,
      stopRequested: false,
      permissionRefused,
      client: startedClient,
    });
    if (hasUsage(mapped.usage)) runtime.emit({ type: "usage", usage: mapped.usage });
    runtime.end(mapped.reason, {
      ...(mapped.sessionId === undefined ? {} : { sessionId: mapped.sessionId }),
      ...(mapped.message === undefined ? {} : { message: mapped.message }),
      ...(mapped.retryable === true && mapped.reason === "failed" ? { retryable: true } : {}),
      ...(mapped.signInCommand === undefined ? {} : { signInCommand: mapped.signInCommand }),
      ...(mapped.modelError === undefined ? {} : { modelError: mapped.modelError }),
      ...(mapped.usage === undefined ? {} : { usage: mapped.usage }),
    });
  } catch (error) {
    await cleanup();
    if (!runtime.finished) {
      const message = error instanceof Error ? error.message : String(error);
      runtime.end("failed", {
        sessionId: options.resumeSession ?? null,
        message,
        ...(isPassingFailureMessage(message) ? { retryable: true } : {}),
      });
    }
  } finally {
    await cleanup();
    settle();
  }
}
