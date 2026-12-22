/** What a pi run used and said, counted from the messages of its model. */

import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { messageSummary } from "../access/index.ts";
import type { WorkerLine, WorkerUsage } from "./protocol.ts";

type AssistantMessage = Extract<
  Extract<AgentSessionEvent, { type: "message_end" }>["message"],
  { role: "assistant" }
>;
type MessageEndLine = Extract<WorkerLine, { type: "message_end"; role: "assistant" }>;

/** The text of an assistant message, thinking and tool calls left out. */
export function textOf(content: unknown, join = " "): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: unknown) =>
      typeof block === "object" && block !== null && Reflect.get(block, "type") === "text"
        ? String(Reflect.get(block, "text") ?? "")
        : "",
    )
    .join(join);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The price of one message in USD, or null when pi gave none. */
function priceOf(usage: unknown): number | null {
  if (typeof usage !== "object" || usage === null) return null;
  const cost: unknown = Reflect.get(usage, "cost");
  if (typeof cost !== "object" || cost === null) return null;
  return finite(Reflect.get(cost, "total"));
}

/** What the messages of one run used, and what the last of them said. */
export class Tally {
  readonly usage: WorkerUsage = {};
  #total = 0;
  #priced = 0;
  #unpriced = 0;
  /**
   * How the last message ended (pi-ai StopReason). `stop` is the model
   * finishing its answer and `toolUse` is a round that goes on with the tool's
   * result: these end a turn well (the last one of a turn is `stop`).
   * `length` means the model ran out of room (context or output); `error` is a
   * failure the provider reported; `aborted` is a cancel. `pending` and
   * `deferred` are not ends. Only `stop` is a done turn; `length` is handled
   * by compacting once and going on, else it fails.
   */
  lastStop: string | undefined;
  lastError: string | undefined;
  /** The text of the last assistant message of this run that said anything; never an earlier run's. */
  lastText: string | undefined;
  lastUsage: Required<WorkerUsage> | undefined;

  /** The context of the last message, as the model counted it. */
  get contextUsed(): number | undefined {
    const last = this.lastUsage;
    return last === undefined ? undefined : last.input + last.cache_read + last.cache_write;
  }

  /** Counts one message of the model; the line that tells of it. */
  add(message: AssistantMessage): MessageEndLine {
    const usage = message.usage;
    const counts = {
      input: finite(usage.input) ?? 0,
      output: finite(usage.output) ?? 0,
      cache_read: finite(usage.cacheRead) ?? 0,
      cache_write: finite(usage.cacheWrite) ?? 0,
    };
    for (const key of ["input", "output", "cache_read", "cache_write"] as const) {
      this.usage[key] = (this.usage[key] ?? 0) + counts[key];
    }
    this.lastUsage = counts;
    const price = priceOf(usage);
    if (price === null) this.#unpriced += 1;
    else {
      this.#priced += 1;
      this.#total += price;
    }
    this.lastStop = message.stopReason;
    // A later success clears the earlier failed attempt: only the last message decides the run.
    this.lastError = message.stopReason === "error" ? (message.errorMessage ?? "the model failed") : undefined;
    const spoken = textOf(message.content, "");
    if (spoken.trim().length > 0) this.lastText = spoken;
    const said = messageSummary(textOf(message.content));
    return {
      type: "message_end",
      role: "assistant",
      ...(said === undefined ? {} : { text: said }),
      stopReason: message.stopReason,
      usage: counts,
      cost: price === null ? null : { total: price },
    };
  }

  /**
   * The price of the messages that had one; `incomplete` when some did not.
   * Null when no message had a price.
   */
  get cost(): { micros: number; incomplete?: true } | null {
    if (this.#priced === 0) return null;
    const micros = Math.round(this.#total * 1e6);
    return this.#unpriced > 0 ? { micros, incomplete: true } : { micros };
  }
}
