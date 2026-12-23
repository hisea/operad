/**
 * The one index of the tasks: by id, by state, by owner, by the repeating task
 * that opened them and by who names whom. The schedule, the scheduled list, the
 * queue, the cleanup of worktrees and the removal of old runs all ask it, and
 * none of them keeps relations of its own. It holds no truth: the store's copy
 * (`persistence.ts`) tells it each task as it is stored, and after a restart it
 * is built from the store again.
 */

import { compareOpened } from "./links.ts";
import { isScheduled } from "./scheduled.ts";
import type { Task, TaskOwner, TaskState } from "./types.ts";

/** What a reader of the tasks by id needs. */
export type TaskLookup = Pick<ReadonlyMap<string, Task>, "get">;

/**
 * The tasks as they are stored, read-only. It is a view of the one index, not a
 * copy of it: a task saved after it was given shows in it. A change that stores
 * several tasks shows all of them or none.
 */
export interface TaskView extends ReadonlyMap<string, Task> {
  /** The tasks in a state, in id order. */
  inState(state: TaskState): readonly Task[];
  /** The tasks of one owner, in id order. */
  ofOwner(owner: TaskOwner): readonly Task[];
  /** The tasks in this state and of this owner, found through whichever of the two holds fewer; without one, those of the other; without both, all. */
  among(state: TaskState | undefined, owner: TaskOwner | undefined): readonly Task[];
  /** The runs a repeating task opened, in id order. */
  runsOf(series: string): readonly Task[];
  /** The run a repeating task opened last, of those that are stored. */
  latestRun(series: string): Task | undefined;
  /** Whether a run of the repeating task has not ended. */
  hasWorkingRun(series: string): boolean;
  /** The tasks that come after a task, review it, work in its tree, were opened by it or name it as their last run, in id order. */
  namersOf(id: string): readonly Task[];
  /** The scheduled tasks that go on. */
  scheduled(): readonly Task[];
  /** The highest place in the order of opening any stored task has. */
  maxCreatedOrder(): number;
}

const ended = (task: Task): boolean => task.state === "done" || task.state === "closed";

const byId = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/** Every id a task names: what it refers to, and the latest run it says it has. */
const namesOf = (task: Task): readonly string[] =>
  [...task.rules.after, task.review?.of, task.treeOf, task.opener?.id, task.lastRunId].filter((id) => id !== undefined);

const stateKey = (state: TaskState): string => `state:${state}`;
const ownerKey = (owner: TaskOwner): string => `owner:${owner.type}:${owner.id}`;
const keysOf = (task: Task): readonly string[] => [
  stateKey(task.state),
  // A made task of a test may hold only what its rule reads.
  ...(task.owner === undefined ? [] : [ownerKey(task.owner)]),
];

/** Sets of ids by a key; a key with no id left is dropped. */
class Groups {
  private readonly groups = new Map<string, Set<string>>();

  add(key: string, id: string): void {
    const group = this.groups.get(key);
    if (group === undefined) this.groups.set(key, new Set([id]));
    else group.add(id);
  }

  delete(key: string, id: string): void {
    const group = this.groups.get(key);
    group?.delete(id);
    if (group?.size === 0) this.groups.delete(key);
  }

  of(key: string): ReadonlySet<string> | undefined {
    return this.groups.get(key);
  }
}

export class TaskIndex implements TaskView {
  private readonly tasks = new Map<string, Task>();
  /** The ids in order. */
  private readonly ids: string[] = [];
  private readonly groups = new Groups();
  private readonly series = new Groups();
  private readonly working = new Groups();
  private readonly namers = new Groups();
  private readonly latest = new Map<string, Task>();
  private readonly scheduledIds = new Set<string>();
  /** Undefined when the task that held it went, until it is asked for again. */
  private maxOrder: number | undefined = 0;

  constructor(all: readonly Task[] = []) {
    for (const task of all) this.set(task.id, task);
  }

  /** Takes a task as it is now; `undefined` when it is gone. */
  set(id: string, task: Task | undefined): void {
    const before = this.tasks.get(id);
    if (before !== undefined) this.unfile(id, before);
    // Only the loss of the highest place asks for a new look at all of them.
    if (before !== undefined && (before.createdOrder ?? 0) === this.maxOrder && (task?.createdOrder ?? 0) !== this.maxOrder) {
      this.maxOrder = undefined;
    }
    if (task === undefined) {
      if (before === undefined) return;
      this.tasks.delete(id);
      this.ids.splice(this.place(id), 1);
      return;
    }
    if (before === undefined) this.ids.splice(this.place(id), 0, id);
    this.tasks.set(id, task);
    this.file(id, task);
  }

