/**
 * The project's checks queue (ADR 0002 D8): every run of a check command that
 * names no queue of its own takes one place while its command runs (an entry
 * that names a queue takes a place in that queue). Runs wait in order of
 * arrival, with a merge's check before a task's check. Absent a checks queue,
 * the runs of commands that name none take no place and are not bounded.
 */

import { fullQueueReason } from "../tasks/rules.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import type { CheckWaitHooks } from "../tasks/types.ts";
import { canonicalPath } from "../platform/support.ts";

/** A queue that bounds a project's check runs. */
export interface CheckQueue {
  readonly queue: string;
  readonly places: number;
  /** The worker node these runs use; absent means the server's machine. */
  readonly workerNode?: string | undefined;
  /** The queue's own line, when it is not the project's checks queue. */
  readonly line?: string | undefined;
}

/**
 * The queue a run of commands takes its place in: the project's checks queue,
 * or the one a check entry or an exec link names. Undefined when the settings have no such queue.
 */
export function checkQueueOf(
  settings: ProjectSettings,
  name: string | undefined = settings.checksQueue,
): CheckQueue | undefined {
  if (name === undefined) return undefined;
  const queue = settings.queues[name];
  if (queue === undefined) return undefined;
  return {
    queue: name,
    places: queue.places,
    ...(name === settings.checksQueue ? {} : { line: name }),
    ...(queue.workerNode === undefined ? {} : { workerNode: queue.workerNode }),
  };
}

/**
 * That queue when it names a worker node. Absent means the runs stay on the
 * server's machine, whether or not they take a place.
 */
export function checksWorkerNode(
  settings: ProjectSettings,
  queue?: string,
): (CheckQueue & { readonly name: string }) | undefined {
  const checks = checkQueueOf(settings, queue);
  return checks?.workerNode === undefined ? undefined : { ...checks, name: checks.workerNode };
}

/** One key for each line of a project: its checks queue, and every other queue a check entry or an exec link names. */
function lineKey(projectPath: string, line: string | undefined): string {
  const project = canonicalPath(projectPath);
  return line === undefined ? project : `${project}\u0000${line}`;
}

interface SlotState {
  free: number[];
  next: number;
}

const slots = new Map<string, SlotState>();

/**
 * One free place index of the checks queue, so each run has its own folder.
 * Call it only while holding a place. An index at or above `places` is not
 * handed out again after it is given back.
 */
export function takeCheckPlaceSlot(projectPath: string, places: number, line?: string): number {
  const key = lineKey(projectPath, line);
  let state = slots.get(key);
  if (state === undefined) {
    state = { free: [], next: 0 };
    slots.set(key, state);
  }
  while (state.next < places) {
    state.free.push(state.next);
    state.next += 1;
  }
  state.free.sort((left, right) => left - right);
  const id = state.free.shift();
  if (id !== undefined) return id;
  const extra = state.next;
  state.next += 1;
  return extra;
}

/** Gives back a place index taken for a check run. */
export function giveCheckPlaceSlot(
  projectPath: string,
  slot: number,
  places: number,
  line?: string,
): void {
  const state = slots.get(lineKey(projectPath, line));
  if (state === undefined) return;
  if (slot < places && !state.free.includes(slot)) state.free.push(slot);
}

type CheckRunKind = "task" | "merge";

/** What one held place belongs to, for the queues answer and its change event. */
export interface CheckPlaceEntry {
  readonly queue: string;
  readonly kind: CheckRunKind;
  readonly taskId?: string | undefined;
  readonly taskIds?: readonly string[] | undefined;
  readonly commands?: readonly string[] | undefined;
}

interface ActiveEntry extends CheckPlaceEntry {
  readonly token: number;
  readonly projectPath: string;
}

interface PlaceMeta {
  readonly queue: string;
  readonly kind: CheckRunKind;
  readonly taskId?: string | undefined;
  readonly taskIds?: readonly string[] | undefined;
  readonly commands?: readonly string[] | undefined;
  readonly onAcquired?: ((token: number) => void) | undefined;
}

interface Waiter extends PlaceMeta {
  readonly resolve: (acquired: boolean) => void;
  readonly onWait?: ((reason: string) => void) | undefined;
  readonly onStart?: (() => void) | undefined;
  readonly removeAbort: () => void;
}

interface CheckQueueState {
  active: number;
  entries: ActiveEntry[];
  waiters: Waiter[];
  capacity: number | undefined;
  queue: string | undefined;
  readonly projectPath: string;
}

const states = new Map<string, CheckQueueState>();
const changeListeners = new Set<() => void>();
let nextToken = 1;

/** Calls `listener` after a check or command place is taken or given back. */
export function watchCheckQueue(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => void changeListeners.delete(listener);
}

function notifyChange(): void {
  for (const listener of [...changeListeners]) {
    try {
      listener();
    } catch {
      // A listener that fails does not stop the place change.
    }
  }
}

