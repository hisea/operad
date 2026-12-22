/**
 * The radian adapter: starts `radian acp` with the core tools and reads the
 * prompt answer over ACP. Every permission request is judged by the access
 * profile; a mid-run message is steered when radian advertises `_radian/steer`.
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentAdapter,
  AgentAnswer,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
  AgentUsage,
} from "../adapter.ts";
import type { AccessProfile } from "../access/index.ts";
import { isRecord } from "../../platform/support.ts";
import { isPassingFailureMessage } from "../failures.ts";
import { GrantTracker, SessionRuntime } from "../runtime/session.ts";
import { maskSecrets } from "../worker/lines.ts";
import { mcpServersOf } from "../runtime/mcp.ts";
import { answerFor, askQuestions } from "../runtime/question-form.ts";
import type { AcpClient, AcpPermissionAnswer, AcpPermissionOption, AcpPermissionRequest } from "../acp/acp.ts";
import {
  acpEndOf,
  acpUsageOf,
  type AcpContext,
  type AcpEndRules,
  type AcpStopped,
  type AcpTurnFailure,
} from "../acp/end.ts";
import {
  acpChosenOption,
  acpQuestionOf,
  modelErrorFromText,
  type AcpRunOptions,
  type AcpUpdateTracker,
} from "../acp/session.ts";
import { acpProfileOf, acpRunOf, startAcp, type AcpAdapterOptions } from "../acp/start.ts";
import { mapRadianCall, radianVerdict } from "./refusal.ts";

export * from "./refusal.ts";

/** The per-turn model call fuse radian is given: its CLI default, not the core's 32. */
export const RADIAN_MAX_MODEL_CALLS = 1000;
/** The oldest radian this adapter is known to drive over ACP. */
export const RADIAN_FLOOR = "0.5.1";

/** The model a set of radian arguments names as `<provider>/<model>`. */
export function radianModel(args: unknown): string | undefined {
  if (!Array.isArray(args)) return undefined;
  const value = flagValue(args, "--model");
  if (value === undefined) return undefined;
  const provider = flagValue(args, "--provider");
  return provider === undefined || value.includes("/") ? value : `${provider}/${value}`;
}

function flagValue(args: readonly unknown[], flag: string): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const entry = args[index];
    if (entry === flag) {
      const next = args[index + 1];
      return typeof next === "string" ? next : undefined;
    }
    if (typeof entry === "string" && entry.startsWith(`${flag}=`)) {
      const value = entry.slice(flag.length + 1);
      return value.length > 0 ? value : undefined;
    }
  }
  return undefined;
}

