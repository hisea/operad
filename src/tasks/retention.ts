/**
 * Which ended runs of repeating tasks have been kept long enough (ADR 0002
 * D7). Plain functions over task records; the caller removes what they name
 * and passes the time it means.
 */

import type { TaskView } from "./task-index.ts";
import type { Task } from "./types.ts";

/** The days the ended runs of a repeating task may be kept, and how many when nothing is said. */
export const KEEP_RUNS_DAYS = { min: 7, max: 14, default: 14 } as const;

/** Whether a value may be a `keepRunsDays` setting. */
export function isKeepRunsDays(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= KEEP_RUNS_DAYS.min && value <= KEEP_RUNS_DAYS.max;
}

const DAY_MS = 86_400_000;

const ended = (task: Task): boolean => task.state === "done" || task.state === "closed";

/** Whether a task comes after another, reviews it, works in its tree or was opened by it. */
const refersTo = (task: Task, id: string): boolean =>
  task.rules.after.includes(id) || task.review?.of === id || task.treeOf === id || task.opener?.id === id;

/** What of the tasks says which runs may go. */
type Relations = Pick<TaskView, "get" | "latestRun" | "namersOf">;

/** A run with the tasks it ran: its review and link tasks, theirs too, each step's in id order, the order of the task list. */
function familyOf(tasks: Relations, run: Task): readonly Task[] {
  const family = new Map<string, Task>([[run.id, run]]);
  // A Map visits what is added while it is walked.
  for (const member of family.values()) {
    const reviewsAndTrees = tasks.namersOf(member.id).filter((task) => task.review?.of === member.id || task.treeOf === member.id);
    const linked = (member.links ?? []).flatMap((link) => (link.taskId === undefined ? [] : (tasks.get(link.taskId) ?? [])));
    for (const task of [...reviewsAndTrees, ...linked].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))) {
      if (!family.has(task.id)) family.set(task.id, task);
    }
  }
  return [...family.values()];
}

/**
 * The ids of every run of a repeating task with the tasks it ran: what leaves
 * the store when the run expires, and so is to be kept nowhere else.
 */
export function runTaskIds(tasks: Relations, ids: Iterable<string>): ReadonlySet<string> {
  const found = new Set<string>();
  for (const id of ids) {
    const run = tasks.get(id);
    if (run?.seriesId === undefined || found.has(id)) continue;
    for (const member of familyOf(tasks, run)) found.add(member.id);
  }
  return found;
}

/**
 * The run of this id with what goes with it, what it ran first and the run
 * last, when it may be removed now; otherwise `undefined`. It reads that run,
 * what it ran and who names them, and no other task.
 */
export function expiredFamily(
  tasks: Relations,
  id: string,
  keptDays: (run: Task) => number,
  now: number,
): readonly Task[] | undefined {
  const run = tasks.get(id);
  if (run?.seriesId === undefined || !ended(run)) return undefined;
  if (tasks.latestRun(run.seriesId)?.id === id || tasks.namersOf(id).some((task) => task.lastRunId === id)) return undefined;
  const days = keptDays(run);
  if (now - run.updatedAt < days * DAY_MS) return undefined;
  const family = familyOf(tasks, run);
  if (!family.every(ended)) return undefined;
  const ids = new Set(family.map((task) => task.id));
  const named = family.some((member) =>
    tasks.namersOf(member.id).some((task) => !ids.has(task.id) && !ended(task) && refersTo(task, member.id)),
  );
  return named ? undefined : [...family].reverse();
}
