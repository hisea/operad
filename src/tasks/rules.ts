/** Validation and pure rules of a task's fields. */

import { isRecord } from "../platform/support.ts";
import type { ChainLink } from "./chain.ts";
import { assertCalendarRule, latestCalendarTime, nextCalendarTime } from "./schedule.ts";
import { TaskCycleError, TaskRuleError, UnknownAfterTaskError } from "./errors.ts";
import type { Task, TaskDoneRule, TaskOwner, TaskOwnerKind, TaskStart } from "./types.ts";

export const DEFAULT_MAX_CHECK_FAILURES = 2;

const BAD_INTERVAL = "start.everyMs must be a positive whole number";

/** Whether a value may be an interval rule's `everyMs`. */
function isInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * Why a stored start rule cannot be followed, or undefined when it can. Old
 * data may hold an interval no rule may be made with now; its task never
 * comes due.
 */
export function startRuleProblem(start: TaskStart | undefined): string | undefined {
  return start?.kind === "repeat" && !isInterval(start.everyMs) ? BAD_INTERVAL : undefined;
}

/** The one line a task waiting for a place in a full queue says. */
export function fullQueueReason(queue: string): string {
  return `queue "${queue}" is full`;
}

/** Whether a line is the reason a task waiting for a queue place shows. */
export function isFullQueueReason(reason: string | undefined): boolean {
  return reason !== undefined && /^queue ".*" is full$/.test(reason);
}

export function assertName(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TaskRuleError(`${label} must be a non-empty string`);
  }
}

/** A task's title: trimmed and not empty. */
export function normalizeTitle(value: unknown): string {
  if (typeof value !== "string") throw new TaskRuleError("title must be a non-empty string");
  const title = value.trim();
  if (title.length === 0) throw new TaskRuleError("title must be a non-empty string");
  return title;
}

export function assertOwner(value: unknown): asserts value is TaskOwner {
  if (!isRecord(value)) throw new TaskRuleError("owner must be an object");
  const type = value.type;
  if (type !== "project" && type !== "bot") {
    throw new TaskRuleError('owner.type must be "project" or "bot"');
  }
  assertName(value.id, "owner.id");
}

export function assertOwnerKind(value: unknown): asserts value is TaskOwnerKind {
  if (value !== "project" && value !== "bot") {
    throw new TaskRuleError('owner.type must be "project" or "bot"');
  }
}

export function assertOpener(value: unknown): asserts value is { type: "chat" | "session"; id: string } {
  if (!isRecord(value)) throw new TaskRuleError("opener must be an object");
  const type = value.type;
  if (type !== "chat" && type !== "session") {
    throw new TaskRuleError('opener.type must be "chat" or "session"');
  }
  assertName(value.id, "opener.id");
}

export function normalizeAfter(value: unknown, label = "after"): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TaskRuleError(`${label} must be an array of task ids`);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    assertName(item, `${label} entry`);
    if (seen.has(item)) throw new TaskRuleError(`${label} names "${item}" more than once`);
    seen.add(item);
    result.push(item);
  }
  return result;
}

export function assertChecks(value: unknown): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TaskRuleError("checks must be an array of commands");
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new TaskRuleError("every check must be a non-empty command string");
    }
    result.push(item);
  }
  return result;
}

export function assertDoneBy(value: unknown): asserts value is TaskDoneRule {
  if (value !== "checks" && value !== "accept") {
    throw new TaskRuleError('doneBy must be "checks" or "accept"');
  }
}

export function assertStart(value: unknown): asserts value is TaskStart {
  if (!isRecord(value)) throw new TaskRuleError("start must be an object");
  if (value.kind === "at") {
    if (typeof value.at !== "number" || !Number.isFinite(value.at) || value.at < 0) {
      throw new TaskRuleError("start.at must be a non-negative finite number");
    }
    return;
  }
  if (value.kind === "repeat") {
    if (!isInterval(value.everyMs)) throw new TaskRuleError(BAD_INTERVAL);
    if (
      value.from !== undefined &&
      (typeof value.from !== "number" || !Number.isFinite(value.from) || value.from < 0)
    ) {
      throw new TaskRuleError("start.from must be a non-negative finite number");
    }
    return;
  }
  if (value.kind === "calendar") {
    assertCalendarRule(value);
    return;
  }
  throw new TaskRuleError('start.kind must be "at", "repeat" or "calendar"');
}

export function assertStartOrNull(value: unknown): asserts value is TaskStart | null {
  if (value !== null) assertStart(value);
}

export function assertBoolean(value: unknown, label: string): asserts value is boolean {
  if (typeof value !== "boolean") throw new TaskRuleError(`${label} must be true or false`);
}

/** Validates that every task named in after exists. */
export function assertAfterExists(
  after: readonly string[],
  exists: (id: string) => boolean,
): void {
  for (const id of after) {
    if (!exists(id)) throw new UnknownAfterTaskError(id);
  }
}

/** Finds a cycle that adding `after` to `id` would make, if any. */
export function findCycle(
  id: string,
  after: readonly string[],
  edgesOf: (taskId: string) => readonly string[],
): readonly string[] | undefined {
  const path = findPathTo(id, after, edgesOf, new Set<string>());
  if (path === undefined) return undefined;
  return [id, ...path];
}

function findPathTo(
  target: string,
  from: readonly string[],
  edgesOf: (taskId: string) => readonly string[],
  seen: Set<string>,
): readonly string[] | undefined {
  for (const next of from) {
    if (next === target) return [next];
    if (seen.has(next)) continue;
    seen.add(next);
    const tail = findPathTo(target, edgesOf(next), edgesOf, seen);
    if (tail !== undefined) return [next, ...tail];
  }
  return undefined;
}

