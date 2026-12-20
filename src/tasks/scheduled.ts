/**
 * The scheduled tasks as a reader sees them (ADR 0002 D7): each one's rule,
 * its next time and its latest runs with how they ended. Plain functions
 * over task records; nothing here deletes a run.
 */

import { isRepeatingStart, nextStartTime } from "./rules.ts";
import { calendarText } from "./schedule.ts";
import type { Task, TaskStart } from "./types.ts";

/** How many of the latest runs a scheduled task's view lists. */
export const SCHEDULED_RUNS = 5;

/** One run a scheduled task opened. */
export interface ScheduledRun {
  readonly id: string;
  readonly state: Task["state"];
  readonly startedAt: number;
  readonly result?: string | undefined;
}

/** A scheduled task with its rule, next time and runs. */
export interface ScheduledView {
  readonly id: string;
  readonly title?: string | undefined;
  readonly owner: Task["owner"];
  readonly start: TaskStart;
  /** The rule in words, such as "Every day at 09:00". */
  readonly rule: string;
  readonly paused: boolean;
  /** True once the task may run; a task a person has not confirmed opens nothing. */
  readonly confirmed: boolean;
  /** The next time a run opens; absent while paused or not confirmed. */
  readonly next?: number | undefined;
  readonly lastSkip?: string | undefined;
  /** How many runs it opened in all. */
  readonly runCount: number;
  /** The latest runs, newest first. */
  readonly runs: readonly ScheduledRun[];
}

/** The rule in plain English for an agent; an app words the rule itself from `start`. */
export function startText(start: TaskStart): string {
  if (start.kind === "calendar") return calendarText(start);
  if (start.kind === "repeat") {
    const minutes = start.everyMs / 60_000;
    if (Number.isInteger(minutes / 1440)) return `Every ${minutes / 1440} days`;
    if (Number.isInteger(minutes / 60)) return `Every ${minutes / 60} hours`;
    if (Number.isInteger(minutes)) return `Every ${minutes} minutes`;
    return `Every ${start.everyMs / 1000} seconds`;
  }
  return `Once at ${new Date(start.at).toISOString()}`;
}

/** Whether a task is a scheduled one that still goes on: a repeating one, or one that waits for its time. */
export function isScheduled(task: Task): boolean {
  const start = task.rules.start;
  if (start === undefined || task.seriesId !== undefined) return false;
  if (start.kind === "at") return task.state === "queued";
  return task.state !== "done" && task.state !== "closed";
}

/** One scheduled task's view, with all the tasks to read its runs from. */
export function scheduledView(task: Task, all: readonly Task[]): ScheduledView | undefined {
  const start = task.rules.start;
  if (start === undefined) return undefined;
  const runs = all
    .filter((run) => run.seriesId === task.id)
    .sort((left, right) => right.createdAt - left.createdAt || (left.id < right.id ? 1 : -1));
  const paused = task.paused === true;
  // A task that starts once has nothing to confirm.
  const confirmed = isRepeatingStart(start) ? task.confirmed === true : true;
  const next = paused || !confirmed ? undefined : nextStartTime(task);
  return {
    id: task.id,
    ...(task.title === undefined ? {} : { title: task.title }),
    owner: task.owner,
    start,
    rule: startText(start),
    paused,
    confirmed,
    ...(next === undefined ? {} : { next }),
    ...(task.lastSkip === undefined ? {} : { lastSkip: task.lastSkip }),
    runCount: runs.length,
    runs: runs.slice(0, SCHEDULED_RUNS).map((run) => ({
      id: run.id,
      state: run.state,
      startedAt: run.createdAt,
      ...(run.result === undefined ? {} : { result: run.result }),
    })),
  };
}

/** Every scheduled task that still goes on, oldest first, with its view. */
export function listScheduled(all: readonly Task[]): readonly ScheduledView[] {
  return all
    .filter(isScheduled)
    .sort((left, right) => left.createdAt - right.createdAt || (left.id < right.id ? -1 : 1))
    .flatMap((task) => scheduledView(task, all) ?? []);
}