/** Whether a failed radian says it does not take `acp` or `--tools core`. */
export function tooOld(stderr: string): boolean {
  return (
    /unexpected argument ['"]?--tools/i.test(stderr) ||
    /unrecognized subcommand ['"]?acp/i.test(stderr) ||
    /unknown (?:flag|option|argument) ['"]?--tools/i.test(stderr) ||
    /--tools.*(?:not (?:supported|recognized|recognised)|unknown)/i.test(stderr)
  );
}

/** The kernel's form from one radian question. */
function formOf(question: Record<string, unknown>) {
  const choices = Array.isArray(question["options"])
    ? question["options"].flatMap((option) => {
        if (!isRecord(option) || typeof option["label"] !== "string") return [];
        return [{ label: option["label"] }];
      })
    : [];
  const kind = question["kind"];
  return askQuestions([
    {
      id: typeof question["id"] === "string" ? question["id"] : "question",
      text: typeof question["prompt"] === "string" ? question["prompt"] : "Question",
      header: typeof question["header"] === "string" ? question["header"] : undefined,
      choices,
      ...(kind === "multi" ? { multiple: true } : {}),
      freeText: true,
    },
  ]);
}

function matchOption(
  request: AcpPermissionRequest,
  value: string,
): AcpPermissionOption | undefined {
  const wanted = value.trim().toLowerCase();
  if (wanted.length === 0) return undefined;
  return request.options.find(
    (option) =>
      option.optionId.trim().toLowerCase() === wanted ||
      option.name.trim().toLowerCase() === wanted,
  );
}

type RadianAnswerRead =
  | { readonly ok: true; readonly optionId?: string | undefined }
  | { readonly ok: false; readonly reason: string };

/**
 * Reads one answer for radian's own question. Radian's ACP question takes one
 * option and no free text: a choice must name an option exactly, and more than
 * one choice or any free text is refused with a reason for the caller.
 */
function readRadianAnswer(
  request: AcpPermissionRequest,
  answer: AgentAnswer | undefined,
): RadianAnswerRead {
  if (answer === undefined || answer.skipped === true) return { ok: true };
  const selected: AcpPermissionOption[] = [];
  for (const choice of answer.choices ?? []) {
    const option = matchOption(request, choice);
    if (option === undefined) {
      return { ok: false, reason: `"${choice.trim()}" is not an option of this question` };
    }
    if (!selected.some((existing) => existing.optionId === option.optionId)) selected.push(option);
  }
  const text = typeof answer.text === "string" ? answer.text.trim() : "";
  if (text.length > 0) {
    const named = matchOption(request, text);
    if (named === undefined) {
      return { ok: false, reason: "radian's ACP questions take no free-text answer" };
    }
    if (!selected.some((existing) => existing.optionId === named.optionId)) selected.push(named);
  }
  if (selected.length > 1) {
    return { ok: false, reason: "radian's ACP takes one option per question" };
  }
  const sole = selected[0];
  return { ok: true, ...(sole === undefined ? {} : { optionId: sole.optionId }) };
}

/** radian's own part of an answer's `_meta`. */
function metaOf(end: AcpStopped): Readonly<Record<string, unknown>> {
  const radian = end.meta?.["radian"];
  return isRecord(radian) ? radian : {};
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** radian's own metrics where it gives them, else the counts every ACP agent gives. */
function usageOf(end: AcpStopped, context: AcpContext | undefined): AgentUsage {
  const meta = metaOf(end);
  const metrics = isRecord(meta["metrics"]) ? meta["metrics"] : {};
  const cost = isRecord(meta["cost"]) ? numberOrUndefined(meta["cost"]["micros"]) : undefined;
  return acpUsageOf(
    {
      inputTokens: numberOrUndefined(metrics["input_uncached"]) ?? end.usage?.inputTokens,
      outputTokens: numberOrUndefined(metrics["output"]) ?? end.usage?.outputTokens,
      cachedReadTokens: numberOrUndefined(metrics["cache_read"]) ?? end.usage?.cachedReadTokens,
      cachedWriteTokens: numberOrUndefined(metrics["cache_write"]) ?? end.usage?.cachedWriteTokens,
    },
    context,
    cost ?? null,
  );
}

/** The model error radian names for a turn that neither finished nor was cancelled. */
function failedTurn(end: AcpStopped, now: () => number): AcpTurnFailure | undefined {
  if (end.stopReason === "end_turn" || end.stopReason === "cancelled") return undefined;
  const message = metaOf(end)["error"];
  if (typeof message !== "string" || message.trim().length === 0) return undefined;
  const modelError = modelErrorFromText(message);
  const passing = modelError.kind !== "usage_limit" && isPassingFailureMessage(message);
  return {
    message,
    ...(passing ? { retryable: true } : {}),
    modelError: {
      ...modelError,
      ...(typeof modelError.retry_after_secs === "number" ? { reported_at: now() } : {}),
    },
  };
}

/** What an adapter may configure for every radian session it starts. */
export interface RadianAdapterOptions extends AcpAdapterOptions {
  /** The radian executable; unset is `radian`. */
  readonly command?: string | undefined;
  /** Extra radian arguments, such as `--thinking off` or `--max-model-calls`. */
  readonly args?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly provider?: string | undefined;
}

/** Puts a request's model into radian's extra arguments, over the one they name. */
function withModel(args: readonly string[], model: string): readonly string[] {
  const at = args.findIndex((entry) => entry === "--model" || entry.startsWith("--model="));
  if (at < 0) return [...args, "--model", model];
  if (args[at] !== "--model") return args.with(at, `--model=${model}`);
  const next = args[at + 1];
  // A `--model` with no value of its own gets one; the flag after it stays.
  return next !== undefined && !next.startsWith("-") ? args.with(at + 1, model) : args.toSpliced(at + 1, 0, model);
}

/** The person's extra arguments with the provider and the model in force. */
function extraArgs(options: RadianAdapterOptions, requested: string | undefined): readonly string[] {
  const { args = [], provider, model } = options;
  const extra = [
    ...args,
    ...(provider !== undefined && flagValue(args, "--provider") === undefined ? ["--provider", provider] : []),
  ];
  if (requested !== undefined) return withModel(extra, requested);
  return model !== undefined && flagValue(extra, "--model") === undefined ? [...extra, "--model", model] : extra;
}

/** The arguments of one `radian acp`, without its MCP servers. */
function radianArgs(options: RadianAdapterOptions, request: AgentStartRequest): readonly string[] {
  const extra = extraArgs(options, request.model);
  const fused = extra.some((arg) => arg === "--max-model-calls" || arg.startsWith("--max-model-calls="));
  return [
    "acp",
    "--workspace",
    request.cwd,
    "--tools",
    "core",
    "--approval",
    "always",
    "--profile",
    "full",
    ...(fused ? [] : ["--max-model-calls", String(RADIAN_MAX_MODEL_CALLS)]),
    ...extra,
  ];
}

/** The file radian reads its MCP servers from, for as long as one run lasts. */
class McpConfig {
  private directory: string | undefined;

  /** Writes the servers of a request and returns the arguments that name the file; none for no server. */
  write(request: AgentStartRequest): readonly string[] {
    const servers = mcpServersOf(request);
    if (servers.length === 0) return [];
    this.directory = mkdtempSync(join(tmpdir(), "operad-radian-"));
    const path = join(this.directory, "mcp.json");
    const mcpServers = Object.fromEntries(
      servers.map((server) => [
        server.name,
        {
          command: server.command,
          args: [...server.args],
          ...(server.env === undefined ? {} : { env: { ...server.env } }),
        },
      ]),
    );
    writeFileSync(path, JSON.stringify({ mcpServers }));
    return ["--mcp-config", path];
  }

  async remove(): Promise<void> {
    if (this.directory === undefined) return;
    await rm(this.directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Asks a person radian's own question; false, or its refusal option, when nobody answers it. */
async function askPerson(
  request: AcpPermissionRequest,
  client: AcpClient,
  tracker: AcpUpdateTracker,
  run: { readonly runtime: SessionRuntime; readonly profile: AccessProfile; readonly secrets: readonly string[] },
): Promise<AcpPermissionAnswer> {
  const raw = acpQuestionOf(request);
  const [question] = raw === undefined ? [] : formOf(raw);
  if (raw === undefined || question === undefined) return false;
  const refusal = acpChosenOption(request, raw, undefined)?.optionId ?? false;
  const refused = (): AcpPermissionAnswer => {
    tracker.denied(String(request.toolCall["toolCallId"] ?? ""));
    return refusal;
  };
  const held = JSON.stringify(raw);
  if (run.profile.background === true || run.secrets.some((secret) => secret.length > 0 && held.includes(secret))) {
    return refused();
  }
  const got = await run.runtime.askForm({
    questions: [question],
    session: client.sessionId,
    validate: (_questionId, answer) => {
      const parsed = readRadianAnswer(request, answer);
      return parsed.ok ? undefined : parsed.reason;
    },
  });
  if (got.decision !== "answered") return refusal;
  const parsed = readRadianAnswer(request, answerFor(got.answers, question.id));
  return parsed.ok ? (parsed.optionId ?? refusal) : refused();
}

/** The radian adapter. */
export class RadianAdapter implements AgentAdapter {
  readonly name = "radian";
  private options: RadianAdapterOptions;
  private readonly grants: GrantTracker;

  constructor(options: RadianAdapterOptions = {}) {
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
    void startAcp(runtime, resumeSession, () => this.prepare(runtime, request, resumeSession));
    return runtime;
  }

  private prepare(
    runtime: SessionRuntime,
    request: AgentStartRequest,
    resumeSession: string | undefined,
  ): AcpRunOptions {
    const { options } = this;
    const secrets = options.secretValues ?? [];
    const profile = acpProfileOf(request);
    const config = new McpConfig();
    const shared = acpRunOf(runtime, request, resumeSession, options, this.grants);
    const rules: AcpEndRules = {
      agent: "radian",
      resumeSession,
      usage: usageOf,
      failed: (end, text) => {
        // A radian that streamed no text gives the whole of it with the answer.
        const whole = metaOf(end)["text"];
        if (text.length === 0 && typeof whole === "string" && whole.length > 0) {
          runtime.emit({ type: "text", text: maskSecrets(whole, secrets) });
        }
        return failedTurn(end, shared.now);
      },
    };
    return {
      ...shared,
      profile,
      program: options.command ?? "radian",
      args: () => [...radianArgs(options, request), ...config.write(request)],
      mapCall: mapRadianCall,
      verdictOf: radianVerdict,
      onCleanup: () => config.remove(),
      onReady: (_sessionId, client) => {
        runtime.setMessageHandler((text) => (client.steerSupported ? client.steer(text) : false));
      },
      onQuestion: (question, client, tracker) => askPerson(question, client, tracker, { runtime, profile, secrets }),
      onTooOld: (stderr) =>
        tooOld(stderr)
          ? `radian does not take \`acp --tools core\`; this adapter needs radian ${RADIAN_FLOOR} or newer (the version that offers ACP and the core tool set); upgrade radian`
          : undefined,
      mapEnd: (run) => acpEndOf(rules, run),
    };
  }
}

/** Creates a radian adapter with the given configuration. */
export function createRadianAdapter(options: RadianAdapterOptions = {}): RadianAdapter {
  return new RadianAdapter(options);
}

export default createRadianAdapter();
