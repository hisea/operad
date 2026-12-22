/**
 * The small reads and edits of one task record that every part of the tasks
 * module makes the same way. It stores nothing: `changeTask` is how a part
 * makes the record it then saves, so `updatedAt` and the last agent are kept.
 */

import { assertName } from "./rules.ts";
import type { Task, TaskFilter } from "./types.ts";
import { TaskNotFoundError } from "./errors.ts";
import type { Store } from "../store/index.ts";
import { readTask, readTasks } from "./persistence.ts";

export function requireText(value: unknown, label: string): string {
  assertName(value, label);
  return value;
}

export function oneLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isEnded(task: Task): boolean {
  return task.state === "done" || task.state === "closed";
}

export function changeTask(task: Task, now: number, changes: Partial<Task>): Task {
  return { ...task, ...changes, ...(changes.agent === undefined ? {} : { lastAgent: changes.agent }), updatedAt: now };
}

export function requireTask(store: Store, id: string): Task {
  const task = readTask(store, id);
  if (task === undefined) throw new TaskNotFoundError(id);
  return task;
}

export function listTasks(store: Store, filter: TaskFilter = {}): readonly Task[] {
  const where: Record<string, string> = {};
  if (filter.owner !== undefined) {
    where.ownerType = filter.owner.type;
    where.ownerId = filter.owner.id;
  }
  if (filter.opener !== undefined) {
    where.openerType = filter.opener.type;
    where.openerId = filter.opener.id;
  }
  if (filter.state !== undefined) where.state = filter.state;
  if (filter.queue !== undefined) where.queue = filter.queue;
  const tasks = readTasks(store, where);
  if (filter.after === undefined) return tasks;
  return tasks.filter((task) => task.rules.after.includes(filter.after ?? ""));
}
