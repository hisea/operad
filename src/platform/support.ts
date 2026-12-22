/**
 * Small helpers the platform layer shares. They are copied here so the core
 * package depends on nothing outside itself.
 */

import { readFileSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";

/** A line a check prints while it waits for the machine lock; the command's time limit does not count while it waits. */
export const CHECK_MACHINE_WAIT_PREFIX = "check: waiting for the machine lock";

/** The `code` a filesystem error carries, or undefined. */
export function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/** True when the error says the file does not exist. */
export function isMissingFile(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}

/** Whether the value is a plain object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The message of an unknown thrown value. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The error an aborted signal stands for, always an Error. */
export function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error(typeof reason === "string" && reason.length > 0 ? reason : "the operation was aborted");
  error.name = "AbortError";
  return error;
}

/** One spelling of a path for comparing: through its links when it exists. */
export function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A file's text, or undefined when it cannot be read for any reason. */
export function readTextFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** A file's text, empty when there is no file; any other failure to read it is thrown. */
export function readTextIfThere(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return "";
    throw error;
  }
}

/** The variables of an environment that have a value. */
export function definedEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** A string without its outer space, or undefined when it is no string or nothing is left. */
export function trimmedText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Calls back every `ms` until the returned function is called; it never keeps the process alive. */
export function repeatEvery(ms: number, callback: () => void): () => void {
  const timer = setInterval(callback, ms);
  (timer as { unref?: () => void }).unref?.();
  return () => {
    clearInterval(timer);
  };
}

/** Writes text to a file under the store and returns its path. */
export interface StepLogger {
  readonly path: string;
  write(text: string): Promise<string>;
}