/** Refuses a change that would make a cycle, naming the cycle. */
export function assertNoCycle(
  id: string,
  after: readonly string[],
  edgesOf: (taskId: string) => readonly string[],
): void {
  const cycle = findCycle(id, after, edgesOf);
  if (cycle !== undefined) throw new TaskCycleError(cycle);
}

/** The time a task's start rule first becomes due, if it has one. */
export function startDueAt(
  task: Pick<Task, "rules" | "createdAt" | "repeatAfter">,
): number | undefined {
  return nextStartTime(task);
}

/** Whether a task's start time has come at `now`. */
export function isStartDue(task: Pick<Task, "rules" | "createdAt" | "repeatAfter">, now: number): boolean {
  const due = startDueAt(task);
  return due === undefined || now >= due;
}

/** The next time a repeating start rule is due strictly after `after`. */
export function nextRepeatTime(
  task: Pick<Task, "rules" | "createdAt">,
  after: number,
): number | undefined {
  const start = task.rules.start;
  if (start === undefined || start.kind === "at") return undefined;
  if (start.kind === "calendar") return nextCalendarTime(start, after);
  const base = start.from ?? task.createdAt;
  if (after < base) return base;
  const steps = Math.floor((after - base) / start.everyMs) + 1;
  const next = base + steps * start.everyMs;
  // Rounding, or an interval no rule may have now, can give back `after` itself.
  return next > after ? next : after + Math.max(1, Math.abs(after) * Number.EPSILON * 2);
}

/**
 * The next time a task's start rule makes it start, from where its last run
 * left off: the one function the scheduler fires by and the lists show. Once
 * at a time, it is that time. An interval rule gives its first time before any
 * run and the next one after `repeatAfter`; a calendar rule gives the first
 * time after `repeatAfter`, or after the task was made.
 */
export function nextStartTime(
  task: Pick<Task, "rules" | "createdAt" | "repeatAfter">,
): number | undefined {
  const start = task.rules.start;
  if (start === undefined || startRuleProblem(start) !== undefined) return undefined;
  if (start.kind === "at") return start.at;
  if (start.kind === "calendar") return nextCalendarTime(start, task.repeatAfter ?? task.createdAt);
  if (task.repeatAfter === undefined) return start.from ?? task.createdAt;
  return nextRepeatTime(task, task.repeatAfter);
}

/**
 * The latest time at or before `at` that a repeating task has come due and not
 * recorded, with how many times have, found by arithmetic for an interval.
 */
export function latestStartTime(
  task: Pick<Task, "rules" | "createdAt" | "repeatAfter">,
  at: number,
): { readonly time: number; readonly count: number } | undefined {
  const start = task.rules.start;
  const first = nextStartTime(task);
  if (start === undefined || first === undefined || first > at) return undefined;
  // A calendar rule's missed times count as one (ADR 0002 D7).
  if (start.kind === "calendar") return { time: latestCalendarTime(start, first - 1, at) ?? first, count: 1 };
  if (start.kind === "at") return { time: first, count: 1 };
  const passed = Math.floor((at - first) / start.everyMs);
  return { time: first + passed * start.everyMs, count: passed + 1 };
}

/** True for an agent link that is not a review (rule 1). */
function isAgentLink(link: ChainLink): boolean {
  return link.doer === "agent" && !link.reviews;
}

/** True for an agent link that changes files (rules 1 and 2). */
function changesFiles(link: ChainLink): boolean {
  return isAgentLink(link) && link.changes;
}

/**
 * Rule 1: an exec failure or a review's critical or major finding goes back
 * to the nearest earlier agent link that changes files; none means wait for
 * the person.
 */
export function failureReturnTarget(
  chain: readonly ChainLink[],
  position: number,
): number | undefined {
  for (let index = Math.min(position - 1, chain.length - 1); index >= 0; index -= 1) {
    const link = chain[index];
    if (link !== undefined && changesFiles(link)) return index;
  }
  return undefined;
}

/**
 * Rule 1: a person's reply at a person link goes back to the nearest earlier
 * agent link, `changes: false` included (a plan can be redone); none means
 * wait for the person.
 */
export function personReplyReturnTarget(
  chain: readonly ChainLink[],
  position: number,
): number | undefined {
  for (let index = Math.min(position - 1, chain.length - 1); index >= 0; index -= 1) {
    const link = chain[index];
    if (link !== undefined && isAgentLink(link)) return index;
  }
  return undefined;
}

/**
 * Rules 2 and 3: after a return every link after the one returned to runs
 * again; nothing runs again after the last link.
 */
export function linksRunAgainAfterReturn(
  chain: readonly ChainLink[],
  returnPosition: number | undefined,
): readonly ChainLink[] {
  if (returnPosition === undefined) return [];
  if (returnPosition < 0) return [...chain];
  return chain.slice(returnPosition + 1);
}

/**
 * Rule 6: a person link is the last link and approves the merge; otherwise
 * it approves only the next link.
 */
export function personLinkApprovesMerge(
  chain: readonly ChainLink[],
  position: number,
): boolean {
  const link = chain[position];
  return link !== undefined && link.doer === "person" && position === chain.length - 1;
}

/** Whether a start rule opens a new task each time (every interval, or by the calendar). */
export function isRepeatingStart(start: TaskStart | undefined): boolean {
  return start !== undefined && start.kind !== "at";
}
