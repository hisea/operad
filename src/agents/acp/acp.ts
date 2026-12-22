/**
 * An ACP (Agent Client Protocol) client for the harnesses that talk to their
 * agent over it: JSON-RPC 2.0, one message per line, on the agent's stdio.
 *
 * The client is a state machine, not a process owner. `runAgent` starts the
 * agent in interactive mode and hands each stdout line to `handleLine`; the
 * client answers through the `reply` function `runAgent` gives it. The first
 * line to send (`initialize`) is `first`, which the caller passes as the
 * run's stdin.
 *
 * The run is: `initialize`, then `session/new` (or `session/load` when a
 * session is resumed), then one `session/set_config_option` per setting, then
 * `session/prompt`. The `session/update` stream is handed to `onUpdate` while
 * the prompt runs; what `session/load` replays of an earlier conversation is
 * dropped. `session/request_permission` goes to `onPermission`. `cancel` sends
 * `session/cancel`. A stopped prompt can ask `nextPrompt` for one more
 * `session/prompt` in the same session; otherwise `ended` settles once with
 * how the prompt ended.
 *
 * The client keeps no timers: how long a silent agent may be silent is the
 * caller's `stallMs` and `wallMs` of `runAgent`.
 */

import { isRecord } from "../../platform/support.ts";

/** The ACP protocol version this client speaks. */
export const ACP_PROTOCOL_VERSION = 1;

/** The token counts of one prompt, as the agent reports them. */
export interface AcpUsage {
  readonly totalTokens?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedReadTokens?: number | null;
  readonly cachedWriteTokens?: number | null;
  readonly thoughtTokens?: number | null;
}

/** An error response of the agent. */
export interface AcpError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

/** The stage of the run an error came from. */
export type AcpStage = "initialize" | "session" | "config" | "prompt";

export type AcpEnd =
  | {
      readonly kind: "stopped";
      /** `end_turn`, `max_tokens`, `max_turn_requests`, `refusal` or `cancelled`. */
      readonly stopReason: string;
      readonly usage: AcpUsage | null;
      /** The `_meta` of the prompt response, as the agent wrote it. */
      readonly meta: Readonly<Record<string, unknown>> | null;
      readonly sessionId: string;
    }
  | {
      readonly kind: "error";
      readonly stage: AcpStage;
      /** The setting a `config` stage error is about. */
      readonly configId?: string;
      readonly error: AcpError;
      readonly sessionId: string | null;
      /** The session the agent answered a load with, when it is not the one asked for. */
      readonly otherSession?: string;
    };

/** One permission option the agent offers. */
export interface AcpPermissionOption {
  readonly optionId: string;
  readonly name: string;
  readonly kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

/** What the client answers a permission request with: allow once, or one option id. */
export type AcpPermissionAnswer = boolean | string;

/** A `session/request_permission` request. */
export interface AcpPermissionRequest {
  readonly sessionId: string;
  /** The tool call as the agent describes it: `toolCallId`, `title`, `kind`, `rawInput`, `locations`. */
  readonly toolCall: Readonly<Record<string, unknown>>;
  readonly options: readonly AcpPermissionOption[];
}

export interface AcpClientOptions {
  readonly cwd: string;
  /** The prompt as ACP content blocks. */
  readonly prompt: readonly Readonly<Record<string, unknown>>[];
  /** Continue this session; the agent must offer `loadSession`. */
  readonly resumeSession?: string | undefined;
  /** Session settings to apply before the prompt, in order. */
  readonly config?: readonly { readonly configId: string; readonly value: string }[] | undefined;
  /** MCP servers the agent starts, as ACP stdio servers: `{ name, command, args, env }`. */
  readonly mcpServers?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly clientName: string;
  readonly clientVersion?: string | undefined;
  /**
   * A command the agent must offer before the prompt is sent. The prompt waits
   * for the agent's first `available_commands_update`; when that update does
   * not name this command, the run ends with an error at the session stage and
   * the prompt is never sent.
   */
  readonly requireCommand?: string | undefined;
  /** The session is open (or loaded) and the settings are about to be sent. */
  readonly onReady?: ((sessionId: string) => void) | undefined;
  /** Each `session/update` of the running prompt, in order. */
  readonly onUpdate: (update: Readonly<Record<string, unknown>>) => void | Promise<void>;
  /**
   * Decides whether a stopped prompt gets another prompt in the same session
   * instead of ending the run. Return the prompt's content blocks, or
   * undefined to end.
   */
  readonly nextPrompt?:
    | ((
        end: Extract<AcpEnd, { kind: "stopped" }>,
      ) => readonly Readonly<Record<string, unknown>>[] | undefined)
    | undefined;
  /**
   * Whether the call runs once, or the `optionId` of one option the agent
   * offered. False, or an option id the agent did not offer, refuses it.
   */
  readonly onPermission: (request: AcpPermissionRequest) => Promise<AcpPermissionAnswer>;
}

/** The option an answer picks, or undefined when the agent offered no option for it. */
export function permissionOptionFor(
  options: readonly AcpPermissionOption[],
  allow: boolean,
): AcpPermissionOption | undefined {
  // A call is never allowed for good: only the once-option lets it through.
  const kinds = allow ? ["allow_once"] : ["reject_once", "reject_always"];
  for (const kind of kinds) {
    const found = options.find((option) => option.kind === kind);
    if (found !== undefined) return found;
  }
  return undefined;
}

function permissionOptions(value: unknown): readonly AcpPermissionOption[] {
  if (!Array.isArray(value)) return [];
  const found: AcpPermissionOption[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const { optionId, name, kind } = item;
    if (
      typeof optionId === "string" &&
      (kind === "allow_once" || kind === "allow_always" || kind === "reject_once" || kind === "reject_always")
    ) {
      found.push({ optionId, name: typeof name === "string" ? name : optionId, kind });
    }
  }
  return found;
}

function sumOptional(first: number | undefined, second: number | undefined): number | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  return first + second;
}

