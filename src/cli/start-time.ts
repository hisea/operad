/**
 * How long each start step took, on the clock the server was given.
 * A step slower than 100 ms is named; the whole start always has one total line.
 */

/** A step slower than this is named in the start lines. */
export const SLOW_START_MS = 100;

/** `41.2 s` for 41200 ms, the same form for every start line. */
export function formatStartDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** One slow step: `start: restoring tasks 41.2 s`. */
export function startStepLine(name: string, ms: number): string {
  return `start: ${name} ${formatStartDuration(ms)}`;
}

/** The whole start, written once whether or not any step was slow. */
export function startTotalLine(ms: number): string {
  return `start: total ${formatStartDuration(ms)}`;
}

/** Writes the step line when `ms` is more than 100. */
export function noteStartStep(log: (message: string) => void, name: string, ms: number): void {
  if (ms > SLOW_START_MS) log(startStepLine(name, ms));
}

function isPromise(value: unknown): value is Promise<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * Runs one start step and names it when the clock moved more than 100 ms.
 * A returned promise is timed until it settles; the caller awaits that promise.
 */
export function timeStartStep<T>(
  now: () => number,
  log: (message: string) => void,
  name: string,
  run: () => T,
): T {
  const started = now();
  const finish = (): void => {
    noteStartStep(log, name, now() - started);
  };
  try {
    const result = run();
    if (isPromise(result)) {
      return result.then(
        (value) => {
          finish();
          return value;
        },
        (error: unknown) => {
          finish();
          throw error;
        },
      ) as T;
    }
    finish();
    return result;
  } catch (error) {
    finish();
    throw error;
  }
}
