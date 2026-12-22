/**
 * The small reads and edits of one task record that every part of the tasks
 * module makes the same way. It stores nothing: `changeTask` is how a part
 * makes the record it then saves, so `updatedAt` and the last agent are kept.
 */

import { assertName } from "./rules.ts";
import type { Task } from "./types.ts";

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