function sumNullable(
  first: number | null | undefined,
  second: number | null | undefined,
): number | null | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  if (first === null || second === null) return null;
  return first + second;
}

function addUsage(first: AcpUsage | null, second: AcpUsage | null): AcpUsage | null {
  if (first === null) return second;
  if (second === null) return first;
  const totalTokens = sumOptional(first.totalTokens, second.totalTokens);
  const inputTokens = sumOptional(first.inputTokens, second.inputTokens);
  const outputTokens = sumOptional(first.outputTokens, second.outputTokens);
  const cachedReadTokens = sumNullable(first.cachedReadTokens, second.cachedReadTokens);
  const cachedWriteTokens = sumNullable(first.cachedWriteTokens, second.cachedWriteTokens);
  const thoughtTokens = sumNullable(first.thoughtTokens, second.thoughtTokens);
  return {
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cachedReadTokens === undefined ? {} : { cachedReadTokens }),
    ...(cachedWriteTokens === undefined ? {} : { cachedWriteTokens }),
    ...(thoughtTokens === undefined ? {} : { thoughtTokens }),
  };
}

function errorOf(value: unknown): AcpError {
  if (!isRecord(value)) return { code: -32603, message: "the agent sent an error without a body" };
  return {
    code: typeof value.code === "number" ? value.code : -32603,
    message: typeof value.message === "string" ? value.message : "the agent sent an error without a message",
    ...(value.data === undefined ? {} : { data: value.data }),
  };
}

type Phase = "initialize" | "session" | "config" | "prompt" | "done";

export class AcpClient {
  /** The first line the caller sends: the `initialize` request. */
  readonly first: string;
  /** Settles once, when the prompt ended or a stage failed. */
  readonly ended: Promise<AcpEnd>;

  private readonly options: AcpClientOptions;
  private reply: ((text: string) => void) | undefined;
  private nextId = 1;
  private phase: Phase = "initialize";
  private session: string | null = null;
  private configAt = 0;
  private settle: (end: AcpEnd) => void = () => undefined;
  /** What each request in flight waits for, by id. */
  private readonly pending = new Map<number, AcpStage>();
  /** The answer each `_radian/steer` request waits for, by id. */
  private readonly steerWaiters = new Map<number, (taken: boolean) => void>();
  private steers = false;
  private cancelling = false;
  private accumulatedUsage: AcpUsage | null = null;
  private promptSent = false;
  /** Whether the agent's first command list named `requireCommand`; undefined until one arrived. */
  private offered: boolean | undefined;
  /** The settings are applied and the prompt waits for the agent's command list. */
  private awaitingCommands = false;

