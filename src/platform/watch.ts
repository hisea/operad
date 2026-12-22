/**
 * Watching a directory for changes another process makes, with a fallback.
 *
 * A store or log writes its files in one directory; watching that directory
 * reports changes another process makes, which a process-local listener set
 * cannot see. A watch is the fast path, not a promise: on macOS a write that
 * lands in a sqlite `-wal` file may produce no directory event at all. Every
 * owner therefore pairs the watch with a check on a timer. The timer comes from
 * an injected clock so a test never waits for real time.
 */

import { existsSync, statSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Clock } from "./process-group.ts";
import { abortError, repeatEvery } from "./support.ts";

interface RawWatch {
  close(): void;
}

function rawWatch(
  directory: string,
  onEvent: (eventType: string, filename: string | null) => void,
  onError: () => void,
): RawWatch | undefined {
  let watcher: FSWatcher;
  try {
    watcher = watch(directory, { persistent: true }, (eventType, filename) => {
      onEvent(eventType, filename === undefined ? null : String(filename));
    });
  } catch {
    return undefined;
  }
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    try {
      watcher.close();
    } catch {
      // The watcher is already closed.
    }
  };
  watcher.on("error", () => {
    if (closed) return;
    close();
    onError();
  });
  return { close };
}

/**
 * Options for watching a directory. Only parent mode has a fallback check for
 * an existing directory, used by test file waits; plain mode reports directory
 * events only, as its owners pair it with their own timer.
 */
export interface DirectoryWatchOptions {
  /**
   * When `directory` is missing, watch its nearest existing ancestor until it
   * appears, and re-arm when it is created, removed or replaced. In parent
   * mode the fallback reports the directory's own metadata changes (entries
   * appearing or disappearing, or the directory being replaced), not a write
   * into an existing entry. Defaults to false: watching a missing directory
   * then does nothing.
   */
  readonly parent?: boolean | undefined;
  /** Parent mode only: schedules the fallback check; its timers use this clock when given. */
  readonly clock?: Clock | undefined;
  /** Parent mode only: the fallback period; defaults to DEFAULT_POLL_MS. */
  readonly pollMs?: number | undefined;
  /** Replaces the platform watch in a test, in either mode. */
  readonly watch?:
    | ((
        directory: string,
        onChange: (filename: string | null) => void,
      ) => () => void)
    | undefined;
}

/**
 * Calls `onChange` when anything in `directory` changes, with the entry name
 * when the platform reports one. Returns a stop function; watching a missing
 * directory does nothing and still returns a stop function unless `parent` is
 * set. A watcher that loses its directory is set up again and reports one
 * change. Plain mode has no fallback timer; parent mode has one whether the
 * directory exists or is missing, watches its nearest existing parent while it
 * is missing, and its fallback reports entries appearing or disappearing only,
 * not content written into an existing entry.
 */
export function watchDirectory(
  directory: string,
  onChange: (filename: string | null) => void,
  options: DirectoryWatchOptions = {},
): () => void {
  if (options.parent === true) return watchDirectoryWithParent(directory, onChange, options);
  const customWatch = options.watch;
  let stopped = false;
  let generation = 0;
  let closeCurrent: (() => void) | undefined;
  const start = (): void => {
    if (stopped || !existsSync(directory)) return;
    generation += 1;
    const mine = generation;
    closeCurrent?.();
    closeCurrent = undefined;
    if (customWatch !== undefined) {
      closeCurrent = customWatch(directory, (filename) => {
        if (stopped || mine !== generation) return;
        onChange(filename);
      });
      return;
    }
    const handle = rawWatch(
      directory,
      (_eventType, filename) => {
        if (stopped || mine !== generation) return;
        onChange(filename);
      },
      () => {
        if (stopped || mine !== generation) return;
        closeCurrent = undefined;
        onChange(null);
        start();
      },
    );
    if (handle !== undefined) closeCurrent = handle.close;
  };
  start();
  return () => {
    if (stopped) return;
    stopped = true;
    generation += 1;
    closeCurrent?.();
    closeCurrent = undefined;
  };
}

/** One directory's identity and last change, for the parent-mode fallback. */
function directorySignature(directory: string): string {
  try {
    const found = statSync(directory, { bigint: true });
    if (!found.isDirectory()) return "not-a-directory";
    return `${found.dev}:${found.ino}:${found.mtimeNs}:${found.ctimeNs}`;
  } catch {
    return "missing";
  }
}