  private file(id: string, task: Task): void {
    for (const key of keysOf(task)) this.groups.add(key, id);
    for (const name of namesOf(task)) this.namers.add(name, id);
    if (isScheduled(task)) this.scheduledIds.add(id);
    if (this.maxOrder !== undefined) this.maxOrder = Math.max(this.maxOrder, task.createdOrder ?? 0);
    const series = task.seriesId;
    if (series === undefined) return;
    this.series.add(series, id);
    if (!ended(task)) this.working.add(series, id);
    const other = this.latest.get(series);
    if (other === undefined || compareOpened(task, other) >= 0) this.latest.set(series, task);
  }

  private unfile(id: string, task: Task): void {
    for (const key of keysOf(task)) this.groups.delete(key, id);
    for (const name of namesOf(task)) this.namers.delete(name, id);
    this.scheduledIds.delete(id);
    const series = task.seriesId;
    if (series === undefined) return;
    this.series.delete(series, id);
    this.working.delete(series, id);
    if (this.latest.get(series)?.id !== id) return;
    this.latest.delete(series);
    for (const other of this.runsOf(series)) {
      const latest = this.latest.get(series);
      if (latest === undefined || compareOpened(other, latest) >= 0) this.latest.set(series, other);
    }
  }

  /** Where an id stands, or would stand, among the ids in order. */
  private place(id: string): number {
    let low = 0;
    let high = this.ids.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (byId(this.ids[middle] ?? "", id) < 0) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private tasksOf(ids: ReadonlySet<string> | undefined): readonly Task[] {
    if (ids === undefined) return [];
    // Most of all the tasks are read from the order they are kept in, not sorted again.
    const ordered = ids.size * 4 > this.ids.length ? this.ids.filter((id) => ids.has(id)) : [...ids].sort(byId);
    return ordered.flatMap((id) => this.tasks.get(id) ?? []);
  }

  inState(state: TaskState): readonly Task[] {
    return this.tasksOf(this.groups.of(stateKey(state)));
  }

  ofOwner(owner: TaskOwner): readonly Task[] {
    return this.tasksOf(this.groups.of(ownerKey(owner)));
  }

  among(state: TaskState | undefined, owner: TaskOwner | undefined): readonly Task[] {
    if (state === undefined) return owner === undefined ? [...this.values()] : this.ofOwner(owner);
    if (owner === undefined) return this.inState(state);
    const inState = this.groups.of(stateKey(state));
    const owned = this.groups.of(ownerKey(owner));
    if (inState === undefined || owned === undefined) return [];
    const [fewer, other] = inState.size <= owned.size ? [inState, owned] : [owned, inState];
    return this.tasksOf(new Set([...fewer].filter((id) => other.has(id))));
  }

  runsOf(series: string): readonly Task[] {
    return this.tasksOf(this.series.of(series));
  }

  latestRun(series: string): Task | undefined {
    return this.latest.get(series);
  }

  hasWorkingRun(series: string): boolean {
    return this.working.of(series) !== undefined;
  }

  namersOf(id: string): readonly Task[] {
    return this.tasksOf(this.namers.of(id));
  }

  scheduled(): readonly Task[] {
    return this.tasksOf(this.scheduledIds);
  }

  maxCreatedOrder(): number {
    if (this.maxOrder === undefined) {
      this.maxOrder = 0;
      for (const task of this.tasks.values()) this.maxOrder = Math.max(this.maxOrder, task.createdOrder ?? 0);
    }
    return this.maxOrder;
  }

  get size(): number {
    return this.tasks.size;
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  has(id: string): boolean {
    return this.tasks.has(id);
  }

  *entries(): MapIterator<[string, Task]> {
    for (const id of [...this.ids]) {
      const task = this.tasks.get(id);
      if (task !== undefined) yield [id, task];
    }
  }

  *keys(): MapIterator<string> {
    for (const [id] of this.entries()) yield id;
  }

  *values(): MapIterator<Task> {
    for (const [, task] of this.entries()) yield task;
  }

  [Symbol.iterator](): MapIterator<[string, Task]> {
    return this.entries();
  }

  forEach(callback: (value: Task, key: string, map: ReadonlyMap<string, Task>) => void): void {
    for (const [id, task] of this.entries()) callback(task, id, this);
  }
}

/** The tasks with one of them as it is about to be stored. */
export function withTask(tasks: TaskLookup, task: Task): TaskLookup {
  return { get: (id) => (id === task.id ? task : tasks.get(id)) };
}
