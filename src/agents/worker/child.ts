/**
 * The child worker entry shared by the claude and pi adapters. It reads one
 * JSON input line from stdin, writes one JSON line per WorkerLine to stdout,
 * and takes the host's answers, mid-run messages and stop line on stdin.
 */

import { isRecord, messageOf } from "../../platform/support.ts";
import { isPassingFailureMessage } from "../failures.ts";
import { EXIT_FAILED, EXIT_INVALID_INPUT, readMessageLine, type CallAnswer, type FormAnswer, type WorkerIo } from "./io.ts";
import type { AskQuestionAnswer } from "../access/index.ts";

/** The input object a child program starts from; both read these two fields alike. */
export function readChildInput<T>(value: unknown): { ok: true; input: T } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: "the input must be a JSON object" };
  const prompt = value["prompt"];
  const cwd = value["cwd"];
  if (typeof prompt !== "string" || prompt.length === 0) {
    return { ok: false, message: "prompt must be a non-empty string" };
  }
  if (typeof cwd !== "string" || cwd.length === 0) {
    return { ok: false, message: "cwd must be a non-empty string" };
  }
  return { ok: true, input: value as unknown as T };
}

/** The result line of a child that could not run; `extra` holds the fields only one program writes. */
export function failedChildResult(reason: string, message: string, extra: Readonly<Record<string, null>> = {}): unknown {
  return {
    type: "result",
    result: "failed",
    sessionId: null,
    usage: {},
    cost: null,
    finalMessage: null,
    ...extra,
    reason,
    message,
    ...(reason === "model_error" && isPassingFailureMessage(message) ? { retryable: true } : {}),
  };
}

function isEmpty(value: unknown): boolean {
  return typeof value !== "object" || value === null;
}

class StdinLines {
  private readonly reader: AsyncIterator<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = "";
  private done = false;

  constructor(stream: AsyncIterable<Uint8Array>) {
    this.reader = stream[Symbol.asyncIterator]();
  }

  close(): void {
    void this.reader.return?.()?.catch(() => undefined);
  }

  private async more(): Promise<boolean> {
    if (this.done) return false;
    const chunk = await this.reader.next();
    if (chunk.done === true) {
      this.done = true;
      this.buffer += this.decoder.decode();
      return false;
    }
    this.buffer += this.decoder.decode(chunk.value, { stream: true });
    return true;
  }

  async next(): Promise<string | undefined> {
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline !== -1) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        if (line.trim().length === 0) continue;
        return line;
      }
      if (!(await this.more())) {
        const rest = this.buffer;
        this.buffer = "";
        return rest.trim().length === 0 ? undefined : rest;
      }
    }
  }
}

export class ChildChannel {
  readonly io: WorkerIo<unknown>;
  private readonly lines: StdinLines;
  private readonly waiting = new Map<number, (used: boolean) => void>();
  private readonly questions = new Map<number, (answer: CallAnswer) => void>();
  private readonly forms = new Map<number, (answer: FormAnswer) => void>();
  private readonly early: { readonly id: number; readonly text: string }[] = [];
  private readonly onGone: (() => void) | undefined;
  private readonly onStop: (() => void) | undefined;
  private readonly write: (text: string) => void;
  private onMessage: ((text: string) => Promise<boolean>) | undefined;
  private nextAsk = 1;
  private nextGrant = 1;
  private hostGone = false;
  private started = false;

  constructor(
    stream: AsyncIterable<Uint8Array>,
    write: (text: string) => void,
    log: (text: string) => void,
    onGone?: (() => void) | undefined,
    onStop?: (() => void) | undefined,
  ) {
    this.write = write;
    this.lines = new StdinLines(stream);
    this.onGone = onGone;
    this.onStop = onStop;
    this.io = {
      line: (line) => write(`${JSON.stringify(line)}\n`),
      onMessage: (handler) => {
        this.onMessage = handler;
        for (const said of this.early.splice(0)) this.give(handler, said);
      },
      log,
      useGrant: (waitId) =>
        new Promise<boolean>((resolve) => {
          if (this.hostGone) {
            resolve(false);
            return;
          }
          const id = this.nextGrant;
          this.nextGrant += 1;
          this.waiting.set(id, resolve);
          write(`${JSON.stringify({ type: "grant_use", id, waitId })}\n`);
        }),
      ask: (call) =>
        new Promise<CallAnswer>((resolve) => {
          if (this.hostGone) {
            resolve({ decision: "deny", reason: "the host is gone" });
            return;
          }
          const id = this.nextAsk;
          this.nextAsk += 1;
          this.questions.set(id, (answer) => {
            write(`${JSON.stringify({ type: "ask_resolved", id })}\n`);
            resolve(answer);
          });
          write(`${JSON.stringify({ type: "ask_call", id, ...call })}\n`);
        }),
      askForm: (form) =>
        new Promise<FormAnswer>((resolve) => {
          if (this.hostGone) {
            resolve({ decision: "rejected" });
            return;
          }
          const id = this.nextAsk;
          this.nextAsk += 1;
          this.forms.set(id, (answer) => {
            write(`${JSON.stringify({ type: "ask_resolved", id })}\n`);
            resolve(answer);
          });
          write(
            `${JSON.stringify({ type: "ask_form", id, questions: form.questions, session: form.session })}\n`,
          );
        }),
    };
  }

