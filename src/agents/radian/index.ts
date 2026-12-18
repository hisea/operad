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
  AgentEvent,
  AgentModelError,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
  AgentUsage,
} from "../adapter.ts";
import {
  readProfile,
  withDefaultAccess,
} from "../access/index.ts";
import { isRecord } from "../../platform/support.ts";
import { isPassingFailureMessage } from "../failures.ts";
import { systemClock, type Clock } from "../../platform/process-group.ts";
import {
  GrantTracker,
  maskSecrets,
  SessionRuntime,
} from "../runtime/session.ts";
import { directoryProblem } from "../runtime/process.ts";
import { mcpServersOf } from "../runtime/mcp.ts";
import {
  answerFor,
  askQuestions,
} from "../runtime/question-form.ts";
import {
  acpChosenOption,
  acpCountsOf,
  acpQuestionOf,
  acpStageFailure,
  modelErrorFromText,
  runAcpSession,
  type AcpEndMapping,
} from "../acp/session.ts";
import type {
  AcpEnd,
  AcpPermissionAnswer,
  AcpPermissionOption,
  AcpPermissionRequest,
} from "../acp/acp.ts";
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
  answer: { readonly choices?: readonly string[] | undefined; readonly text?: string | undefined; readonly skipped?: boolean | undefined } | undefined,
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

