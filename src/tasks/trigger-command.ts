/**
 * One run of a trigger's command: a process group in the project's main
 * checkout, with a time limit and a most output. Its standard output is what it
 * says; standard error is kept apart, in a file, and only says why it failed.
 */

import { closeSync, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { dirname } from "node:path";
import { runLine, type Clock } from "../platform/process-group.ts";
import { definedEnv, messageOf } from "../platform/support.ts";
import { shellQuote } from "../projects/commands.ts";

export const TRIGGER_TIMEOUT_MS = 60_000;
export const TRIGGER_OUTPUT_MAX_BYTES = 1024 * 1024;

export interface TriggerCommand {
  readonly run: string;
  readonly cwd: string;
  readonly errorFile: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly clock?: Clock | undefined;
  readonly signal: AbortSignal;
}

export type TriggerOutcome =
  | { readonly ok: true; readonly output: string }
  | { readonly ok: false; readonly why: string };

/** The last line that says something, of the end of the file, cut short. */
function lastErrorLine(file: string): string {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, "r");
    const size = fstatSync(descriptor).size;
    const end = Buffer.alloc(Math.min(size, 4096));
    readSync(descriptor, end, 0, end.length, size - end.length);
    const line = end
      .toString("utf8")
      .split("\n")
      .map((item) => item.replace(/\p{Cc}+/gu, " ").trim())
      .filter((item) => item.length > 0)
      .at(-1);
    return line === undefined ? "" : `: ${[...line].slice(0, 200).join("")}`;
  } catch {
    return "";
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export async function runTriggerCommand(command: TriggerCommand): Promise<TriggerOutcome> {
  const tooMuch = new AbortController();
  let output = "";
  let bytes = 0;
  try {
    mkdirSync(dirname(command.errorFile), { recursive: true });
    const outcome = await runLine({
      line: `exec 2>${shellQuote(command.errorFile.replaceAll("\\", "/"))}\n${command.run}`,
      cwd: command.cwd,
      ...(command.env === undefined ? {} : { env: definedEnv(command.env) }),
      timeoutMs: TRIGGER_TIMEOUT_MS,
      signal: AbortSignal.any([command.signal, tooMuch.signal]),
      killOnAbort: true,
      logger: {
        path: command.errorFile,
        write: (text) => {
          bytes += Buffer.byteLength(text);
          if (bytes <= TRIGGER_OUTPUT_MAX_BYTES) output += text;
          else tooMuch.abort();
          return Promise.resolve("");
        },
      },
      ...(command.clock === undefined ? {} : { clock: command.clock }),
    });
    if (bytes > TRIGGER_OUTPUT_MAX_BYTES) return { ok: false, why: "it wrote more than 1 MB" };
    if (outcome.spawnError !== undefined) return { ok: false, why: `it could not start: ${outcome.spawnError}` };
    const why = lastErrorLine(command.errorFile);
    if (outcome.timedOut) return { ok: false, why: `it ran longer than ${TRIGGER_TIMEOUT_MS / 1000} seconds${why}` };
    if (outcome.cancelled) return { ok: false, why: "it was stopped" };
    if (outcome.exitCode !== 0) {
      const how = outcome.exitCode === null ? `signal ${outcome.signal ?? "unknown"}` : `exit code ${outcome.exitCode}`;
      return { ok: false, why: `${how}${why}` };
    }
    return { ok: true, output };
  } catch (error) {
    return { ok: false, why: `it could not run: ${messageOf(error)}` };
  }
}
