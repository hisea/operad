/**
 * Stops a run when its chat's live access level is lowered below full. For the
 * agents that carry only the full level: they cannot be held to a lower one
 * while they run.
 */

import { basename, dirname } from "node:path";
import { hasLiveAccess, liveAccess, type AccessProfile } from "../access/index.ts";
import type { Clock } from "../../platform/process-group.ts";
import { DEFAULT_POLL_MS, watchDirectory } from "../../platform/watch.ts";
import type { SessionRuntime } from "./session.ts";

export interface LevelWatchOptions {
  readonly runtime: SessionRuntime;
  /** The profile the run was asked for with, which names the level file. */
  readonly profile: AccessProfile;
  readonly clock: Clock;
  /** Watches the folder of the level file; a test names its own to miss events. */
  readonly watch?: typeof watchDirectory | undefined;
}

export interface LevelWatch {
  /** What the level was lowered to, once it was; the run is then being stopped. */
  readonly lowered: string | undefined;
  stop(): void;
}

const NEVER_LOWERED: LevelWatch = { lowered: undefined, stop: () => undefined };

/** The level a profile was lowered to, or undefined while it is full. */
function belowFull(profile: AccessProfile): string | undefined {
  if (profile.level !== undefined && profile.level !== "full") return profile.level;
  return profile.readOnly === true ? "read-only" : undefined;
}

/** Watches a run's live level; a profile without one is never lowered. */
export function watchLevel(options: LevelWatchOptions): LevelWatch {
  const { runtime, profile, clock } = options;
  const file = hasLiveAccess(profile) ? profile.levelFile : undefined;
  if (file === undefined) return NEVER_LOWERED;
  let lowered: string | undefined;
  const check = (): void => {
    if (runtime.finished || runtime.stopped || lowered !== undefined) return;
    lowered = belowFull(liveAccess(profile));
    if (lowered !== undefined) void runtime.stop();
  };
  // The watch is the fast path; a missed directory event is caught by the check on a timer.
  const stopWatch = (options.watch ?? watchDirectory)(dirname(file), (name) => {
    if (name === null || name === basename(file)) check();
  });
  let timer: unknown;
  let polling = true;
  const poll = (): void => {
    timer = clock.setTimeout(() => {
      if (!polling) return;
      check();
      poll();
    }, DEFAULT_POLL_MS);
  };
  poll();
  return {
    get lowered() {
      return lowered;
    },
    stop: () => {
      polling = false;
      clock.clearTimeout(timer);
      stopWatch();
    },
  };
}
