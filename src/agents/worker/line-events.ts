/**
 * What one line of a worker says as AgentEvent values. Each kind of line is read
 * by a plain function; LineReader holds only what later lines depend on: the
 * text and thinking already passed on, the tokens counted, the agent's session
 * and whether the result came. It sends nothing and does not know whether the
 * session ended: local.ts does.
 */

import type { AgentCompaction, AgentEvent, AgentModelError, AgentUsage } from "../adapter.ts";
import { isRecord } from "../../platform/support.ts";

type Line = Readonly<Record<string, unknown>>;
type EndEvent = Extract<AgentEvent, { type: "end" }>;

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function usageOf(value: unknown): AgentUsage | undefined {
  if (!isRecord(value)) return undefined;
  const input = finiteNumber(value["input"]);
  const output = finiteNumber(value["output"]);
  const cacheRead = finiteNumber(value["cache_read"]);
  const cacheWrite = finiteNumber(value["cache_write"]);
  const inputTokens = input !== undefined ? input : finiteNumber(value["input_tokens"]);
  const outputTokens = output !== undefined ? output : finiteNumber(value["output_tokens"]);
  const cacheReadTokens = cacheRead !== undefined ? cacheRead : finiteNumber(value["cache_read_input_tokens"]);
  const cacheWriteTokens = cacheWrite !== undefined ? cacheWrite : finiteNumber(value["cache_creation_input_tokens"]);
  const usage: AgentUsage = {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
  };
  return Object.keys(usage).length === 0 ? undefined : usage;
}

function modelErrorOf(value: unknown): AgentModelError | undefined {
  if (!isRecord(value) || value["kind"] !== "usage_limit") return undefined;
  const message = value["message"];
  if (typeof message !== "string") return undefined;
  const rateLimitType = value["rateLimitType"];
  const resetsAt = value["resetsAt"];
  const retryAfter = value["retry_after_secs"];
  const reportedAt = value["reported_at"];
  return {
    kind: "usage_limit",
    message,
    rateLimitType: typeof rateLimitType === "string" ? rateLimitType : null,
    resetsAt: typeof resetsAt === "number" && Number.isFinite(resetsAt) ? resetsAt : null,
    retry_after_secs:
      typeof retryAfter === "number" && Number.isFinite(retryAfter) ? retryAfter : null,
    reported_at: typeof reportedAt === "number" && Number.isFinite(reportedAt) ? reportedAt : null,
  };
}

function addUsage(current: AgentUsage | undefined, next: AgentUsage): AgentUsage {
  const add = (left: number | undefined, right: number | undefined): number | undefined =>
    left === undefined && right === undefined ? undefined : (left ?? 0) + (right ?? 0);
  const inputTokens = add(current?.inputTokens, next.inputTokens);
  const outputTokens = add(current?.outputTokens, next.outputTokens);
  const cacheReadTokens = add(current?.cacheReadTokens, next.cacheReadTokens);
  const cacheWriteTokens = add(current?.cacheWriteTokens, next.cacheWriteTokens);
  const costMicros =
    typeof next.costMicros === "number"
      ? (typeof current?.costMicros === "number" ? current.costMicros : 0) + next.costMicros
      : current?.costMicros;
  const contextUsed = next.contextUsed ?? current?.contextUsed;
  const contextWindow = next.contextWindow ?? current?.contextWindow;
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(costMicros === undefined ? {} : { costMicros }),
    ...(contextUsed === undefined ? {} : { contextUsed }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  };
}

function hasTokenCounts(usage: AgentUsage): boolean {
  return (
    usage.inputTokens !== undefined ||
    usage.outputTokens !== undefined ||
    usage.cacheReadTokens !== undefined ||
    usage.cacheWriteTokens !== undefined
  );
}

function compactionOf(value: unknown): AgentCompaction | undefined {
  if (!isRecord(value)) return undefined;
  const reason = value["reason"];
  const before = finiteNumber(value["before"]);
  if ((reason !== "threshold" && reason !== "manual") || before === undefined) return undefined;
  const after = finiteNumber(value["after"]);
  return {
    reason,
    before,
    ...(after === undefined ? {} : { after }),
    flushed: value["flushed"] === true,
  };
}