  constructor(options: AcpClientOptions) {
    this.options = options;
    this.ended = new Promise<AcpEnd>((resolve) => {
      this.settle = resolve;
    });
    this.first = this.request("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: {
        name: options.clientName,
        ...(options.clientVersion === undefined ? {} : { version: options.clientVersion }),
      },
    }, "initialize");
  }

  /** The session the run uses; null before the agent opened one. */
  get sessionId(): string | null {
    return this.session;
  }

  /** True while the prompt is in flight, so a cancel reaches the agent. */
  get prompting(): boolean {
    return this.phase === "prompt" && this.promptSent;
  }

  /** Whether the run ended (the prompt answered, or a stage failed). */
  get finished(): boolean {
    return this.phase === "done";
  }

  /** Whether `initialize` advertised `_radian/steer`. */
  get steerSupported(): boolean {
    return this.steers;
  }

  private request(method: string, params: Record<string, unknown>, stage: AcpStage): string {
    const id = this.nextId;
    this.nextId += 1;
    this.pending.set(id, stage);
    return JSON.stringify({ jsonrpc: "2.0", id, method, params });
  }

  private send(line: string): void {
    this.reply?.(line);
  }

  private end(end: AcpEnd): void {
    if (this.phase === "done") return;
    this.phase = "done";
    for (const resolve of this.steerWaiters.values()) resolve(false);
    this.steerWaiters.clear();
    this.settle(end);
  }

  /**
   * Hands one text message to the running turn with `_radian/steer`. The
   * answer is whether radian took it: false when no turn runs, when the run
   * has ended, or when radian refuses the request.
   */
  steer(text: string): Promise<boolean> {
    const session = this.session;
    if (session === null || this.finished) return Promise.resolve(false);
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<boolean>((resolve) => {
      this.steerWaiters.set(id, resolve);
      this.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "_radian/steer",
          params: { sessionId: session, prompt: [{ type: "text", text }] },
        }),
      );
    });
  }

  private fail(stage: AcpStage, error: AcpError): void {
    const configId = stage === "config" ? this.options.config?.[this.configAt - 1]?.configId : undefined;
    this.end({
      kind: "error",
      stage,
      ...(configId === undefined ? {} : { configId }),
      error,
      sessionId: this.session,
    });
  }

  /**
   * Sends `session/cancel` for the running prompt. The agent answers the
   * prompt with the stop reason `cancelled`, which `ended` reports. False when
   * no prompt is in flight, so there is nothing to cancel.
   */
  cancel(): boolean {
    if (!this.prompting || this.session === null || this.cancelling) return false;
    this.cancelling = true;
    this.send(JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.session } }));
    return true;
  }

  /** Takes one line of the agent's stdout. */
  handleLine(line: string, reply: (text: string) => void): void {
    this.reply = reply;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    const { id, method } = message;
    if (typeof method === "string") {
      if (typeof id === "number" || typeof id === "string") this.handleRequest(id, method, message.params);
      else this.handleNotification(method, message.params);
      return;
    }
    if (typeof id === "number") this.handleResponse(id, message);
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== "session/update" || !isRecord(params)) return;
    const required = this.options.requireCommand;
    if (
      required !== undefined &&
      this.offered === undefined &&
      !this.promptSent &&
      isRecord(params.update) &&
      params.update.sessionUpdate === "available_commands_update"
    ) {
      this.offered = commandNames(params.update.availableCommands).includes(required);
      if (this.awaitingCommands) this.sendPrompt();
      return;
    }
    // Until the prompt is sent, an update is what `session/load` replays.
    if (this.phase !== "prompt" || !this.promptSent) return;
    const update = params.update;
    if (isRecord(update)) void this.options.onUpdate(update);
  }

  private handleRequest(id: number | string, method: string, params: unknown): void {
    const answer = (body: Record<string, unknown>): void => {
      this.send(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
    };
    if (method !== "session/request_permission" || !isRecord(params) || !isRecord(params.toolCall)) {
      answer({ error: { code: -32601, message: `method not supported: ${method}` } });
      return;
    }
    const request: AcpPermissionRequest = {
      sessionId: typeof params.sessionId === "string" ? params.sessionId : (this.session ?? ""),
      toolCall: params.toolCall,
      options: permissionOptions(params.options),
    };
    // The reader does not wait: a person may take long to answer, and the
    // agent's other lines (the answer to a cancel) must still be read.
    void (async () => {
      let answerValue: AcpPermissionAnswer = false;
      if (!this.cancelling) {
        try {
          answerValue = await this.options.onPermission(request);
        } catch {
          answerValue = false;
        }
      }
      const chosen =
        typeof answerValue === "string"
          ? request.options.find((option) => option.optionId === answerValue)
          : undefined;
      const option = chosen ?? permissionOptionFor(request.options, answerValue === true);
      answer({
        result: {
          outcome: option === undefined ? { outcome: "cancelled" } : { outcome: "selected", optionId: option.optionId },
        },
      });
    })();
  }

  private handleResponse(id: number, message: Record<string, unknown>): void {
    const steer = this.steerWaiters.get(id);
    if (steer !== undefined) {
      this.steerWaiters.delete(id);
      steer(isRecord(message.result) && message.result["taken"] === true);
      return;
    }
    const stage = this.pending.get(id);
    if (stage === undefined) return;
    this.pending.delete(id);
    if (isRecord(message.error)) {
      this.fail(stage, errorOf(message.error));
      return;
    }
    const result = isRecord(message.result) ? message.result : {};
    switch (stage) {
      case "initialize": {
        const capabilities = isRecord(result.agentCapabilities) ? result.agentCapabilities : {};
        const meta = isRecord(capabilities._meta) ? capabilities._meta : {};
        const radian = isRecord(meta.radian) ? meta.radian : {};
        this.steers = radian["steer"] === true;
        const resume = this.options.resumeSession;
        if (resume !== undefined) {
          if (capabilities.loadSession !== true) {
            this.fail("session", {
              code: -32601,
              message: "the agent cannot resume a session (it does not offer session/load)",
            });
            return;
          }
          this.phase = "session";
          this.send(
            this.request("session/load", { sessionId: resume, cwd: this.options.cwd, mcpServers: this.options.mcpServers ?? [] }, "session"),
          );
          this.session = resume;
        } else {
          this.phase = "session";
          this.send(this.request("session/new", { cwd: this.options.cwd, mcpServers: this.options.mcpServers ?? [] }, "session"));
        }
        return;
      }
      case "session": {
        if (this.options.resumeSession === undefined) {
          const sessionId = result.sessionId;
          if (typeof sessionId !== "string" || sessionId.length === 0) {
            this.fail("session", { code: -32603, message: "the agent opened a session without an id" });
            return;
          }
          this.session = sessionId;
        } else if (
          // The protocol lets a load be answered without an id. A different id
          // means the agent is in another session, where nothing may be sent.
          typeof result.sessionId === "string" &&
          result.sessionId.length > 0 &&
          result.sessionId !== this.options.resumeSession
        ) {
          this.end({
            kind: "error",
            stage: "session",
            error: { code: -32603, message: "the agent answered with another session" },
            sessionId: this.session,
            otherSession: result.sessionId,
          });
          return;
        }
        const ready = this.session;
        if (ready !== null) this.options.onReady?.(ready);
        this.phase = "config";
        this.nextStage();
        return;
      }
      case "config":
        this.nextStage();
        return;
      case "prompt": {
        const stopReason = result.stopReason;
        // The protocol requires it: an answer without one does not say the reply is complete.
        if (typeof stopReason !== "string") {
          this.fail("prompt", { code: -32603, message: "the agent ended the turn without a stop reason" });
          return;
        }
        const usage = addUsage(
          this.accumulatedUsage,
          isRecord(result.usage) ? (result.usage as AcpUsage) : null,
        );
        this.accumulatedUsage = usage;
        const stopped: Extract<AcpEnd, { kind: "stopped" }> = {
          kind: "stopped",
          stopReason,
          usage,
          meta: isRecord(result._meta) ? result._meta : null,
          sessionId: this.session ?? "",
        };
        const next = this.options.nextPrompt?.(stopped);
        if (next !== undefined && this.session !== null) {
          this.send(
            this.request("session/prompt", { sessionId: this.session, prompt: next }, "prompt"),
          );
          return;
        }
        this.end(stopped);
        return;
      }
    }
  }

  /** Sends the next setting, or the prompt when the settings are all applied. */
  private nextStage(): void {
    const session = this.session;
    if (session === null) return;
    const setting = this.options.config?.[this.configAt];
    if (setting !== undefined) {
      this.configAt += 1;
      this.send(
        this.request(
          "session/set_config_option",
          { sessionId: session, configId: setting.configId, value: setting.value },
          "config",
        ),
      );
      return;
    }
    this.sendPrompt();
  }

  /** Sends the prompt, once the agent offered the command the run requires. */
  private sendPrompt(): void {
    const session = this.session;
    if (session === null || this.phase === "done") return;
    const required = this.options.requireCommand;
    if (required !== undefined) {
      if (this.offered === undefined) {
        this.awaitingCommands = true;
        return;
      }
      if (!this.offered) {
        this.fail("session", {
          code: -32603,
          message: `the agent did not offer the command ${required}, so it is not running the agent it was given`,
        });
        return;
      }
    }
    this.phase = "prompt";
    this.promptSent = true;
    this.send(this.request("session/prompt", { sessionId: session, prompt: this.options.prompt }, "prompt"));
  }
}

/** The names in an `available_commands_update` list. */
function commandNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => (isRecord(item) && typeof item.name === "string" ? [item.name] : []));
}
