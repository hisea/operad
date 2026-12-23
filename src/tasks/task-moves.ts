/**
 * The changes of a task's state that more than one event makes: each is one
 * function from the task to the new task, so every event that makes it stores
 * the same fields (ADR 0002 D3). Pure, and nothing here is saved: the caller
 * adds what is its own, such as the failure or the link's end, and stores all
 * of it in one write. A change that one event makes stays with that event.
 */

import type { Task } from "./types.ts";

/** The task after an automatic check or review sent it back to work. */
export function withSentBack(task: Task, at: number, by: "check" | "review"): Task {
  return { ...task, sentBack: [...(task.sentBack ?? []), { at, by }] };
}

/** What a task has only while it works: its agent, the model that runs, and whether its check holds no place. */
export const NO_AGENT = { agent: undefined, agentModel: undefined, checkUnplaced: undefined } as const;

/** Waits for the person, with the line that says why; it holds no agent. */
export function pendingWith(task: Task, now: number, reason: string): Task {
  return {
    ...task,
    state: "pending",
    step: undefined,
    reason,
    ...NO_AGENT,
    mergingRevision: undefined,
    updatedAt: now,
  };
}

/**
 * Back in its queue to work again: after a reply, a merge that failed, or a
 * failed check that held no place. The caller sets the line it waits with afterwards.
 */
export function queuedAgain(task: Task, now: number, step?: "prepare"): Task {
  return {
    ...task,
    state: "queued",
    step,
    reason: undefined,
    ...NO_AGENT,
    mergingRevision: undefined,
    updatedAt: now,
  };
}

/** Back to work with the place and agent it has, preparing its worktree first when it has to. */
export function workingAgain(task: Task, now: number, preparing: boolean): Task {
  return {
    ...task,
    state: "working",
    step: preparing ? "prepare" : "work",
    reason: undefined,
    mergingRevision: undefined,
    ...(preparing ? { prepareRun: task.prepareRun + 1, prepareCancelled: undefined } : {}),
    updatedAt: now,
  };
}

/** At its review step, which holds no place and no agent. */
export function inReview(task: Task, now: number): Task {
  return {
    ...task,
    state: "working",
    step: "review",
    reason: undefined,
    ...NO_AGENT,
    mergingRevision: undefined,
    updatedAt: now,
  };
}

/** Accepted, with something to merge: it merges now, or waits while another task of its project does. */
export function mergingOrWaiting(task: Task, now: number, busy: boolean): Task {
  return {
    ...task,
    state: busy ? "queued" : "working",
    step: busy ? undefined : "merge",
    reason: busy ? "waiting to merge" : undefined,
    ...NO_AGENT,
    mergingRevision: busy ? undefined : task.head,
    updatedAt: now,
  };
}

/** Done, with its result when this is what gives it one. */
export function doneWith(task: Task, now: number, result?: string): Task {
  return {
    ...task,
    state: "done",
    step: undefined,
    reason: undefined,
    ...(result === undefined ? {} : { result }),
    ...NO_AGENT,
    mergingRevision: undefined,
    updatedAt: now,
  };
}

/** What the checks said of its work, and an acceptance that rested on it, no longer hold. */
export function uncheckedAgain(task: Task, now: number): Task {
  return {
    ...task,
    checked: -1,
    fails: 0,
    lastFailure: undefined,
    accepted: false,
    acceptedBy: undefined,
    unchecked: undefined,
    failedRevision: undefined,
    mergingRevision: undefined,
    updatedAt: now,
  };
}
