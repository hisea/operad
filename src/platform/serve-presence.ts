/**
 * Asking a `serve` to stop on Windows, which has no signal to send (ADR 0041
 * D11): a request file in the home, `serve-stop.json`, names the target pids.
 * The serve watches for it, also looking once when it starts, so a request
 * written before the watch is seen.
 */

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomicSync } from "./atomic-write.ts";
import { watchDirectory } from "./watch.ts";
import { repeatEvery } from "./support.ts";

/** The request file's name in a home. */
export const SERVE_STOP_FILE = "serve-stop.json";

/** The request file a stop writes in this home. */
export function serveStopRequestPath(home: string): string {
  return join(home, SERVE_STOP_FILE);
}

function requestedPids(value: unknown): readonly number[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const pids = (value as { readonly pids?: unknown }).pids;
  if (!Array.isArray(pids)) return undefined;
  if (!pids.every((pid) => typeof pid === "number" && Number.isInteger(pid) && pid > 0)) {
    return undefined;
  }
  return pids;
}

/** The pids a request names, or undefined when there is no readable request. */
export function readServeStopRequest(home: string): readonly number[] | undefined {
  try {
    return requestedPids(JSON.parse(readFileSync(serveStopRequestPath(home), "utf8")));
  } catch {
    return undefined;
  }
}

/** Writes a request whole, so a watcher sees the old file or the new one. */
export function writeServeStopRequest(home: string, pids: readonly number[]): void {
  const named = [...new Set(pids)].sort((a, b) => a - b);
  if (named.length === 0) return;
  writeJsonAtomicSync(serveStopRequestPath(home), { pids: named });
}

/** Removes the request; safe when it is already gone. */
export function clearServeStopRequest(home: string): void {
  rmSync(serveStopRequestPath(home), { force: true });
}

export interface RequestWatchOptions {
  /** Replaces the directory watch in a test. */
  readonly watch?:
    | ((directory: string, onChange: (name: string | null) => void) => () => void)
    | undefined;
  /** Replaces the fallback timer in a test. */
  readonly repeat?: ((ms: number, callback: () => void) => () => void) | undefined;
  /** How often the request is read without a directory event. */
  readonly pollMs?: number | undefined;
}

/** How often a watch that lost its event still re-reads the request. */
const REQUEST_POLL_MS = 500;

/**
 * Calls `onRequest` for the request present now and for each later one.
 * Returns what stops the watch. A request is read whole, so a half-written
 * file is not one.
 */
export function watchServeStopRequest(
  home: string,
  onRequest: (pids: readonly number[]) => void,
  options: RequestWatchOptions = {},
): () => void {
  let stopped = false;
  let last = "";
  const look = (): void => {
    if (stopped) return;
    const pids = readServeStopRequest(home);
    if (pids === undefined) {
      // A request that was removed and written again with the same pids is a
      // new stop, not the one already seen.
      last = "";
      return;
    }
    const signature = pids.join(",");
    if (signature === last) return;
    last = signature;
    onRequest(pids);
  };
  const watch = options.watch ?? watchDirectory;
  const unwatch = watch(home, (name) => {
    if (name === null || name === SERVE_STOP_FILE) look();
  });
  // The watch is the fast path: an event it misses must not leave a stop
  // unseen, so the file is read once a period too.
  const stopTimer = (options.repeat ?? repeatEvery)(
    options.pollMs ?? REQUEST_POLL_MS,
    look,
  );
  look();
  return () => {
    stopped = true;
    unwatch();
    stopTimer();
  };
}
