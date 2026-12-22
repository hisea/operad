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

/** Whether a task comes after another, reviews it, works in its tree or was opened by it. */
const refersTo = (task: Task, id: string): boolean =>
  task.rules.after.includes(id) || task.review?.of === id || task.treeOf === id || task.opener?.id === id;

/** Every id a task names: what it refers to, and the latest run it says it has. */
const namesOf = (task: Task): readonly string[] =>
  [...task.rules.after, task.review?.of, task.treeOf, task.opener?.id, task.lastRunId].filter((id) => id !== undefined);

/**
 * The relations between tasks that say which runs may go. Built once from all
 * tasks and then told of each task that changed, so that looking at one run
 * reads that run, what it ran and who names them, and no other task.
 */
export class RunRelations {
  /** Each task, and its place in the order it was first told of. */
  private readonly tasks = new Map<string, { readonly task: Task; readonly place: number }>();
  /** Who names or has named an id, by the id named: each use asks what the task says now. */
  private readonly namers = new Map<string, Set<string>>();
  /** The latest run of each repeating task. */
  private readonly latest = new Map<string, Task>();
  private places = 0;

  constructor(all: readonly Task[]) {
    for (const task of all) this.set(task.id, task);
  }

  /** Takes a task as it is now; `undefined` when it is gone. */
  set(id: string, task: Task | undefined): void {
    const known = this.tasks.get(id);
    if (task === undefined) {
      this.tasks.delete(id);
      const series = known?.task.seriesId;
      if (series !== undefined && this.latest.get(series)?.id === id) {
        this.latest.delete(series);
        for (const other of this.tasks.values()) if (other.task.seriesId === series) this.offerLatest(other.task);
      }
      return;
    }
    this.tasks.set(id, { task, place: known?.place ?? this.places++ });
    for (const name of namesOf(task)) {
      const namers = this.namers.get(name);
      if (namers === undefined) this.namers.set(name, new Set([id]));
      else namers.add(id);
    }
    this.offerLatest(task);
  }

  /**
   * The run of this id with what goes with it, what it ran first and the run
   * last, when it may be removed now; otherwise `undefined`.
   */
  expired(id: string, keptDays: (run: Task) => number, now: number): readonly Task[] | undefined {
    const run = this.tasks.get(id)?.task;
    if (run?.seriesId === undefined || !ended(run) || this.isLast(run.id, run.seriesId)) return undefined;
    const days = keptDays(run);
    if (now - run.updatedAt < days * DAY_MS) return undefined;
    const family = this.familyOf(run);
    if (!family.every(ended)) return undefined;
    const ids = new Set(family.map((task) => task.id));
    const named = family.some((member) =>
      this.namersOf(member.id).some(({ task }) => !ids.has(task.id) && !ended(task) && refersTo(task, member.id)),
    );
    return named ? undefined : [...family].reverse();
  }

  private offerLatest(task: Task): void {
    if (task.seriesId === undefined) return;
    const other = this.latest.get(task.seriesId);
    if (other === undefined || task.createdAt > other.createdAt || (task.createdAt === other.createdAt && task.id >= other.id)) {
      this.latest.set(task.seriesId, task);
    }
  }

  private isLast(id: string, series: string): boolean {
    return this.latest.get(series)?.id === id || this.namersOf(id).some(({ task }) => task.lastRunId === id);
  }

  private namersOf(id: string): readonly { readonly task: Task; readonly place: number }[] {
    return [...(this.namers.get(id) ?? [])].flatMap((namer) => this.tasks.get(namer) ?? []);
  }

  /** A run with the tasks it ran: its review and link tasks, theirs too. */
  private familyOf(run: Task): readonly Task[] {
    const family = new Map<string, Task>([[run.id, run]]);
    // A Map visits what is added while it is walked.
    for (const member of family.values()) {
      const reviewsAndTrees = this.namersOf(member.id).filter(({ task }) => task.review?.of === member.id || task.treeOf === member.id);
      const linked = (member.links ?? []).flatMap((link) => (link.taskId === undefined ? [] : (this.tasks.get(link.taskId) ?? [])));
      for (const { task } of [...reviewsAndTrees, ...linked].sort((left, right) => left.place - right.place)) {
        if (!family.has(task.id)) family.set(task.id, task);
      }
    }
    return [...family.values()];
  }
}

/**
 * The runs to remove now, each as the tasks that go together, the ones it ran
 * first and the run last. `keptDays` answers how long an ended run is kept.
 */
export function expiredRuns(
  all: readonly Task[],
  keptDays: (run: Task) => number,
  now: number,
): readonly (readonly Task[])[] {
  const relations = new RunRelations(all);
  return all.flatMap((run) => {
    const family = relations.expired(run.id, keptDays, now);
    return family === undefined ? [] : [family];
  });
}