/**
 * The parent mode of `watchDirectory`: while the directory is missing, watch
 * the nearest existing ancestor, and re-arm after it is created, removed or
 * renamed. Every re-arm finishes before the change is reported, so a caller
 * that checks its condition on each report sees the newly armed watch. A
 * fallback check scheduled through the injected clock (or a real timer when
 * none is given) covers an entry appearing or disappearing and the directory
 * appearing or replaced when the platform watch misses it; it does not report
 * content written into an existing entry.
 */
function watchDirectoryWithParent(
  directory: string,
  onChange: (filename: string | null) => void,
  options: DirectoryWatchOptions,
): () => void {
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const clock = options.clock;
  const customWatch = options.watch;
  const repeat =
    clock === undefined
      ? repeatEvery
      : (ms: number, callback: () => void): (() => void) =>
          repeatWithClock(clock, ms, callback);
  let stopped = false;
  let generation = 0;
  const closes: (() => void)[] = [];
  let stopFallback: (() => void) | undefined;
  let signature = "";
  const closeAll = (): void => {
    for (const close of closes.splice(0)) close();
  };
  const arm = (): void => {
    if (stopped) return;
    generation += 1;
    const mine = generation;
    closeAll();
    stopFallback?.();
    stopFallback = undefined;
    const watchOne = (path: string, onEvent: (filename: string | null) => void): void => {
      if (customWatch !== undefined) {
        const close = customWatch(path, (filename) => {
          if (stopped || mine !== generation) return;
          onEvent(filename);
        });
        closes.push(close);
        return;
      }
      const handle = rawWatch(
        path,
        (_eventType, filename) => {
          if (stopped || mine !== generation) return;
          onEvent(filename);
        },
        () => {
          if (stopped || mine !== generation) return;
          arm();
          onChange(null);
        },
      );
      if (handle !== undefined) closes.push(handle.close);
    };
    let existing = directory;
    const missing: string[] = [];
    while (!existsSync(existing)) {
      const parent = dirname(existing);
      if (parent === existing) break;
      missing.unshift(basename(existing));
      existing = parent;
    }
    const startFallback = (): void => {
      signature = directorySignature(directory);
      stopFallback = repeat(pollMs, () => {
        if (stopped || mine !== generation) return;
        const now = directorySignature(directory);
        if (now === signature) return;
        arm();
        onChange(null);
      });
    };
    const first = missing[0];
    if (first !== undefined) {
      watchOne(existing, (filename) => {
        if (
          filename !== null &&
          filename !== first &&
          !existsSync(join(existing, first))
        ) {
          return;
        }
        arm();
        onChange(null);
      });
      const parent = dirname(existing);
      if (parent !== existing && existsSync(parent)) {
        watchOne(parent, (filename) => {
          if (filename !== null && filename !== basename(existing)) return;
          arm();
          onChange(null);
        });
      }
      startFallback();
      return;
    }
    watchOne(directory, (filename) => {
      if (!existsSync(directory)) {
        arm();
        onChange(null);
        return;
      }
      signature = directorySignature(directory);
      onChange(filename);
    });
    const parent = dirname(directory);
    if (parent !== directory && existsSync(parent)) {
      watchOne(parent, (filename) => {
        if (filename !== null && filename !== basename(directory)) return;
        arm();
        onChange(null);
      });
    }
    startFallback();
  };
  arm();
  return () => {
    if (stopped) return;
    stopped = true;
    generation += 1;
    closeAll();
    stopFallback?.();
    stopFallback = undefined;
  };
}

/** How often an open subscription re-reads storage by default. */
export const DEFAULT_POLL_MS = 500;

/**
 * Whether an open subscription follows changes another writer makes. A command
 * that answers once and exits passes false: it has nothing to follow.
 */
export interface FollowOptions {
  /** Defaults to true. False opens without a watch or a fallback timer. */
  readonly follow?: boolean | undefined;
}

/** Whether a subscription starts a watch and a fallback timer. */
export function followsChanges(options: FollowOptions): boolean {
  return options.follow ?? true;
}

/** The watch, the fallback timer and its period one subscription uses. */
export interface SubscriptionWatch {
  readonly pollMs: number;
  readonly repeat: (ms: number, callback: () => void) => () => void;
  readonly watch: (
    directory: string,
    onChange: (filename: string | null) => void,
  ) => () => void;
}

