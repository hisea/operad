/**
 * The shared session runner for the ACP adapters: it owns the agent process,
 * turns the `session/update` stream into AgentEvents, answers permission
 * requests from the access profile, and maps the prompt answer to one end
 * event.
 */

import {
  findGrant,
  firstErrorLine,
  liveAccess,
  summarizeCall,
  type AccessProfile,
  type ToolCall,
  type Verdict,
} from "../access/index.ts";
import type { AgentModelError, AgentUsage } from "../adapter.ts";
import { isRecord, messageOf } from "../../platform/support.ts";
import { AgentProcess } from "../runtime/process.ts";
import {
  SessionRuntime,
  maskSecrets,
  type CallAnswer,
} from "../runtime/session.ts";
import type { Clock } from "../../platform/process-group.ts";
import { TextBlocks } from "../worker/lines.ts";
import {
  AcpClient,
  type AcpClientOptions,
  type AcpEnd,
  type AcpPermissionAnswer,
  type AcpPermissionOption,
  type AcpPermissionRequest,
} from "./acp.ts";
import { acpPassingFailure, type AcpEndMapping, type AcpRunResult } from "./end.ts";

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

export interface AcpRunOptions {
  readonly runtime: SessionRuntime;
  readonly cwd: string;
  readonly prompt: string;
  readonly profile: AccessProfile;
  readonly program: string;
  /** The program's arguments, or what makes them: a throw there ends the run as any break of it does. */
  readonly args: readonly string[] | (() => readonly string[]);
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
  /** Answers the agent's own questions; unset refuses them all. */
  readonly onQuestion?:
    | ((
        request: AcpPermissionRequest,
        client: AcpClient,
        tracker: AcpUpdateTracker,
      ) => Promise<AcpPermissionAnswer>)
    | undefined;
  readonly onTooOld?: ((stderr: string) => string | undefined) | undefined;
  /** Stops the process at once on a session stop instead of asking the agent to cancel. */
  readonly stopImmediately?: (() => boolean) | undefined;
  /** The end of a run whose agent was started; `acpEndOf` with the agent's own rules. */
  readonly mapEnd: (run: AcpRunResult) => AcpEndMapping;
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

/** Tells the session how it ended: its usage, then its one end event. */
function endSession(runtime: SessionRuntime, mapped: AcpEndMapping): void {
  if (hasUsage(mapped.usage)) runtime.emit({ type: "usage", usage: mapped.usage });
  runtime.end(mapped.reason, {
    ...(mapped.sessionId === undefined ? {} : { sessionId: mapped.sessionId }),
    ...(mapped.message === undefined ? {} : { message: mapped.message }),
    ...(mapped.retryable === true ? { retryable: true } : {}),
    ...(mapped.signInCommand === undefined ? {} : { signInCommand: mapped.signInCommand }),
    ...(mapped.modelError === undefined ? {} : { modelError: mapped.modelError }),
    ...(mapped.usage === undefined ? {} : { usage: mapped.usage }),
  });
}

/** Why the agent never ran, or ran too old to answer; undefined when it did run. */
function neverRan(options: AcpRunOptions, run: AcpRunResult): string | undefined {
  // A run a person stopped is cancelled, whatever its process says.
  if (run.stopRequested) return undefined;
  if (run.exit.missing === true) return `${options.program} was not found on PATH`;
  if (run.exit.spawnError !== undefined) return `the agent could not be started: ${run.exit.spawnError}`;
  return run.end === undefined ? options.onTooOld?.(run.exit.stderrTail) : undefined;
}

/** The one agent process of a run and the client that speaks to it. */
interface AcpAgentRun {
  client: AcpClient | undefined;
  process: AgentProcess | undefined;
  graceTimer: unknown;
}

/** Asks the agent to cancel its turn and gives it the grace to answer; with no turn to cancel its process is ended. */
function stopAgent(options: AcpRunOptions, run: AcpAgentRun): void {
  const { client, process } = run;
  if (options.stopImmediately?.() === true) {
    process?.kill();
    return;
  }
  if (client === undefined || client.finished || !client.cancel()) {
    void process?.terminate();
    return;
  }
  run.graceTimer = options.clock.setTimeout(() => {
    run.graceTimer = undefined;
    void process?.terminate();
  }, options.cancelGraceMs ?? CANCEL_GRACE_MS);
}

/** Decides one follow-up prompt for a turn that ended well without a word. */
function followUpOnce(options: AcpRunOptions, text: () => string): Pick<AcpClientOptions, "nextPrompt"> {
  const prompt = options.followUpWithoutText;
  if (prompt === undefined) return {};
  let followedUp = false;
  return {
    nextPrompt: (stopped) => {
      const silent = stopped.stopReason === "end_turn" && text().trim().length === 0;
      if (!silent || followedUp || options.runtime.stopped) return undefined;
      followedUp = true;
      return [{ type: "text", text: prompt }];
    },
  };
}

/** Answers what the agent asks: its own question, or whether a call may run. */
async function answerRequest(
  options: AcpRunOptions,
  request: AcpPermissionRequest,
  client: AcpClient,
  tracker: AcpUpdateTracker,
): Promise<AcpPermissionAnswer> {
  if (acpIsQuestion(request)) return (await options.onQuestion?.(request, client, tracker)) ?? false;
  const name = acpToolNameOf(request.toolCall);
  if (name === undefined) {
    tracker.denied(String(request.toolCall["toolCallId"] ?? ""));
    return false;
  }
  return await answerAcpPermission({
    request,
    profile: options.profile,
    cwd: options.cwd,
    secrets: options.secrets ?? [],
    session: client.sessionId,
    tracker,
    verdictOf: options.verdictOf,
    name,
    usedGrants: options.usedGrants,
    useGrant: options.useGrant,
    runtime: options.runtime,
  });
}

/** Starts the agent, gives it the prompt and waits until its process is gone. */
async function runAgent(options: AcpRunOptions, run: AcpAgentRun): Promise<Omit<AcpRunResult, "stopRequested">> {
  const { runtime, resumeSession, config, mcpServers, requireCommand } = options;
  let text = "";
  const tracker = new AcpUpdateTracker({
    runtime,
    profile: options.profile,
    cwd: options.cwd,
    now: options.now,
    secrets: options.secrets ?? [],
    mapCall: options.mapCall,
    onText: (piece) => {
      text += piece;
    },
  });
  const args = typeof options.args === "function" ? options.args() : options.args;
  const client: AcpClient = new AcpClient({
    cwd: options.cwd,
    prompt: [{ type: "text", text: options.prompt }],
    resumeSession,
    config,
    mcpServers,
    requireCommand,
    clientName: "operad",
    clientVersion: "0.1.0",
    onReady: (sessionId) => options.onReady?.(sessionId, client),
    onUpdate: (update) => tracker.update(update),
    ...followUpOnce(options, () => text),
    onPermission: (request) => answerRequest(options, request, client, tracker),
  });
  run.client = client;
  let end: AcpEnd | undefined;
  void client.ended.then((value) => {
    end = value;
    void run.process?.terminate();
  });
  const process = new AgentProcess({
    program: options.program,
    args,
    cwd: options.cwd,
    ...(options.env === undefined ? {} : { env: options.env }),
    clock: options.clock,
    onLine: (line) => client.handleLine(line, (reply) => run.process?.writeLine(reply)),
    onOverflow: () => run.process?.kill(),
  });
  run.process = process;
  process.writeLine(client.first);
  const exit = await process.done;
  if (end === undefined && client.finished) end = await client.ended;
  return { end, exit, text, context: tracker.context };
}

/** Runs one ACP session to its end event. */
export async function runAcpSession(options: AcpRunOptions): Promise<void> {
  const { runtime } = options;
  const asked = options.resumeSession ?? null;
  const run: AcpAgentRun = { client: undefined, process: undefined, graceTimer: undefined };
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  let cleaning: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    cleaning ??= (async () => {
      if (run.graceTimer !== undefined) options.clock.clearTimeout(run.graceTimer);
      await options.onCleanup?.();
    })();
    return cleaning;
  };
  runtime.setStopHandler(async () => {
    stopAgent(options, run);
    await settled;
  });

  try {
    if (runtime.stopped) {
      await cleanup();
      runtime.end("cancelled", { sessionId: asked });
      return;
    }
    const result = await runAgent(options, run);
    await cleanup();
    if (runtime.finished) return;
    const ended: AcpRunResult = { ...result, stopRequested: runtime.stopped };
    const problem = neverRan(options, ended);
    endSession(
      runtime,
      problem === undefined ? options.mapEnd(ended) : { reason: "failed", sessionId: asked, message: problem },
    );
  } catch (error) {
    await cleanup();
    if (!runtime.finished) endSession(runtime, acpPassingFailure(messageOf(error), asked));
  } finally {
    await cleanup();
    settle();
  }
}
