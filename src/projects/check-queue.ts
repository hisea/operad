/**
 * The project's checks queue (ADR 0002 D8): every run of the project's check
 * commands takes one place while its command runs. Runs wait in order of
 * arrival, with a merge's check before a task's check. Absent a checks queue,
 * check runs take no place and are not bounded.
 */

import { fullQueueReason } from "../tasks/rules.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import type { CheckWaitHooks } from "../tasks/types.ts";
import { canonicalPath } from "./git.ts";

/** A queue that bounds a project's check runs. */
export interface CheckQueue {
  readonly queue: string;
  readonly places: number;
}

/** The checks queue of a project, or undefined when its settings name none. */
export function checkQueueOf(settings: ProjectSettings): CheckQueue | undefined {
  if (settings.checksQueue === undefined) return undefined;
  const queue = settings.queues[settings.checksQueue];
  if (queue === undefined) return undefined;
  return { queue: settings.checksQueue, places: queue.places };
}

type CheckRunKind = "task" | "merge";

interface Waiter {
  readonly kind: CheckRunKind;
  readonly resolve: (acquired: boolean) => void;
  readonly onWait?: ((reason: string) => void) | undefined;
  readonly onStart?: (() => void) | undefined;
  readonly removeAbort: () => void;
}

interface CheckQueueState {
  active: number;
  waiters: Waiter[];
  capacity: number | undefined;
  queue: string | undefined;
}

const states = new Map<string, CheckQueueState>();

function pump(key: string, state: CheckQueueState): void {
  for (;;) {
    if (state.waiters.length === 0) return;
    if (state.capacity !== undefined && state.active >= state.capacity) return;
    const merge = state.waiters.findIndex((waiter) => waiter.kind === "merge");
    const at = merge >= 0 ? merge : 0;
    const waiter = state.waiters[at];
    if (waiter === undefined) return;
    state.waiters.splice(at, 1);
    waiter.removeAbort();
    state.active += 1;
    waiter.onStart?.();
    waiter.resolve(true);
  }
}

function cleanupIfIdle(key: string, state: CheckQueueState): void {
  if (state.active === 0 && state.waiters.length === 0) states.delete(key);
}

export interface AcquireCheckPlaceOptions extends CheckWaitHooks {
  readonly projectPath: string;
  readonly queue: string;
  readonly places: number;
  readonly kind: CheckRunKind;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Takes one place in the checks queue, waiting in line when every place is
 * held. Resolves false when the signal aborts before a place is taken.
 */
export function acquireCheckPlace(options: AcquireCheckPlaceOptions): Promise<boolean> {
  const key = canonicalPath(options.projectPath);
  let state = states.get(key);
  if (state === undefined) {
    state = { active: 0, waiters: [], capacity: options.places, queue: options.queue };
    states.set(key, state);
  }
  state.capacity = options.places;
  state.queue = options.queue;
  const signal = options.signal;
  if (signal?.aborted === true) {
    cleanupIfIdle(key, state);
    return Promise.resolve(false);
  }
  pump(key, state);
  if (
    state.waiters.length === 0 &&
    (state.capacity === undefined || state.active < state.capacity)
  ) {
    state.active += 1;
    options.onStart?.();
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    let waiter: Waiter | undefined;
    const onAbort = (): void => {
      if (waiter === undefined) return;
      const index = state.waiters.indexOf(waiter);
      if (index >= 0) state.waiters.splice(index, 1);
      waiter.removeAbort();
      resolve(false);
      cleanupIfIdle(key, state);
    };
    waiter = {
      kind: options.kind,
      resolve,
      ...(options.onWait === undefined ? {} : { onWait: options.onWait }),
      ...(options.onStart === undefined ? {} : { onStart: options.onStart }),
      removeAbort: () => {
        if (signal !== undefined) signal.removeEventListener("abort", onAbort);
      },
    };
    if (signal !== undefined) signal.addEventListener("abort", onAbort, { once: true });
    state.waiters.push(waiter);
    waiter.onWait?.(fullQueueReason(options.queue));
  });
}

/** Gives back one place taken in the project's checks queue. */
export function releaseCheckPlace(projectPath: string): void {
  const key = canonicalPath(projectPath);
  const state = states.get(key);
  if (state === undefined) return;
  if (state.active > 0) state.active -= 1;
  pump(key, state);
  cleanupIfIdle(key, state);
}

/** Applies a project's changed settings to its checks queue while runs wait. */
export function setCheckQueueForProject(projectPath: string, settings: ProjectSettings): void {
  const key = canonicalPath(projectPath);
  const state = states.get(key);
  if (state === undefined) return;
  const checks = checkQueueOf(settings);
  state.capacity = checks?.places;
  state.queue = checks?.queue;
  pump(key, state);
  cleanupIfIdle(key, state);
}