/** What an owner lets a test replace: the period, the timer and the watch. */
export interface SubscriptionWatchOptions extends FollowOptions {
  readonly pollMs?: number | undefined;
  readonly repeat?: ((ms: number, callback: () => void) => () => void) | undefined;
  readonly watch?:
    | ((
        directory: string,
        onChange: (filename: string | null) => void,
      ) => () => void)
    | undefined;
}

/** Options for watching one file, with an injected fallback clock in tests. */
export interface FileWatchOptions extends SubscriptionWatchOptions {
  /** Schedules the fallback check; its timers use this clock when given. */
  readonly clock?: Clock | undefined;
}

function never(): () => void {
  return () => undefined;
}

/** Schedules `callback` every `ms` on `clock`, until the returned stop is called. */
export function repeatWithClock(
  clock: Clock,
  ms: number,
  callback: () => void,
): () => void {
  let stopped = false;
  let handle: unknown;
  const arm = (): void => {
    if (stopped) return;
    handle = clock.setTimeout(() => {
      handle = undefined;
      if (stopped) return;
      callback();
      arm();
    }, ms);
  };
  arm();
  return () => {
    stopped = true;
    if (handle !== undefined) {
      clock.clearTimeout(handle);
      handle = undefined;
    }
  };
}

export function resolveSubscriptionWatch(
  options: SubscriptionWatchOptions,
): SubscriptionWatch {
  const follow = followsChanges(options);
  return {
    pollMs: options.pollMs ?? DEFAULT_POLL_MS,
    repeat: follow ? (options.repeat ?? repeatEvery) : never,
    watch: follow ? (options.watch ?? watchDirectory) : never,
  };
}

/** Test-only: how many `watchFile` calls are still open. */
let openFileWatches = 0;

export function openFileWatchCount(): number {
  return openFileWatches;
}

function identityOf(directory: string): string | undefined {
  try {
    const found = statSync(directory);
    if (!found.isDirectory()) return undefined;
    return `${found.dev}:${found.ino}`;
  } catch {
    return undefined;
  }
}

function fileStat(path: string): string {
  try {
    const found = statSync(path, { bigint: true });
    return `${found.dev}:${found.ino}:${found.size}:${found.mtimeNs}`;
  } catch {
    return "missing";
  }
}

/**
 * Calls `onChange` when the file at `path` changes or is replaced. The parent
 * directory is watched, so a rename that replaces the file is seen too. When
 * the parent folder is missing or replaced, its nearest existing ancestor is
 * watched until it appears again. A fallback timer reports changes a missed
 * directory event would otherwise hide and re-arms the watch when the
 * directory's identity changes. Returns a stop function.
 */
export function watchFile(
  path: string,
  onChange: () => void,
  options: FileWatchOptions = {},
): () => void {
  const directory = dirname(path);
  const entry = basename(path);
  const follow = followsChanges(options);
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const clock = options.clock;
  const repeat = !follow
    ? never
    : (options.repeat ??
      (clock === undefined
        ? repeatEvery
        : (ms: number, callback: () => void) => repeatWithClock(clock, ms, callback)));
  const customWatch = options.watch;
  let stopped = false;
  let generation = 0;
  const currentCloses: (() => void)[] = [];
  let lastStat = fileStat(path);
  let directoryIdentity: string | undefined;
  openFileWatches += 1;

  const report = (): void => {
    if (stopped) return;
    lastStat = fileStat(path);
    onChange();
  };
  const closeWatcher = (): void => {
    for (const close of currentCloses.splice(0)) close();
  };

  const attach = (): void => {
    if (stopped) return;
    generation += 1;
    const mine = generation;
    closeWatcher();
    const identity = identityOf(directory);
    directoryIdentity = identity;

    const watchOne = (
      watchDirectoryPath: string,
      onEvent: (eventType: string, filename: string | null) => void,
    ): void => {
      if (customWatch !== undefined) {
        currentCloses.push(
          customWatch(watchDirectoryPath, (filename) => {
            if (stopped || mine !== generation) return;
            onEvent("change", filename);
          }),
        );
        return;
      }
      const handle = rawWatch(
        watchDirectoryPath,
        (eventType, filename) => {
          if (stopped || mine !== generation) return;
          onEvent(eventType, filename);
        },
        () => {
          if (stopped || mine !== generation) return;
          closeWatcher();
          report();
          attach();
        },
      );
      if (handle !== undefined) currentCloses.push(handle.close);
    };

    if (identity === undefined) {
      let existing = directory;
      const missing: string[] = [];
      while (identityOf(existing) === undefined) {
        const parent = dirname(existing);
        if (parent === existing) break;
        missing.unshift(basename(existing));
        existing = parent;
      }
      const first = missing[0];
      if (first === undefined) return;
      watchOne(existing, (_eventType, filename) => {
        if (filename !== null && filename !== first) return;
        const next = join(existing, first);
        if (identityOf(directory) !== undefined) {
          report();
          attach();
        } else if (existsSync(next)) {
          attach();
        }
      });
      return;
    }

    watchOne(directory, (eventType, filename) => {
      const current = identityOf(directory);
      if (current === undefined || (identity !== undefined && current !== identity)) {
        report();
        attach();
        return;
      }
      if (eventType === "rename" && filename === basename(directory)) {
        report();
        attach();
        return;
      }
      if (filename === null || filename === entry) report();
    });
    const parent = dirname(directory);
    if (identityOf(parent) !== undefined) {
      watchOne(parent, (_eventType, filename) => {
        if (filename !== null && filename !== basename(directory)) return;
        const current = identityOf(directory);
        if (current === undefined || current !== identity) {
          report();
          attach();
        }
      });
    }
  };

  if (follow) attach();
  const stopFallback = repeat(pollMs, () => {
    if (stopped) return;
    if (identityOf(directory) !== directoryIdentity) {
      attach();
      report();
      return;
    }
    if (fileStat(path) === lastStat) return;
    report();
  });
  return () => {
    if (stopped) return;
    stopped = true;
    generation += 1;
    closeWatcher();
    stopFallback();
    openFileWatches -= 1;
  };
}

