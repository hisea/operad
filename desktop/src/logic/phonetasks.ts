// What the phone's Tasks page draws from a list of tasks: one flat list of
// group headings and rows (the headings stick to the top while their rows
// scroll), made only as far as the person has read: the server answers the
// whole list at once, so the rows are taken in parts. Pure; the views draw it.
import type { Inbox, Owner, TaskSummary } from "../api/operad-api";
import { chainRows } from "./chain";
import { itemTask, workingLine } from "./phoneinbox";
import { modelTextFrom } from "./modelnames";
import { ago, filterTasks, groupByState, type TasksFilter } from "./steps";
import { taskListRows, type TaskListOptions } from "./tasks";
import { WORDS } from "./words";

/** How many rows the list takes at first, and each time the person comes near its end. */
export const PART = 40;

/** A group's heading, with how many tasks the group has (all of them, not only those shown). */
export interface HeadingEntry {
  readonly kind: "heading";
  readonly state: TaskSummary["state"];
  readonly count: number;
}

/** A task's row, by id: the view reads the task as a signal. */
export interface RowEntry {
  readonly kind: "row";
  readonly id: string;
  /** The last row of its group: no hairline under it. */
  readonly last: boolean;
}

export type TaskEntry = HeadingEntry | RowEntry;

export interface TaskEntries {
  readonly entries: readonly TaskEntry[];
  /** How many rows the filter has in all. */
  readonly total: number;
  /** The tasks of the rows, by id. */
  readonly tasks: ReadonlyMap<string, TaskSummary>;
}

/** The key of an entry, for the list to match changes by. */
export function entryKey(entry: TaskEntry): string {
  return entry.kind === "heading" ? `group:${entry.state}` : entry.id;
}

/**
 * The entries of a filter: the groups in the table's order, newest first, a heading before the rows of
 * each group; the first `shown` rows only (a group with none of them has no heading). Reviews
 * and the links of a chain are left out as on the desktop.
 */
export function taskEntries(tasks: readonly TaskSummary[], filter: TasksFilter, shown: number, options: TaskListOptions = {}): TaskEntries {
  const groups = groupByState(taskListRows(filterTasks(chainRows(tasks), filter), options));
  const entries: TaskEntry[] = [];
  const held = new Map<string, TaskSummary>();
  let room = Math.max(0, shown);
  let total = 0;
  for (const group of groups) {
    total += group.tasks.length;
    if (room === 0) continue;
    const take = group.tasks.slice(0, room);
    room -= take.length;
    entries.push({ kind: "heading", state: group.state, count: group.tasks.length });
    for (const [at, task] of take.entries()) {
      entries.push({ kind: "row", id: task.id, last: at === group.tasks.length - 1 });
      held.set(task.id, task);
    }
  }
  return { entries, total, tasks: held };
}

/** The places of the headings among the entries, for the list to hold at the top. */
export function headingIndices(entries: readonly TaskEntry[]): number[] {
  return entries.flatMap((entry, at) => (entry.kind === "heading" ? [at] : []));
}

/** How many rows to take once the person came near the end. */
export function nextShown(shown: number, total: number): number {
  return Math.min(total, shown + PART);
}

/**
 * The second line of a Tasks row: the model's short name and the state's note (the step, the reason,
 * where a chain stands); a task that is over has its model and how long ago it ended.
 */
export function rowLine(task: TaskSummary, now: number): string {
  if (task.state !== "done" && task.state !== "closed") return workingLine(task, now);
  return WORDS.joined([modelTextFrom(task), WORDS.agoLine(ago(now, task.updatedAt))].filter((part) => part !== ""));
}

/** How many items of the inbox wait on a project or a bot: the number beside its row. */
export function waitingOn(inbox: Inbox, owner: Owner): number {
  return inbox.items.filter((item) => {
    const own = itemTask(item)?.owner;
    return own !== undefined && own.type === owner.type && own.id === owner.id;
  }).length;
}
