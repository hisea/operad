import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import {
  systemClock,
  waitForChange,
  watchDirectory,
  type Clock,
} from "../../src/platform/index.ts";

// The time a test case may wait, in two parts that together stay below the
// test's own limit: one deadline for every wait of the body, and a window of
// its own for the cleanup, so a body that hit its deadline still awaits the
// runs it stopped before the store closes. When the body's deadline passes,
// the error names the wait in progress, every wait that took the signal lets
// go of its watcher and timer at once, and later body steps give up with that
// first error. A cleanup that hangs is reported on its own.
export interface CaseBudget {
  readonly signal: AbortSignal;
  /** Runs one named wait of the body; it fails with the deadline's error once that passes. */
  step<T>(name: string, run: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** Runs one named wait of the cleanup, inside the cleanup window. */
  cleanup<T>(name: string, run: () => Promise<T>): Promise<T>;
  /** Ends the body's timer. Call it once the case is over. */
  end(): void;
}

export interface CaseBudgetOptions {
  readonly bodyMs: number;
  readonly cleanupMs: number;
  /** The clock the deadlines use; tests inject one. */
  readonly clock?: Clock | undefined;
}

export function caseBudget(label: string, options: CaseBudgetOptions): CaseBudget {
  const clock = options.clock ?? systemClock;
  const controller = new AbortController();
  let current = "before its first wait";
  let failure: Error | undefined;
  let timer: unknown;
  const expired = new Promise<never>((_, reject) => {
    timer = clock.setTimeout(() => {
      failure = new Error(`case "${label}" is stuck: ${current}`);
      controller.abort();
      reject(failure);
    }, options.bodyMs);
  });
  expired.catch(() => undefined);
  return {
    signal: controller.signal,
    async step<T>(name: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
      if (failure !== undefined) throw failure;
      current = name;
      return await Promise.race([run(controller.signal), expired]);
    },
    async cleanup<T>(name: string, run: () => Promise<T>): Promise<T> {
      let cleanupTimer: unknown;
      const late = new Promise<never>((_, reject) => {
        cleanupTimer = clock.setTimeout(
          () => reject(new Error(`case "${label}" cleanup is stuck: ${name}`)),
          options.cleanupMs,
        );
      });
      late.catch(() => undefined);
      try {
        return await Promise.race([run(), late]);
      } finally {
        clock.clearTimeout(cleanupTimer);
      }
    },
    end(): void {
      clock.clearTimeout(timer);
    },
  };
}

// Resolves when the file exists, or without it once the signal aborts. At the
// abort the wait in progress lets go of its watcher and timer at once: the
// change callback it gave the watch is called, which ends that wait.
export async function fileExists(path: string, signal: AbortSignal): Promise<void> {
  while (!existsSync(path) && !signal.aborted) {
    let wake: (() => void) | undefined;
    const onAbort = (): void => wake?.();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await waitForChange(dirname(path), basename(path), 100, {
        watch: (directory, onChange) => {
          wake = () => onChange(null);
          return watchDirectory(directory, onChange);
        },
      });
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

// The error a case ends with: the body's first error, then the cleanup's, in
// one message with the first as its cause; whichever exists alone; or nothing.
export function joinFailures(first: unknown, cleanup: unknown): unknown {
  if (first === undefined) return cleanup;
  if (cleanup === undefined) return first;
  const text = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);
  return new Error(`${text(first)}; ${text(cleanup)}`, { cause: first });
}