/**
 * Test-only: the directory watches and fallback timers `waitForChange` holds
 * open. Production code never reads this; a suite asserts it is zero at the
 * end, so a wait that forgets to close its handles fails.
 */
export const openWaitHandles = { watchers: 0, timers: 0 };

/** Test-only: the number of wait handles still open. */
export function openWaitHandleCount(): number {
  return openWaitHandles.watchers + openWaitHandles.timers;
}

/** Options for waiting on a change in a test. */
export interface WaitForChangeOptions {
  /** Replaces the platform watch in a test. */
  readonly watch?:
    | ((
        directory: string,
        onChange: (filename: string | null) => void,
      ) => () => void)
    | undefined;
  /** Schedules the fallback wait; its timer uses this clock when given. */
  readonly clock?: Clock | undefined;
  /** Ends the wait with an error when it aborts. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Waits until `entry` (or an unnamed entry) changes in `directory`, or for one
 * fallback interval of `ms`, whichever comes first. A rename replaces the file
 * itself, so the directory is watched, not the file.
 */
export function waitForChange(
  directory: string,
  entry: string,
  ms: number,
  options: WaitForChangeOptions = {},
): Promise<void> {
  return new Promise((done, fail) => {
    const signal = options.signal;
    if (signal?.aborted === true) {
      fail(abortError(signal));
      return;
    }
    let watcher: { close(): void } | undefined;
    let timer: unknown;
    let timerSet = false;
    let finished = false;
    const clock = options.clock;
    const finish = (error?: Error): void => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", onAbort);
      if (watcher !== undefined) {
        openWaitHandles.watchers -= 1;
        watcher.close();
      }
      if (timerSet) {
        openWaitHandles.timers -= 1;
        if (clock === undefined) clearTimeout(timer as ReturnType<typeof setTimeout>);
        else clock.clearTimeout(timer);
      }
      if (error === undefined) done();
      else fail(error);
    };
    const onAbort = (): void => finish(abortError(signal as AbortSignal));
    signal?.addEventListener("abort", onAbort, { once: true });
    const delay = Math.max(1, ms);
    timer = clock === undefined ? setTimeout(() => finish(), delay) : clock.setTimeout(() => finish(), delay);
    timerSet = true;
    openWaitHandles.timers += 1;
    const onChange = (filename: string | null): void => {
      if (filename === null || filename === basename(entry)) finish();
    };
    if (options.watch !== undefined) {
      watcher = { close: options.watch(directory, onChange) };
      openWaitHandles.watchers += 1;
      return;
    }
    try {
      const raw: FSWatcher = watch(directory, (_event, filename) => onChange(filename));
      openWaitHandles.watchers += 1;
      raw.on("error", () => finish());
      watcher = raw;
    } catch {
      // The timer is the fallback when watching is unavailable.
    }
  });
}