  private give(handler: (text: string) => Promise<boolean>, said: { readonly id: number; readonly text: string }): void {
    const answer = (taken: boolean): void => {
      this.write(`${JSON.stringify({ type: "message_ack", id: said.id, taken })}\n`);
    };
    void handler(said.text).then(answer, () => answer(false));
  }

  next(): Promise<string | undefined> {
    return this.lines.next();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.readLoop();
  }

  close(): void {
    this.lines.close();
    this.gone();
  }

  private async readLoop(): Promise<void> {
    for (;;) {
      const line = await this.lines.next();
      if (line === undefined) break;
      if (line.trim() === "stop") {
        this.onStop?.();
        continue;
      }
      const said = readMessageLine(line);
      if (said !== undefined) {
        if (this.onMessage === undefined) this.early.push(said);
        else this.give(this.onMessage, said);
        continue;
      }
      try {
        const ack: unknown = JSON.parse(line);
        if (isEmpty(ack)) continue;
        const record = ack as Record<string, unknown>;
        if (record["type"] === "stop") {
          this.onStop?.();
          continue;
        }
        if (record["type"] === "ask_ack") {
          const id = record["id"];
          const decision = record["decision"];
          const reason = record["reason"];
          if (typeof id === "number") {
            this.questions.get(id)?.({
              decision: decision === "allow" || decision === "stop" ? decision : "deny",
              ...(typeof reason === "string" ? { reason } : {}),
            });
            this.questions.delete(id);
          }
        }
        if (record["type"] === "ask_form_ack") {
          const id = record["id"];
          const decision = record["decision"];
          const answers = record["answers"];
          const note = record["note"];
          if (typeof id === "number") {
            this.forms.get(id)?.({
              decision: decision === "answered" || decision === "stop" ? decision : "rejected",
              ...(Array.isArray(answers) ? { answers: answers as readonly AskQuestionAnswer[] } : {}),
              ...(typeof note === "string" ? { note } : {}),
            });
            this.forms.delete(id);
          }
        }
        if (record["type"] === "grant_ack") {
          const id = record["id"];
          const used = record["used"];
          if (typeof id === "number") {
            this.waiting.get(id)?.(used === true);
            this.waiting.delete(id);
          }
        }
      } catch {
        // Not a line this program understands; ignore it.
      }
    }
    this.gone();
  }

  private gone(): void {
    if (this.hostGone) return;
    this.hostGone = true;
    for (const resolve of this.waiting.values()) resolve(false);
    this.waiting.clear();
    for (const resolve of this.questions.values()) {
      resolve({ decision: "deny", reason: "the host is gone" });
    }
    this.questions.clear();
    for (const resolve of this.forms.values()) resolve({ decision: "rejected" });
    this.forms.clear();
    this.onGone?.();
  }
}

export interface ChildMainOptions<TInput> {
  readonly parse: (value: unknown) => { readonly ok: true; readonly input: TInput } | { readonly ok: false; readonly message: string };
  readonly failure: (reason: string, message: string) => unknown;
  readonly error: (message: string) => unknown;
  readonly run: (
    input: TInput,
    io: WorkerIo<unknown>,
    cancel: AbortSignal,
  ) => Promise<number>;
  /** The session folder to change to before the agent starts. */
  readonly cwd?: string | undefined;
  readonly envToDelete?: readonly string[] | undefined;
}

/** The process entry of one adapter worker child. */
export async function runChildMain<TInput>(options: ChildMainOptions<TInput>): Promise<never> {
  const flush = (): Promise<void> =>
    new Promise((resolve) => {
      process.stdout.write("", () => resolve());
    });
  console.log = (...args: unknown[]): void => {
    process.stderr.write(`${args.map(String).join(" ")}\n`);
  };
  for (const name of options.envToDelete ?? []) delete process.env[name];
  const controller = new AbortController();
  process.on("SIGTERM", () => controller.abort());
  process.on("SIGINT", () => controller.abort());
  process.stdout.on("error", () => undefined);
  process.stderr.on("error", () => undefined);
  const stopped = new AbortController();
  const write = (text: string): void => {
    process.stdout.write(text);
  };
  const log = (text: string): void => {
    process.stderr.write(`${text}\n`);
  };
  const channel = new ChildChannel(
    Bun.stdin.stream(),
    write,
    log,
    undefined,
    () => stopped.abort(),
  );
  let code: number;
  try {
    const first = await channel.next();
    let value: unknown;
    try {
      value = JSON.parse(first ?? "");
    } catch {
      channel.io.line(options.failure("invalid_input", "the input is not valid JSON"));
      code = EXIT_INVALID_INPUT;
      await flush();
      process.exit(code);
    }
    const parsed = options.parse(value);
    if (!parsed.ok) {
      channel.io.line(options.failure("invalid_input", parsed.message));
      code = EXIT_INVALID_INPUT;
    } else {
      if (options.cwd !== undefined) {
        process.chdir(options.cwd);
        process.env["PWD"] = process.cwd();
      }
      channel.start();
      code = await options.run(
        parsed.input,
        channel.io,
        AbortSignal.any([controller.signal, stopped.signal]),
      );
    }
  } catch (error) {
    log(error instanceof Error ? (error.stack ?? error.message) : String(error));
    channel.io.line(options.error(messageOf(error)));
    code = EXIT_FAILED;
  }
  channel.close();
  await flush();
  process.exit(code);
  return new Promise<never>(() => undefined);
}