function resultUsage(value: unknown): AgentUsage {
  if (!isRecord(value)) return {};
  const base = usageOf(value["usage"]) ?? {};
  const cost = value["cost"];
  const costMicros = isRecord(cost)
    ? finiteNumber(cost["micros"]) ?? null
    : cost === null
      ? null
      : undefined;
  const costIncomplete = isRecord(cost) && cost["incomplete"] === true ? (true as const) : undefined;
  const context = isRecord(value["context"]) ? value["context"] : undefined;
  const contextUsed = context === undefined ? undefined : finiteNumber(context["used"]);
  const contextWindow = context === undefined ? undefined : finiteNumber(context["window"]);
  return {
    ...base,
    ...(costMicros === undefined ? {} : { costMicros }),
    ...(costIncomplete === undefined ? {} : { costIncomplete }),
    ...(contextUsed === undefined ? {} : { contextUsed }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  };
}

/** A new try of the model request; a line without its three numbers says nothing. */
function retryStart(line: Line): AgentEvent[] {
  const attempt = finiteNumber(line["attempt"]);
  const maxAttempts = finiteNumber(line["maxAttempts"]);
  const delayMs = finiteNumber(line["delayMs"]);
  if (attempt === undefined || maxAttempts === undefined || delayMs === undefined) return [];
  const reason = line["reason"];
  return [
    {
      type: "retry-start",
      attempt,
      maxAttempts,
      delayMs,
      reason: typeof reason === "string" ? reason : "the model request failed",
    },
  ];
}

function rateLimit(line: Line): AgentEvent[] {
  const status = line["status"];
  if (typeof status !== "string") return [];
  const rateLimitType = line["rateLimitType"];
  return [
    {
      type: "rate-limit",
      status,
      rateLimitType: typeof rateLimitType === "string" ? rateLimitType : null,
      resetsAt: finiteNumber(line["resetsAt"]) ?? null,
    },
  ];
}

function toolStart(line: Line): AgentEvent[] {
  const id = line["toolCallId"];
  const name = line["toolName"];
  if (typeof id !== "string" || typeof name !== "string") return [];
  const summary = line["input"];
  return [{ type: "tool-start", id, name, ...(typeof summary === "string" ? { summary } : {}) }];
}

function toolEnd(line: Line): AgentEvent[] {
  const id = line["toolCallId"];
  if (typeof id !== "string") return [];
  const name = line["toolName"];
  const error = line["error"];
  const durationMs = finiteNumber(line["durationMs"]);
  return [
    {
      type: "tool-end",
      id,
      ...(typeof name === "string" ? { name } : {}),
      ...(line["isError"] === true ? { error: typeof error === "string" ? error : "failed" } : {}),
      ...(durationMs === undefined ? {} : { durationMs }),
    },
  ];
}

/** The kinds of line that say the same whatever came before them. Every kind not named here or in LineReader is left out. */
const ALONE: ReadonlyMap<string, (line: Line) => AgentEvent[]> = new Map([
  ["retry_start", retryStart],
  ["retry_end", (line: Line): AgentEvent[] => [{ type: "retry-end", success: line["success"] === true }]],
  ["rate_limit", rateLimit],
  ["tool_execution_start", toolStart],
  ["tool_execution_end", toolEnd],
]);

/** A stop decides over what the worker says; a word not known is a failure. */
function endReason(result: unknown, stopRequested: boolean): EndEvent["reason"] {
  if (stopRequested || result === "cancelled") return "cancelled";
  return result === "done" ? "done" : "failed";
}

/** What a run ended by its result line is, given what was seen before it. */
export function endOf(
  line: Line,
  seen: {
    readonly stopRequested: boolean;
    readonly sessionId: string | null;
    readonly usage: AgentUsage | undefined;
  },
): EndEvent {
  const reason = endReason(line["result"], seen.stopRequested);
  const message = line["message"];
  const signInCommand = line["signInCommand"];
  const modelError = modelErrorOf(line["modelError"]);
  const compaction = compactionOf(line["compaction"]);
  const usage = resultUsage(line);
  // A cancelled run may end before its tokens are summed: what its messages counted stands.
  const counted = reason === "cancelled" && !hasTokenCounts(usage) ? seen.usage : undefined;
  return {
    type: "end",
    reason,
    sessionId: seen.sessionId,
    ...(typeof message === "string" ? { message } : {}),
    usage: { ...counted, ...usage },
    ...(reason === "failed" && line["retryable"] === true ? { retryable: true } : {}),
    ...(typeof signInCommand === "string" && signInCommand.length > 0 ? { signInCommand } : {}),
    ...(modelError === undefined ? {} : { modelError }),
    ...(compaction === undefined ? {} : { compaction }),
  };
}

/** Reads the lines of one run in their order. */
export class LineReader {
  /** The agent's session, once a line named it. */
  sessionId: string | null = null;
  /** Whether the line that ends the run came. */
  resultSeen = false;
  private text = "";
  private thinking = "";
  private anyText = false;
  /** The tokens the messages counted so far. */
  usage: AgentUsage | undefined;

  read(line: unknown, stopRequested: boolean): AgentEvent[] {
    if (!isRecord(line)) return [];
    const type = line["type"];
    if (typeof type !== "string") return [];
    switch (type) {
      case "text_delta":
        return this.textDelta(line["text"]);
      case "text_end":
        return this.textEnd(line["text"]);
      case "thinking_delta":
        return this.thinkingDelta(line["text"]);
      case "thinking_end":
        return this.thinkingEnd(line["text"]);
      case "message_end":
        return this.messageEnd(line);
      case "session":
        this.nameSession(line["sessionId"]);
        return [];
      case "result":
        return this.result(line, stopRequested);
      default:
        return ALONE.get(type)?.(line) ?? [];
    }
  }

  private say(text: string): AgentEvent[] {
    this.anyText = true;
    return [{ type: "text", text }];
  }

  private textDelta(text: unknown): AgentEvent[] {
    if (typeof text !== "string" || text.length === 0) return [];
    this.text += text;
    return this.say(text);
  }

  /** The full text of a message: only what its increments left out is new. One that differs from them is not said again. */
  private textEnd(text: unknown): AgentEvent[] {
    if (typeof text !== "string" || !text.startsWith(this.text)) return [];
    const rest = text.slice(this.text.length);
    if (rest.length === 0) return [];
    this.text = text;
    return this.say(rest);
  }

  private thinkingDelta(text: unknown): AgentEvent[] {
    if (typeof text !== "string" || text.length === 0) return [];
    this.thinking += text;
    return [{ type: "thinking", text }];
  }

  /** The full text of one block: only what its increments left out is new. */
  private thinkingEnd(text: unknown): AgentEvent[] {
    const seen = this.thinking;
    this.thinking = "";
    if (typeof text !== "string" || !text.startsWith(seen)) return [];
    const rest = text.slice(seen.length);
    return rest.length === 0 ? [] : [{ type: "thinking", text: rest }];
  }

  private messageEnd(line: Line): AgentEvent[] {
    this.text = "";
    this.thinking = "";
    const usage = usageOf(line["usage"]);
    if (usage === undefined) return [];
    this.usage = addUsage(this.usage, usage);
    return [{ type: "usage", usage }];
  }

  private nameSession(id: unknown): void {
    if (typeof id === "string") this.sessionId = id;
  }

  /** The end of the run, after its last message when nothing was said before. */
  private result(line: Line, stopRequested: boolean): AgentEvent[] {
    this.resultSeen = true;
    this.nameSession(line["sessionId"]);
    const last = line["finalMessage"];
    const said = !this.anyText && typeof last === "string" && last.trim().length > 0 ? this.say(last) : [];
    return [...said, endOf(line, { stopRequested, sessionId: this.sessionId, usage: this.usage })];
  }
}
