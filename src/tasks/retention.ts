/**
 * Which ended runs of repeating tasks have been kept long enough (ADR 0002
 * D7). Plain functions over task records; the caller removes what they name
 * and passes the time it means.
 */

import type { Task } from "./types.ts";

/** The days the ended runs of a repeating task may be kept, and how many when nothing is said. */
export const KEEP_RUNS_DAYS = { min: 7, max: 14, default: 14 } as const;

/** Whether a value may be a `keepRunsDays` setting. */
export function isKeepRunsDays(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= KEEP_RUNS_DAYS.min && value <= KEEP_RUNS_DAYS.max;
}

const DAY_MS = 86_400_000;

const ended = (task: Task): boolean => task.state === "done" || task.state === "closed";

/** A run with the tasks it ran: its review and link tasks, theirs too. */
function familyOf(run: Task, all: readonly Task[], byId: ReadonlyMap<string, Task>): readonly Task[] {
  const family = new Map<string, Task>([[run.id, run]]);
  // A Map visits what is added while it is walked.
  for (const member of family.values()) {
    const ran = (member.links ?? []).flatMap((link) => (link.taskId === undefined ? [] : [link.taskId]));
    const children = all.filter((task) => task.review?.of === member.id || task.treeOf === member.id || ran.includes(task.id));
    for (const child of children) {
      if (byId.has(child.id) && !family.has(child.id)) family.set(child.id, child);
    }
  }
  return [...family.values()];
}

/** The ids of the latest run of every repeating task. */
function lastRuns(all: readonly Task[]): ReadonlySet<string> {
  const latest = new Map<string, Task>();
  for (const task of all) {
    if (task.seriesId === undefined) continue;
    const other = latest.get(task.seriesId);
    if (other === undefined || task.createdAt > other.createdAt || (task.createdAt === other.createdAt && task.id > other.id)) {
      latest.set(task.seriesId, task);
    }
  }
  const named = all.flatMap((task) => (task.lastRunId === undefined ? [] : [task.lastRunId]));
  return new Set([...[...latest.values()].map((task) => task.id), ...named]);
}

/**
 * The runs to remove now, each as the tasks that go together, the ones it ran
 * first and the run last. `keptDays` answers undefined for a run that stays.
 */
export function expiredRuns(
  all: readonly Task[],
  keptDays: (run: Task) => number | undefined,
  now: number,
): readonly (readonly Task[])[] {
  const byId = new Map(all.map((task) => [task.id, task]));
  const last = lastRuns(all);
  const out: (readonly Task[])[] = [];
  for (const run of all) {
    if (run.seriesId === undefined || last.has(run.id) || !ended(run)) continue;
    const days = keptDays(run);
    if (days === undefined || now - run.updatedAt < days * DAY_MS) continue;
    const family = familyOf(run, all, byId);
    if (!family.every(ended)) continue;
    const ids = new Set(family.map((task) => task.id));
    const named = all.some(
      (task) =>
        !ids.has(task.id) &&
        !ended(task) &&
        (task.rules.after.some((id) => ids.has(id)) ||
          (task.review !== undefined && ids.has(task.review.of)) ||
          (task.treeOf !== undefined && ids.has(task.treeOf)) ||
          (task.opener !== undefined && ids.has(task.opener.id))),
    );
    if (!named) out.push([...family].reverse());
  }
  return out;
}
