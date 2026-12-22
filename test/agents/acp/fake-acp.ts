/**
 * What the stand-ins for `grok` and `agy` share: ACP over stdio, acting by
 * `<prefix>_MODE`. A stand-in starts no agent and reaches no model.
 *
 * Environment: `<prefix>_MODE`; `<prefix>_RECORD` (every message the client
 * sends, and what the fake answers, as JSON lines); `<prefix>_MARKER` (the pid
 * is written there once the prompt starts); `<prefix>_RELEASE` (a path the
 * `gated` mode waits for); `<prefix>_LOAD_SESSION` (the session a load is
 * answered with); `<prefix>_CONFIG_ERROR` (what a config option is refused
 * with).
 *
 * Modes handled here: `gated`, `cancel`, `signed-out`, `network-error` and
 * `text-blocks` (two streamed text blocks with a tool call between them). Every
 * other mode is the agent's own.
 */

import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { waitForRelease } from "../support.ts";

export type Json = Record<string, unknown>;

/** One prompt, as the agent's own part of it sees it. */
export interface Turn {
  readonly mode: string;
  update(value: Json): void;
  /** Words of the reply, one chunk each. */
  say(...texts: readonly string[]): void;
  /** Asks whether this call may run, and says whether it may. */
  permission(toolCall: Json): Promise<boolean>;
  finish(stopReason: string, extra?: Json): void;
  /** Resolves once the client asks the turn to stop; without this wait the stop ends the turn. */
  cancelled(): Promise<void>;
  /** Answers the prompt with this result as it is. */
  answer(result: Json): void;
}

export interface AcpAgent {
  readonly prefix: "FAKE_GROK" | "FAKE_AGY";
  readonly session: string;
  /** The result of `initialize`. */
  readonly initialized: Json;
  /** The results of `session/new` and of `session/load`, but for the session id. */
  readonly created: Json;
  readonly loaded: Json;
  /** The result of `session/set_config_option`. */
  readonly configured: Json;
  /** The ids of the options a permission request offers. */
  readonly allow: string;
  readonly options: readonly Json[];
  /** The prompt's result. */
  finished(sessionId: string, stopReason: string, extra: Json): Json;
  /** The updates sent before a permission request and after its answer. */
  asking(toolCall: Json): readonly Json[];
  answered(toolCall: Json, allowed: boolean): Json;
  /** What a refused call does to the turn. */
  refused?(turn: Turn, toolCall: Json): void;
  /** The tool call between the two blocks of `text-blocks`. */
  readonly read: readonly Json[];
  prompted(turn: Turn): Promise<void>;
  /** After the answer to `session/new`; `before` is set to send first. */
  afterNew?(update: (value: Json) => void, before: boolean): void;
}

