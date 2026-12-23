/**
 * The scheduled tasks as a reader sees them (ADR 0002 D7): each one's rule,
 * its next time and its latest runs with how they ended. Plain functions
 * over task records; nothing here deletes a run.
 */

import { checksFailedOn } from "./chain-run.ts";
import { compareOpened } from "./links.ts";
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
  /** When the run ended, once it is done or closed. */
  readonly endedAt?: number | undefined;
  /** True when the run went wrong: its checks failed, or it stopped on a failure. A run a person closed by hand is not one. */
  readonly failed?: boolean | undefined;
  /** True when what went wrong is that the checks failed; a failed run without it stopped on another failure. */
  readonly checksFailed?: boolean | undefined;
  readonly result?: string | undefined;
}

/** How many runs one page of a scheduled task's runs holds, and at most. */
export const RUNS_PAGE = 50;
export const RUNS_PAGE_MAX = 200;

/**
 * Whether a run went wrong: it waits for a person, or was closed, after a
 * failure (`lastFailure`) or with its checks failed on the latest commits
 * (`failedRevision`, which a wait for the person leaves as it does a retry). A
 * run closed with neither was stopped by hand: it is closed, not failed.
 */
export function runFailed(run: Task): boolean {
  if (run.state !== "pending" && run.state !== "closed") return false;
  return run.lastFailure !== undefined || checksFailedOn(run);
}

/** Whether a failed run failed in its checks. */
export function runChecksFailed(run: Task): boolean {
  return runFailed(run) && checksFailedOn(run);
}

function runOf(run: Task): ScheduledRun {
  return {
    id: run.id,
    state: run.state,
    startedAt: run.createdAt,
    ...(run.state === "done" || run.state === "closed" ? { endedAt: run.updatedAt } : {}),
    ...(runFailed(run) ? { failed: true } : {}),
    ...(runChecksFailed(run) ? { checksFailed: true } : {}),
    ...(run.result === undefined ? {} : { result: run.result }),
  };
}

/** The runs a scheduled task opened, newest first. */
function runsOf(task: Task, all: readonly Task[]): readonly Task[] {
  return all
    .filter((run) => run.seriesId === task.id)
    .sort((left, right) => compareOpened(right, left));
}

/** A place in the runs: the time and id of the last run a page ended with. */
export function runsCursor(run: ScheduledRun): string {
  return `${run.startedAt}:${run.id}`;
}

/** One page of a scheduled task's runs, newest first, after the run a cursor names; `next` is the cursor of the page after, when there is one. */
export function scheduledRuns(
  task: Task,
  all: readonly Task[],
  options: { readonly after?: string | undefined; readonly limit?: number | undefined } = {},
): { readonly runs: readonly ScheduledRun[]; readonly next?: string } {
  const limit = Math.min(Math.max(1, Math.floor(options.limit ?? RUNS_PAGE)), RUNS_PAGE_MAX);
  const runs = runsOf(task, all).map(runOf);
  let from = 0;
  if (options.after !== undefined) {
    const at = runs.findIndex((run) => runsCursor(run) === options.after);
    if (at < 0) throw new RangeError("the cursor names no run of this task");
    from = at + 1;
  }
  const page = runs.slice(from, from + limit);
  const last = page.at(-1);
  return from + limit < runs.length && last !== undefined ? { runs: page, next: runsCursor(last) } : { runs: page };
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
  /** The model its runs use, when one is named or resolved. */
  readonly model?: string | undefined;
  /** The name to show of the model, when its agent gives one. */
  readonly modelDisplayName?: string | undefined;
  /** How many runs it opened in all. */
  readonly runCount: number;
  /** How many of all its runs went wrong, however old. */
  readonly failedCount: number;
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
export function scheduledView(
  task: Task,
  all: readonly Task[],
  modelOf: (task: Task) => string | undefined = () => undefined,
  modelDisplayNameOf: (task: Task, model: string | undefined) => string | undefined = () => undefined,
): ScheduledView | undefined {
  const start = task.rules.start;
  if (start === undefined) return undefined;
  const runs = runsOf(task, all);
  const paused = task.paused === true;
  // A task that starts once has nothing to confirm.
  const confirmed = isRepeatingStart(start) ? task.confirmed === true : true;
  const next = paused || !confirmed ? undefined : nextStartTime(task);
  const model = modelOf(task);
  const modelDisplayName = modelDisplayNameOf(task, model);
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
    ...(model === undefined ? {} : { model }),
    ...(modelDisplayName === undefined ? {} : { modelDisplayName }),
    runCount: runs.length,
    failedCount: runs.filter(runFailed).length,
    runs: runs.slice(0, SCHEDULED_RUNS).map(runOf),
  };
}

/** The runs of each repeating task among these tasks, by its id. */
function runsBySeries(all: readonly Task[]): (series: string) => readonly Task[] {
  const runs = new Map<string, Task[]>();
  for (const task of all) {
    if (task.seriesId === undefined) continue;
    const series = runs.get(task.seriesId);
    if (series === undefined) runs.set(task.seriesId, [task]);
    else series.push(task);
  }
  return (series) => runs.get(series) ?? [];
}

/** Every scheduled task that still goes on, oldest first, with its view; `runs` gives the runs of one, from `all` unless said. */
export function listScheduled(
  all: readonly Task[],
  modelOf?: (task: Task) => string | undefined,
  modelDisplayNameOf?: (task: Task, model: string | undefined) => string | undefined,
  runs: (series: string) => readonly Task[] = runsBySeries(all),
): readonly ScheduledView[] {
  return all
    .filter(isScheduled)
    .sort((left, right) => left.createdAt - right.createdAt || (left.id < right.id ? -1 : 1))
    .flatMap((task) => scheduledView(task, runs(task.id), modelOf, modelDisplayNameOf) ?? []);
}
