import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { waitForChange, watchDirectory } from "../../src/platform/index.ts";

// One deadline for everything a test case waits for, cleanup included. When it
// passes, the error names the wait in progress, every wait that took the
// budget's signal lets go of its watcher and timer, and later steps give up at
// once with that first error. A hung case then reads as a case and a step,
// before the test's own limit.
export interface CaseBudget {
  readonly signal: AbortSignal;
  /** Runs one named wait; it fails with the budget's error once the deadline passes. */
  step<T>(name: string, run: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** Ends the deadline's timer. Call it once the case is over. */
  end(): void;
}

export function caseBudget(label: string, ms: number): CaseBudget {
  const controller = new AbortController();
  let current = "before its first wait";
  let failure: Error | undefined;
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = globalThis.setTimeout(() => {
      failure = new Error(`case "${label}" is stuck: ${current}`);
      controller.abort();
      reject(failure);
    }, ms);
  });
  expired.catch(() => undefined);
  return {
    signal: controller.signal,
    async step<T>(name: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
      if (failure !== undefined) throw failure;
      current = name;
      return await Promise.race([run(controller.signal), expired]);
    },
    end(): void {
      globalThis.clearTimeout(timer);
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