export function serveAcp(agent: AcpAgent): void {
  const env = (name: string): string | undefined => process.env[`${agent.prefix}_${name}`];
  const mode = env("MODE") ?? "done";

  function record(value: Json): void {
    const path = env("RECORD");
    if (path !== undefined) appendFileSync(path, `${JSON.stringify(value)}\n`);
  }

  function send(value: Json): void {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
  }

  function error(id: unknown, code: number, message: string): void {
    send({ id, error: { code, message } });
  }

  let nextId = 1;
  const pending = new Map<number, (message: Json) => void>();
  let promptId: unknown = null;
  let promptSession: string | null = null;
  let cancelResolve: (() => void) | null = null;

  function update(value: Json): void {
    send({ method: "session/update", params: { sessionId: promptSession ?? agent.session, update: value } });
  }

  function finish(id: unknown, stopReason: string, extra: Json = {}): void {
    if (promptId === id) promptId = null;
    send({ id, result: agent.finished(promptSession ?? agent.session, stopReason, extra) });
  }

  function selected(message: Json): string | undefined {
    const outcome = (message["result"] as { outcome?: Json } | undefined)?.outcome;
    return outcome?.["outcome"] === "selected" ? String(outcome["optionId"]) : undefined;
  }

  function started(): void {
    const marker = env("MARKER");
    if (marker !== undefined) writeFileSync(marker, String(process.pid));
  }

  async function prompted(id: unknown, params: Json): Promise<void> {
    promptId = id;
    promptSession = typeof params["sessionId"] === "string" ? params["sessionId"] : null;
    const cancelled = (): Promise<void> =>
      new Promise<void>((resolve) => {
        cancelResolve = resolve;
      });
    const turn: Turn = {
      mode,
      update,
      say: (...texts) => {
        for (const text of texts) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      },
      permission: async (toolCall) => {
        for (const value of agent.asking(toolCall)) update(value);
        const request = { sessionId: promptSession ?? agent.session, toolCall: { ...toolCall, status: "pending" }, options: agent.options };
        const ask = nextId++;
        record({ type: "request", id: ask, method: "session/request_permission", params: request });
        send({ id: ask, method: "session/request_permission", params: request });
        const choice = selected(await new Promise<Json>((resolve) => pending.set(ask, resolve)));
        record({ type: "decision", choice: choice ?? null });
        const allowed = choice === agent.allow;
        update(agent.answered(toolCall, allowed));
        if (!allowed) agent.refused?.(turn, toolCall);
        return allowed;
      },
      finish: (stopReason, extra) => finish(id, stopReason, extra),
      cancelled,
      answer: (result) => send({ id, result }),
    };

    if (mode === "gated") {
      started();
      await waitForRelease(env("RELEASE"));
    }
    if (mode === "cancel") {
      const stop = cancelled();
      started();
      await stop;
      finish(id, "cancelled", { cancellationCategory: "MidTurnAbort" });
      return;
    }
    if (mode === "signed-out") {
      error(id, -32000, "Authentication required");
      return;
    }
    if (mode === "network-error") {
      error(id, -32000, "ECONNRESET: The socket connection was closed unexpectedly");
      return;
    }
    if (mode === "text-blocks") {
      turn.say("First ", "block.");
      for (const value of agent.read) update(value);
      turn.say("Second ", "block.");
      finish(id, "end_turn");
      return;
    }
    await agent.prompted(turn);
  }

  createInterface({ input: process.stdin }).on("line", (line) => {
    let message: Json;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== "object" || parsed === null) return;
      message = parsed as Json;
    } catch {
      return;
    }
    const { id, method } = message;
    if (id !== undefined && method === undefined && typeof id === "number" && pending.has(id)) {
      const resolve = pending.get(id);
      pending.delete(id);
      resolve?.(message);
      return;
    }
    if (typeof method !== "string") return;
    record({ type: "method", method, params: message["params"] });
    const params = (message["params"] ?? {}) as Json;
    switch (method) {
      case "initialize":
        send({ id, result: agent.initialized });
        break;
      case "session/new":
        agent.afterNew?.(update, true);
        send({ id, result: { sessionId: agent.session, ...agent.created } });
        agent.afterNew?.(update, false);
        break;
      case "session/load": {
        const requested = typeof params["sessionId"] === "string" ? params["sessionId"] : agent.session;
        send({ id, result: { sessionId: env("LOAD_SESSION") ?? requested, ...agent.loaded } });
        break;
      }
      case "session/set_config_option": {
        const refusal = env("CONFIG_ERROR");
        if (refusal === undefined) send({ id, result: agent.configured });
        else error(id, -32602, refusal);
        break;
      }
      case "session/prompt":
        void prompted(id, params);
        break;
      case "session/cancel":
        record({ type: "cancel" });
        if (cancelResolve !== null) {
          const done = cancelResolve;
          cancelResolve = null;
          done();
        } else if (promptId !== null) {
          finish(promptId, "cancelled", { cancellationCategory: "MidTurnAbort" });
        }
        break;
      default:
        error(id, -32601, `method not supported: ${method}`);
        break;
    }
  });
}
