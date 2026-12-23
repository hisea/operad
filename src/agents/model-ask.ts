/**
 * How an agent's own program is asked which models it has, without a turn and
 * without a token spent: a command that prints the list, or a short talk with a
 * program that speaks lines. Each agent's folder says what to ask and how to read
 * the answer; this file holds what they share. The programs start through the
 * usage runner, which starts them through the platform.
 */

import { isRecord } from "../platform/support.ts";
import type { Clock } from "../platform/index.ts";
import type { CommandRunner, StartedCommand } from "./usage/model.ts";

/** What asking needs from the machine; a test injects a runner that starts no real program. */
export interface AskEnv {
  readonly runner: CommandRunner;
  readonly clock: Clock;
  /** How long one question may take, in milliseconds. */
  readonly timeoutMs: number;
  /** A folder that holds nothing of a person's: the program is started in it. */
  readonly cwd: string;
  /** Ends a question that is running, and stops its program. */
  readonly signal?: AbortSignal | undefined;
}

/** One model an agent lists: the value operad stores and passes to the agent, and the name it gives to show instead. */
export interface ModelOption {
  readonly value: string;
  readonly displayName?: string;
}

/** Asks the agent's program for its models; the answer lists them in the agent's order, or the question throws. */
export type AskModels = (env: AskEnv) => Promise<readonly ModelOption[]>;

/** The longest name to show of a model, in characters. */
export const MODEL_DISPLAY_NAME_MAX = 80;

/**
 * A model's name to show, as one line of at most MODEL_DISPLAY_NAME_MAX characters, or undefined when empty. Control
 * characters and line breaks become spaces; runs of spaces become one; the ends are trimmed.
 */
export function modelDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (line === "") return undefined;
  const cut = [...line].slice(0, MODEL_DISPLAY_NAME_MAX).join("").trim();
  return cut === "" ? undefined : cut;
}

/** One model of an answer, or undefined when its value is empty; its display name is cleaned and left out when none. */
export function modelOption(value: unknown, displayName?: unknown): ModelOption | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  const name = modelDisplayName(displayName);
  return { value: trimmed, ...(name === undefined ? {} : { displayName: name }) };
}

/** The models of a list with no repeated value and none empty, in their order; the first occurrence of a value keeps its name. */
export function uniqueModels(models: readonly ModelOption[]): readonly ModelOption[] {
  const seen = new Set<string>();
  return models.filter((model) => model.value.length > 0 && !seen.has(model.value) && seen.add(model.value));
}

/** The values of models in their order. */
export function modelValues(models: readonly ModelOption[]): readonly string[] {
  return models.map((model) => model.value);
}

/** Why a question got no list, in one short line for the log. It never holds what the program printed. */
export class AskFailed extends Error {
  constructor(
    message: string,
    /** The program itself did not run: it could not be started, or ended with 126 or 127 (its interpreter is not there). */
    readonly didNotRun: boolean = false,
  ) {
    super(message);
    this.name = "AskFailed";
  }
}

/**
 * The reason a command gave none, as a fixed line. What the program printed (its first error line may hold the
 * account) is never kept: only the runner's own fixed reasons pass, the rest is one line that says nothing of it.
 */
export function fixedReason(reason: string): string {
  if (reason === "the command took too long") return "it took too long";
  if (reason === "the command could not be started") return "it could not be started";
  if (reason === "the command was stopped") return "it was stopped";
  const code = /^the command ended with code (\d+|null)$/.exec(reason);
  if (code?.[1] !== undefined) return `it ended with status ${code[1]}`;
  return "its list could not be read";
}

/** Runs a command that prints its list and ends; a failure or a slow command throws. */
export async function printedList(env: AskEnv, argv: readonly string[]): Promise<string> {
  if (env.signal?.aborted === true) throw new AskFailed("it was stopped");
  const run = await env.runner.run(argv, env.timeoutMs, env.clock, env.cwd, env.signal);
  if (!run.ok) throw new AskFailed(fixedReason(run.reason));
  return run.stdout;
}

/** What one message of a talk makes the asker do next. */
export type Step<T> =
  | { readonly send: readonly unknown[] }
  | { readonly done: T }
  | { readonly fail: string }
  | undefined;

/** A talk with a program that speaks one JSON message per line. */
export interface Talk<T> {
  /** The messages sent at the start. */
  readonly opening: readonly unknown[];
  /** Reads each JSON object the program prints. */
  readonly on: (message: Record<string, unknown>) => Step<T>;
}

/** Starts the program, runs the talk, and stops the program whatever the end; a silent or slow program throws. */
export async function talk<T>(env: AskEnv, argv: readonly string[], dialogue: Talk<T>): Promise<T> {
  return await new Promise<T>((resolve, reject) => {
    let finished = false;
    let timer: unknown;
    let started: StartedCommand | undefined;
    if (env.signal?.aborted === true) {
      reject(new AskFailed("it was stopped"));
      return;
    }
    const stop = (): void => finish(() => reject(new AskFailed("it was stopped")));
    const finish = (settle: () => void): void => {
      if (finished) return;
      finished = true;
      env.signal?.removeEventListener("abort", stop);
      if (timer !== undefined) env.clock.clearTimeout(timer);
      const stopped = started === undefined ? Promise.resolve() : started.stop();
      void stopped.then(settle, settle);
    };
    const send = (messages: readonly unknown[]): void => {
      for (const message of messages) {
        if (!finished) started?.writeLine(JSON.stringify(message));
      }
    };
    const consume = (line: string): void => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        // A program may print a warning; only JSON objects matter.
        return;
      }
      if (!isRecord(message) || finished) return;
      const step = dialogue.on(message);
      if (step === undefined) return;
      if ("send" in step) send(step.send);
      else if ("done" in step) finish(() => resolve(step.done));
      else finish(() => reject(new AskFailed(step.fail)));
    };
    started = env.runner.start({
      argv,
      cwd: env.cwd,
      clock: env.clock,
      signal: env.signal,
      onLine: consume,
      onClose: (close) => {
        const ended =
          close.error !== undefined ? "it could not be started" : close.code === null ? "it ended without an answer" : `it ended with status ${close.code}`;
        finish(() => reject(new AskFailed(ended, close.error !== undefined || close.code === 126 || close.code === 127)));
      },
    });
    timer = env.clock.setTimeout(() => finish(() => reject(new AskFailed("it took too long"))), env.timeoutMs);
    env.signal?.addEventListener("abort", stop, { once: true });
    send(dialogue.opening);
  });
}

/** The names of a list with no double and none empty, in their order. */
export function unique(names: readonly string[]): readonly string[] {
  return names.filter((name, at) => name.length > 0 && names.indexOf(name) === at);
}
