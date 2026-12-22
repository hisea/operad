/** Turns the events of pi's session into the lines of one run. */

import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { firstErrorLine, REFUSED_IN_LOG, summarizeCall } from "../access/index.ts";
import { maskSecrets, toolOutputLines, type Increments } from "../worker/lines.ts";
import type { MidRunMessages } from "./messages.ts";
import type { PiRun } from "./run.ts";
import { textOf, type Tally } from "./tally.ts";

type EventOf<Type extends AgentSessionEvent["type"]> = Extract<AgentSessionEvent, { type: Type }>;

export interface PiEventsOptions {
  readonly run: PiRun;
  readonly tally: Tally;
  readonly increments: Increments;
  readonly messages: MidRunMessages;
  /** The turn that ran is over: nothing more of it will come. */
  readonly settled: () => void;
}

export class PiEvents {
  readonly #started = new Map<string, number>();
  readonly #now: () => number;

  constructor(private readonly options: PiEventsOptions) {
    this.#now = options.run.hooks.now ?? Date.now;
  }

  take(event: AgentSessionEvent): void {
    const { run, messages } = this.options;
    switch (event.type) {
      case "message_start":
        if (event.message.role === "user") messages.read(textOf(event.message.content, ""));
        return;
      case "message_update":
        if (!run.quiet) this.#streamed(event.assistantMessageEvent);
        return;
      case "message_end":
        this.#messageEnded(event.message);
        return;
      case "auto_retry_start":
        run.io.line({
          type: "retry_start",
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
          delayMs: event.delayMs,
          reason: maskSecrets(event.errorMessage || "the model request failed", run.secrets),
        });
        return;
      case "auto_retry_end":
        run.io.line({ type: "retry_end", success: event.success });
        return;
      case "tool_execution_start":
        this.#toolStarted(event);
        return;
      case "tool_execution_end":
        this.#toolEnded(event);
        return;
      case "agent_settled":
        run.io.line({ type: "agent_settled", aborted: event.aborted });
        this.options.settled();
        return;
      default:
        return;
    }
  }

  #streamed(update: EventOf<"message_update">["assistantMessageEvent"]): void {
    const { increments } = this.options;
    switch (update.type) {
      case "text_delta":
        increments.text(update.delta);
        return;
      case "thinking_delta":
        increments.thinking(update.delta);
        return;
      case "thinking_end":
        increments.endThinking(update.content);
        return;
      default:
        return;
    }
  }

  #messageEnded(message: EventOf<"message_end">["message"]): void {
    const { run, tally, increments } = this.options;
    if (message.role !== "assistant") return;
    if (!run.quiet) increments.endMessage(textOf(message.content, ""));
    const { text, ...counted } = tally.add(message);
    // The save turn's usage and price count; its text does not show.
    run.io.line(run.quiet || text === undefined ? counted : { ...counted, text });
  }

  #toolStarted(event: EventOf<"tool_execution_start">): void {
    const { run } = this.options;
    const at = this.#now();
    this.#started.set(event.toolCallId, at);
    const summary = summarizeCall(run.profile(), event.toolName, event.args, run.input.cwd, {
      secrets: run.input.secretValues,
      keepLines: true,
    });
    run.io.line({
      type: "tool_execution_start",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      at,
      ...(summary === undefined ? {} : { input: summary }),
    });
  }

  /** Why a call failed, in one line; a refused call names only that. */
  #errorOf(event: EventOf<"tool_execution_end">, content: unknown): string | undefined {
    const { run } = this.options;
    if (run.blocked.has(event.toolCallId)) return REFUSED_IN_LOG;
    return event.isError ? firstErrorLine(textOf(content), { secrets: run.input.secretValues }) : undefined;
  }

  #toolEnded(event: EventOf<"tool_execution_end">): void {
    const { run } = this.options;
    const begun = this.#started.get(event.toolCallId);
    this.#started.delete(event.toolCallId);
    const result: unknown = event.result;
    const content: unknown = typeof result === "object" && result !== null ? Reflect.get(result, "content") : result;
    // A refused call printed nothing; its result is the refusal the model
    // already gets, and only the end line names it.
    const output = run.blocked.has(event.toolCallId) ? "" : textOf(content, "");
    for (const part of output.length === 0 ? [] : toolOutputLines(output, run.secrets)) {
      run.io.line({ type: "tool_output", toolCallId: event.toolCallId, text: part.text });
    }
    const error = this.#errorOf(event, content);
    run.io.line({
      type: "tool_execution_end",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      isError: event.isError,
      durationMs: begun === undefined ? (event.durationMs ?? 0) : Math.max(0, this.#now() - begun),
      ...(error === undefined ? {} : { error }),
    });
  }
}