function metaOf(end: AcpEnd | undefined): Readonly<Record<string, unknown>> | undefined {
  if (end?.kind !== "stopped" || end.meta === null) return undefined;
  const radian = end.meta["radian"];
  return isRecord(radian) ? radian : undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function usageFor(
  end: AcpEnd | undefined,
  context: { readonly used: number; readonly window?: number } | undefined,
): AgentUsage | undefined {
  if (end?.kind !== "stopped") return undefined;
  const meta = metaOf(end);
  const metrics = meta !== undefined && isRecord(meta["metrics"]) ? meta["metrics"] : {};
  const rawCost = meta !== undefined && isRecord(meta["cost"]) ? meta["cost"] : undefined;
  const costMicros = rawCost === undefined ? undefined : numberOrUndefined(rawCost["micros"]);
  const counts = acpCountsOf(end.usage);
  const input = numberOrUndefined(metrics["input_uncached"]) ?? counts.input;
  const output = numberOrUndefined(metrics["output"]) ?? counts.output;
  const cacheRead = numberOrUndefined(metrics["cache_read"]) ?? counts.cache_read;
  const cacheWrite = numberOrUndefined(metrics["cache_write"]) ?? counts.cache_write;
  return {
    ...(input === undefined ? {} : { inputTokens: input }),
    ...(output === undefined ? {} : { outputTokens: output }),
    ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
    ...(costMicros === undefined ? { costMicros: null } : { costMicros }),
    ...(context === undefined ? {} : { contextUsed: context.used }),
    ...(context?.window === undefined ? {} : { contextWindow: context.window }),
  };
}

function finalTextOf(end: AcpEnd | undefined): string | null {
  const meta = metaOf(end);
  const value = meta?.["text"];
  return typeof value === "string" ? value : null;
}

function sessionIdOf(end: AcpEnd | undefined, resume: string | undefined): string | null {
  if (end?.kind === "stopped") return end.sessionId.length > 0 ? end.sessionId : (resume ?? null);
  if (end?.kind === "error") return end.sessionId ?? resume ?? null;
  return resume ?? null;
}

/** What an adapter may configure for every radian session it starts. */
export interface RadianAdapterOptions {
  /** The radian executable; unset is `radian`. */
  readonly command?: string | undefined;
  /** Extra radian arguments, such as `--thinking off` or `--max-model-calls`. */
  readonly args?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly provider?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly clock?: Clock | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly secretValues?: readonly string[] | undefined;
  readonly cancelGraceMs?: number | undefined;
  /** Tells the caller that a one-time permission was used; a false answer refuses it. */
  readonly useGrant?: ((waitId: string) => boolean | Promise<boolean>) | undefined;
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
    const profile = read.profile;
    const cwdProblem = directoryProblem(request.cwd);
    if (cwdProblem !== undefined) {
      runtime.end("failed", { sessionId: resumeSession ?? null, message: cwdProblem });
      return;
    }
    const program = this.options.command ?? "radian";
    const extra = [...(this.options.args ?? [])];
    if (this.options.provider !== undefined && flagValue(extra, "--provider") === undefined) {
      extra.push("--provider", this.options.provider);
    }
    if (request.model !== undefined) {
      const at = extra.findIndex((entry) => entry === "--model" || entry.startsWith("--model="));
      if (at < 0) {
        extra.push("--model", request.model);
      } else if (extra[at] === "--model") {
        const next = extra[at + 1];
        if (next !== undefined && !next.startsWith("-")) extra[at + 1] = request.model;
        else extra.splice(at + 1, 0, request.model);
      } else {
        extra[at] = `--model=${request.model}`;
      }
    } else if (this.options.model !== undefined && flagValue(extra, "--model") === undefined) {
      extra.push("--model", this.options.model);
    }
    const argv = [
      "acp",
      "--workspace",
      request.cwd,
      "--tools",
      "core",
      "--approval",
      "always",
      "--profile",
      "full",
    ];
    if (
      !extra.some(
        (arg) => arg === "--max-model-calls" || arg.startsWith("--max-model-calls="),
      )
    ) {
      argv.push("--max-model-calls", String(RADIAN_MAX_MODEL_CALLS));
    }
    argv.push(...extra);
    let mcpConfigDir: string | undefined;
    try {
      const mcpServers = mcpServersOf(request);
      if (mcpServers.length > 0) {
        mcpConfigDir = mkdtempSync(join(tmpdir(), "operad-radian-"));
        const configPath = join(mcpConfigDir, "mcp.json");
        writeFileSync(
          configPath,
          JSON.stringify({
            mcpServers: Object.fromEntries(
              mcpServers.map((server) => [
                server.name,
                {
                  command: server.command,
                  args: [...server.args],
                  ...(server.env === undefined ? {} : { env: { ...server.env } }),
                },
              ]),
            ),
          }),
        );
        argv.push("--mcp-config", configPath);
      }

      await runAcpSession({
        runtime,
        cwd: request.cwd,
        prompt: request.prompt,
        profile,
        program,
        args: argv,
        ...(this.options.env === undefined ? {} : { env: this.options.env }),
        ...(resumeSession === undefined ? {} : { resumeSession }),
        secrets,
        now,
        clock,
        ...(this.options.cancelGraceMs === undefined
          ? {}
          : { cancelGraceMs: this.options.cancelGraceMs }),
        mapCall: mapRadianCall,
        verdictOf: radianVerdict,
        useGrant: (waitId) => this.grants.use(waitId),
        usedGrants: new Set<string>(),
        onCleanup: async () => {
          if (mcpConfigDir !== undefined) {
            const directory = mcpConfigDir;
            mcpConfigDir = undefined;
            await rm(directory, { recursive: true, force: true }).catch(() => undefined);
          }
        },
        onReady: (_sessionId, client) => {
          if (client.steerSupported) {
            runtime.setMessageHandler((text) => client.steer(text));
          } else {
            runtime.setMessageHandler(() => false);
          }
        },
        onQuestion: async (request: AcpPermissionRequest, client, tracker) => {
          const raw = acpQuestionOf(request);
          const form = raw === undefined ? [] : formOf(raw);
          if (raw === undefined || form.length === 0) return false;
          const held = JSON.stringify(raw);
          if (
            profile.background === true ||
            secrets.some((secret) => secret.length > 0 && held.includes(secret))
          ) {
            tracker.denied(String(request.toolCall["toolCallId"] ?? ""));
            const option = acpChosenOption(request, raw, undefined);
            return option?.optionId ?? false;
          }
          const got = await runtime.askForm({
            questions: form,
            session: client.sessionId,
            validate: (_questionId, answer) => {
              const parsed = readRadianAnswer(request, answer);
              return parsed.ok ? undefined : parsed.reason;
            },
          });
          if (got.decision !== "answered") {
            const option = acpChosenOption(request, raw, undefined);
            return option?.optionId ?? false;
          }
          const question = form[0];
          if (question === undefined) return false;
          const answer = answerFor(got.answers, question.id);
          const parsed = readRadianAnswer(request, answer);
          if (!parsed.ok) {
            tracker.denied(String(request.toolCall["toolCallId"] ?? ""));
            return acpChosenOption(request, raw, undefined)?.optionId ?? false;
          }
          if (parsed.optionId === undefined) {
            const option = acpChosenOption(request, raw, undefined);
            return option?.optionId ?? false;
          }
          return parsed.optionId;
        },
      onTooOld: (stderr) =>
        tooOld(stderr)
          ? `radian does not take \`acp --tools core\`; this adapter needs radian ${RADIAN_FLOOR} or newer (the version that offers ACP and the core tool set); upgrade radian`
          : undefined,
      mapEnd: ({ end, exit, text, context, stopRequested }): AcpEndMapping => {
        const sessionId = sessionIdOf(end, resumeSession);
        if (stopRequested) return { reason: "cancelled", sessionId };
        if (end === undefined) {
          const tail = exit.stderrTail.trim();
          const message =
            `radian ended without a result (exit code ${exit.code ?? 0})` +
            (tail.length > 0 ? `: ${tail}` : "");
          return {
            reason: "failed",
            sessionId,
            message,
            ...(isPassingFailureMessage(message) ? { retryable: true } : {}),
          };
        }
        if (end.kind === "error") {
          const failed = acpStageFailure(end, resumeSession, "radian");
          return {
            reason: "failed",
            sessionId,
            message: failed.message,
            ...(isPassingFailureMessage(end.error.message) ? { retryable: true } : {}),
          };
        }
        const usage = usageFor(end, context);
        const meta = metaOf(end);
        const metaText = finalTextOf(end);
        if (text.length === 0 && metaText !== null && metaText.length > 0) {
          runtime.emit({ type: "text", text: maskSecrets(metaText, secrets) });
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
            message: `radian did not continue the session ${resumeSession}; it answered with ${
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
        const errorText = meta?.["error"];
        if (typeof errorText === "string" && errorText.trim().length > 0) {
          const classified = modelErrorFromText(errorText);
          const retry = classified.retry_after_secs;
          const modelError: AgentModelError = {
            ...classified,
            ...(typeof retry === "number" ? { reported_at: now() } : {}),
          };
          const retryable =
            classified.kind !== "usage_limit" && isPassingFailureMessage(errorText);
          return {
            reason: "failed",
            sessionId,
            ...(usage === undefined ? {} : { usage }),
            message: errorText,
            ...(retryable ? { retryable: true } : {}),
            modelError,
          };
        }
        return {
          reason: "failed",
          sessionId,
          ...(usage === undefined ? {} : { usage }),
          message: `radian stopped with ${end.stopReason}`,
        };
      },
      });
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
      if (mcpConfigDir !== undefined) {
        await rm(mcpConfigDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
}

/** Creates a radian adapter with the given configuration. */
export function createRadianAdapter(options: RadianAdapterOptions = {}): RadianAdapter {
  return new RadianAdapter(options);
}

export default createRadianAdapter();