function addEntry(state: CheckQueueState, meta: PlaceMeta): void {
  const taskIds = meta.taskIds ?? (meta.taskId === undefined ? [] : [meta.taskId]);
  const entry: ActiveEntry = {
    token: nextToken++,
    projectPath: state.projectPath,
    queue: meta.queue,
    kind: meta.kind,
    ...(taskIds.length === 0 ? {} : { taskId: taskIds[0], taskIds }),
    ...(meta.commands === undefined ? {} : { commands: meta.commands }),
  };
  state.entries.push(entry);
  state.active = state.entries.length;
  meta.onAcquired?.(entry.token);
  notifyChange();
}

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
    addEntry(state, waiter);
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
  /** The queue's own line, when it is not the project's checks queue. */
  readonly line?: string | undefined;
  /** The tasks whose check or command step takes this place, for the queues answer. */
  readonly taskId?: string | undefined;
  readonly taskIds?: readonly string[] | undefined;
  /** The commands that run in this place, for the queues answer. */
  readonly commands?: readonly string[] | undefined;
  /** Receives the place's token, to give back this exact place. */
  readonly onAcquired?: ((token: number) => void) | undefined;
}

/**
 * Takes one place in the checks queue, waiting in line when every place is
 * held. Resolves false when the signal aborts before a place is taken.
 */
export function acquireCheckPlace(options: AcquireCheckPlaceOptions): Promise<boolean> {
  const key = lineKey(options.projectPath, options.line);
  let state = states.get(key);
  if (state === undefined) {
    state = {
      active: 0,
      entries: [],
      waiters: [],
      capacity: options.places,
      queue: options.queue,
      projectPath: canonicalPath(options.projectPath),
    };
    states.set(key, state);
  }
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
    addEntry(state, options);
    options.onStart?.();
    return Promise.resolve(true);
  }
  const meta: PlaceMeta = {
    queue: options.queue,
    kind: options.kind,
    ...(options.taskId === undefined ? {} : { taskId: options.taskId }),
    ...(options.taskIds === undefined ? {} : { taskIds: options.taskIds }),
    ...(options.commands === undefined ? {} : { commands: options.commands }),
    ...(options.onAcquired === undefined ? {} : { onAcquired: options.onAcquired }),
  };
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
      ...meta,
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

/** Gives back one place taken in the project's checks queue, or in another queue's line. */
export function releaseCheckPlace(projectPath: string, line?: string, token?: number): void {
  const key = lineKey(projectPath, line);
  const state = states.get(key);
  if (state === undefined) return;
  const at = token === undefined
    ? state.entries.findIndex((entry) => entry.projectPath === canonicalPath(projectPath))
    : state.entries.findIndex((entry) => entry.token === token);
  if (at >= 0) state.entries.splice(at, 1);
  if (at >= 0) {
    state.active = state.entries.length;
    notifyChange();
  } else if (state.active > 0) {
    state.active -= 1;
  }
  pump(key, state);
  cleanupIfIdle(key, state);
}

/** Every place held now in a project's queues, with what holds it. */
export function checkQueueEntries(projectPath: string): readonly CheckPlaceEntry[] {
  const path = canonicalPath(projectPath);
  const entries: CheckPlaceEntry[] = [];
  for (const state of states.values()) {
    if (state.projectPath !== path) continue;
    for (const entry of state.entries) {
      entries.push({
        queue: entry.queue,
        kind: entry.kind,
        ...(entry.taskId === undefined ? {} : { taskId: entry.taskId }),
        ...(entry.taskIds === undefined ? {} : { taskIds: entry.taskIds }),
        ...(entry.commands === undefined ? {} : { commands: entry.commands }),
      });
    }
  }
  return entries;
}

/** How many places of each queue a project's checks and command steps hold now. */
export function checkQueueUsed(projectPath: string): Readonly<Record<string, number>> {
  const used: Record<string, number> = {};
  for (const entry of checkQueueEntries(projectPath)) {
    used[entry.queue] = (used[entry.queue] ?? 0) + 1;
  }
  return used;
}

/** Applies a project's changed settings to the queues its command runs wait in. */
export function setCheckQueueForProject(projectPath: string, settings: ProjectSettings): void {
  const key = canonicalPath(projectPath);
  for (const [other, waiting] of [...states]) {
    if (!other.startsWith(`${key}\u0000`)) continue;
    waiting.capacity = settings.queues[other.slice(key.length + 1)]?.places;
    pump(other, waiting);
    cleanupIfIdle(other, waiting);
  }
  const state = states.get(key);
  if (state === undefined) return;
  const checks = checkQueueOf(settings);
  state.capacity = checks?.places;
  state.queue = checks?.queue;
  pump(key, state);
  cleanupIfIdle(key, state);
}
