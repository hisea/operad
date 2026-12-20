/**
 * The scheduled tasks as a reader sees them (ADR 0002 D7): each one's rule,
 * its next time and its latest runs with how they ended. Plain functions
 * over task records; nothing here deletes a run.
 */

import { nextRepeatTime } from "./rules.ts";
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

/** The rule in words; an interval rule says how long it waits. */
export function startText(start: TaskStart): string {
  if (start.kind === "calendar") return calendarText(start);
  if (start.kind === "repeat") return `Every ${start.everyMs} ms`;
  return `Once at ${start.at}`;
}

/** Whether a task is a scheduled one that still goes on. */
export function isScheduled(task: Task): boolean {
  return (
    task.rules.start !== undefined &&
    task.rules.start.kind !== "at" &&
    task.seriesId === undefined &&
    task.state !== "done" &&
    task.state !== "closed"
  );
}

/** One scheduled task's view, with all the tasks to read its runs from. */
export function scheduledView(task: Task, all: readonly Task[]): ScheduledView | undefined {
  const start = task.rules.start;
  if (start === undefined || start.kind === "at") return undefined;
  const runs = all
    .filter((run) => run.seriesId === task.id)
    .sort((left, right) => right.createdAt - left.createdAt || (left.id < right.id ? 1 : -1));
  const paused = task.paused === true;
  const confirmed = task.confirmed === true;
  const next =
    paused || !confirmed ? undefined : nextRepeatTime(task, task.repeatAfter ?? task.createdAt);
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
