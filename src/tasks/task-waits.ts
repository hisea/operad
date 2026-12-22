/**
 * Why a queued task waits, in the order a person is told of it (ADR 0002 D3,
 * D7, D8): a task it comes after, its start time, the merge before it, or a
 * place in its queue. Pure functions over task records; whether a place is
 * free is `queue-places.ts`.
 */

import { mergeCheckDecides } from "./chain-run.ts";
import {
  isStartDue,
  nextStartTime,
  isRepeatingStart,
  startDueAt,
  startRuleProblem,
} from "./rules.ts";
import type { Task } from "./types.ts";

export function needsMerge(task: Task): boolean {
  return task.owner.type === "project" && task.changed !== false;
}

/** A task ready to enter the merge step without doing more work or checks. */
export function mergesOnStart(task: Task): boolean {
  return (
    task.accepted &&
    (task.checked === task.head || task.unchecked === task.head || mergeCheckDecides(task)) &&
    needsMerge(task)
  );
}

function closedAfter(task: Task, map: ReadonlyMap<string, Task>): readonly string[] {
  const closed: string[] = [];
  for (const id of task.rules.after) {
    if (map.get(id)?.state === "closed") closed.push(id);
  }
  return closed;
}

export function unwaivedClosedAfter(
  task: Task,
  map: ReadonlyMap<string, Task>,
): readonly string[] {
  return closedAfter(task, map).filter((id) => !task.waived.includes(id));
}

export function unfinishedAfter(task: Task, map: ReadonlyMap<string, Task>): readonly string[] {
  const waiting: string[] = [];
  for (const id of task.rules.after) {
    const dependency = map.get(id);
    if (dependency === undefined) {
      waiting.push(id);
      continue;
    }
    if (dependency.state === "done") continue;
    if (dependency.state === "closed" && task.waived.includes(id)) continue;
    waiting.push(id);
  }
  return waiting;
}

export function nextTemplateTime(task: Pick<Task, "rules" | "createdAt" | "repeatAfter">): number | undefined {
  return isRepeatingStart(task.rules.start) ? nextStartTime(task) : undefined;
}

export function repeatTemplateReason(
  task: Task,
  map: ReadonlyMap<string, Task>,
  skippedCount = 0,
): string {
  if (task.confirmed !== true) return "waiting for confirmation";
  if (task.paused === true) return "paused";
  const problem = startRuleProblem(task.rules.start);
  if (problem !== undefined) return `could not open repeat: ${problem}`;
  const waiting = unfinishedAfter(task, map);
  if (waiting.length > 0) return `waiting for tasks: ${waiting.join(", ")}`;
  const next = nextTemplateTime(task) ?? task.createdAt;
  if (skippedCount > 0) return `skipped ${skippedCount} times, next at ${next}`;
  return `next at ${next}`;
}

export function queuedReason(
  task: Task,
  map: ReadonlyMap<string, Task>,
  now: number,
): string {
  if (isRepeatTemplate(task)) return repeatTemplateReason(task, map);
  if (task.paused === true) return "paused";
  const waiting = unfinishedAfter(task, map);
  if (waiting.length > 0) return `waiting for tasks: ${waiting.join(", ")}`;
  if (!isStartDue(task, now)) return `starts at ${startDueAt(task) ?? now}`;
  if (mergesOnStart(task)) return "waiting to merge";
  return `waiting for a place in queue "${task.rules.queue}"`;
}

export function isRepeatTemplate(task: Task): boolean {
  return isRepeatingStart(task.rules.start) && task.seriesId === undefined;
}

export function closedReason(task: Task, closed: readonly string[]): string {
  return `after task ${closed.join(", ")} was closed`;
}

export function mergeInProgress(
  task: Task,
  map: ReadonlyMap<string, Task>,
): boolean {
  if (task.owner.type !== "project") return false;
  for (const other of map.values()) {
    if (other.id === task.id) continue;
    if (other.owner.type !== "project" || other.owner.id !== task.owner.id) continue;
    if (other.state === "working" && other.step === "merge") return true;
  }
  return false;
}
