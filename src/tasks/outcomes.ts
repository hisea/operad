/**
 * What an event decides for a task: whether it may happen, and the record it
 * makes (ADR 0002 D3 to D7). Pure functions; `tasks.ts` reads what they are
 * given, stores what they return and stops what the event ends.
 */

import type { TaskView } from "./task-index.ts";
import { chainInput, chainMayBeAccepted, checksFailedOn, mergeCheckDecides, replyReturn } from "./chain-run.ts";
import { MergeCancelledError, TaskAuthorisationError, TaskClosedError, TaskStateError } from "./errors.ts";
import { replyLinks } from "./links.ts";
import { changeTask } from "./task-record.ts";
import { doneWith, mergingOrWaiting, NO_AGENT, pendingWith, queuedAgain, withSentBack, workingAgain } from "./task-moves.ts";
import {
  closedReason,
  mergeInProgress,
  needsMerge,
  unfinishedAfter,
  unwaivedClosedAfter,
} from "./task-waits.ts";
import type {
  AcceptOptions,
  OpenTaskInput,
  ReplyOptions,
  StartDecision,
  Task,
  TaskAcceptActor,
  TaskMessage,
} from "./types.ts";
import { WAITING_FOR_ACCEPTANCE } from "./waiting.ts";

type Tasks = () => TaskView;

/**
 * What stands for a task's result when its agent said nothing. A review has
 * none: its messages are the brief and the server's, never the reviewer's
 * reply, and findings are read from a result only.
 */
export function lastMessage(task: Task): string {
  if (task.review !== undefined) return "";
  const last = task.messages[task.messages.length - 1];
  return last?.text ?? "";
}

/** A project task of the fixed steps, done by acceptance, that changed nothing: it is done with its last message and runs no check. */
export function doneUnchanged(task: Task): boolean {
  return (
    task.owner.type === "project" &&
    task.chainRun === undefined &&
    task.review === undefined &&
    task.treeOf === undefined &&
    task.rules.doneBy === "accept" &&
    task.changed === false
  );
}

/** Code changes accumulate across work rounds until they are merged. */
export function accumulatedChanged(previous: boolean | undefined, round: boolean | undefined): boolean {
  if (round === false) return previous === true;
  return true;
}

/** Whether a prepare's outcome is of the run now wanted: by its number, or else not cancelled. */
export function prepareOutcomeApplies(task: Task, run: number | undefined): boolean {
  if (run !== undefined) return run === task.prepareRun;
  return task.prepareCancelled !== true;
}

/** Refuses what needs every earlier task done, or closed and waived. */
export function assertAfterDone(task: Task, map: ReadonlyMap<string, Task>): void {
  const closed = unwaivedClosedAfter(task, map);
  if (closed.length > 0) {
    throw new TaskStateError(`task "${task.id}" cannot finish: ${closedReason(task, closed)}`);
  }
  const waiting = unfinishedAfter(task, map);
  if (waiting.length > 0) {
    throw new TaskStateError(
      `task "${task.id}" cannot finish: waiting for tasks: ${waiting.join(", ")}`,
    );
  }
}

/**
 * Refuses an acceptance that the checks or the task's rules do not allow, and
 * answers whether the checks passed; the person may confirm to go on without.
 * `stopsHere`: the person ends the chain at the link it stands at, so a chain
 * that changed nothing needs no check.
 */
export function assertMayAccept(
  task: Task,
  by: TaskAcceptActor,
  options: AcceptOptions,
  stopsHere: boolean,
): boolean {
  const { id } = task;
  if (task.unworked === true) {
    throw new TaskStateError(
      `no work has answered the latest reply to task "${id}"; reply again to have it done`,
    );
  }
  const noChecks = task.owner.type === "bot" && task.rules.checks.length === 0;
  const passed =
    noChecks ||
    (stopsHere && task.changed !== true) ||
    (chainMayBeAccepted(task) && ((task.head > 0 && task.checked === task.head) || mergeCheckDecides(task)));
  const failed = !noChecks && !passed && checksFailedOn(task);
  if (failed && by !== "person") {
    throw new TaskAuthorisationError(
      `the checks of task "${id}" failed; only a person can accept it without them`,
    );
  }
  if (!passed && !(failed && options.pastFailedChecks === true)) {
    throw new TaskStateError(
      `task "${id}" has not passed its checks on the latest work${
        failed ? "; a person can confirm to merge it without them" : ""
      }`,
    );
  }
  if (by === "opener" && !task.rules.openerAuthorised) {
    throw new TaskAuthorisationError(
      `the opener is not authorised to accept task "${id}" as done`,
    );
  }
  return passed;
}

/** Refuses to record a merge that was cancelled, is not checked or was not accepted. */
export function assertMayMerge(task: Task, revision: number | undefined): void {
  const { id } = task;
  const expected = task.mergingRevision;
  if (expected === undefined || expected !== task.head) {
    throw new MergeCancelledError(`the merge of task "${id}" was cancelled`);
  }
  if (revision !== undefined && revision !== expected) {
    throw new MergeCancelledError(
      `the merge of revision ${revision} of task "${id}" was cancelled`,
    );
  }
  if (task.checked !== task.head && task.unchecked !== task.head && !mergeCheckDecides(task)) {
    throw new TaskStateError(
      `task "${id}" cannot merge until its checks pass on revision ${task.head}`,
    );
  }
  if (!task.accepted && task.rules.doneBy !== "checks") {
    throw new TaskAuthorisationError(
      `task "${id}" has not been accepted as done`,
    );
  }
}

/**
 * An accepted task ends when it has nothing to merge; otherwise it merges, or
 * waits for the merge before it, or, when its project is not served any more
 * (`unserved`), for the project.
 */
export function doneOrMerging(accepted: Task, now: number, tasks: Tasks, unserved: string | undefined): Task {
  if (!needsMerge(accepted)) return doneWith(accepted, now, accepted.result ?? lastMessage(accepted));
  const busy = mergeInProgress(accepted, tasks());
  const next = mergingOrWaiting(accepted, now, busy);
  return busy ? { ...next, reason: unserved ?? next.reason } : next;
}

/** A task of the fixed steps whose checks passed: it goes on by itself, or waits for the person. */
export function afterCheckPassed(passed: Task, now: number, tasks: Tasks, unserved: string | undefined): Task {
  if (passed.rules.doneBy === "checks") {
    const accepted = needsMerge(passed)
      ? changeTask(passed, now, { accepted: true, acceptedBy: "itself" })
      : passed;
    return doneOrMerging(accepted, now, tasks, unserved);
  }
  return doneUnchanged(passed)
    ? doneWith(passed, now, passed.result ?? lastMessage(passed))
    : pendingWith(passed, now, WAITING_FOR_ACCEPTANCE);
}

/**
 * A task of the fixed steps whose check failed, `failed` with the failure
 * already counted and `waits` the line that says so: it waits for the person, waits for a place in its queue to
 * work again, or works again where it is.
 */
export function afterCheckFailed(
  task: Task,
  failed: Task,
  waits: string,
  now: number,
  maxFailures: number,
): { readonly kind: "wait" | "requeue" | "again"; readonly task: Task } {
  if (failed.fails >= maxFailures) {
    return { kind: "wait", task: pendingWith(failed, now, waits) };
  }
  const prepare = task.prepareAgain === true;
  // It held no place at its check, so it waits for one, as after a review.
  if (task.checkUnplaced === true) {
    const queued = queuedAgain(failed, now, prepare ? "prepare" : undefined);
    return { kind: "requeue", task: withSentBack(changeTask(queued, now, { prepareCancelled: undefined }), now, "check") };
  }
  return { kind: "again", task: withSentBack(workingAgain(failed, now, prepare), now, "check") };
}

export interface CheckPlaces {
  /** The line a queued task waits with. */
  queuedReason(task: Task): string;
  decide(task: Task): StartDecision;
  start(task: Task): Task;
}

/** Sends a pending task with its checks cleared back to where it can be checked. */
export function checkedAgainLater(
  task: Task,
  invalidated: Task,
  map: ReadonlyMap<string, Task>,
  now: number,
  note: string,
  places: CheckPlaces,
): Task {
  // Checking the older work would pass over the reply: it stays with a person.
  if (task.unworked === true && task.head > 0) return invalidated;
  const closed = unwaivedClosedAfter(task, map);
  if (closed.length > 0) {
    return changeTask(invalidated, now, {
      state: "pending",
      step: undefined,
      reason: closedReason(task, closed),
    });
  }
  const waiting = unfinishedAfter(task, map);
  if (waiting.length > 0) {
    return changeTask(invalidated, now, {
      state: "queued",
      step: task.head > 0 ? "check" : undefined,
      reason: `waiting for tasks: ${waiting.join(", ")}`,
      ...NO_AGENT,
    });
  }
  if (task.head === 0) {
    return changeTask(invalidated, now, {
      state: "queued",
      step: undefined,
      reason: places.queuedReason(task),
      ...NO_AGENT,
    });
  }
  const queued = changeTask(invalidated, now, { ...NO_AGENT, state: "queued", step: "check", reason: note });
  const decision = places.decide(queued);
  if (decision.ok) return places.start(queued);
  if (decision.blockedBy === "closed") {
    return changeTask(invalidated, now, {
      state: "pending",
      step: undefined,
      reason: decision.reason,
    });
  }
  if (decision.blockedBy === "queue") return queued;
  return changeTask(queued, now, { reason: decision.reason });
}

/**
 * What a reply does with the task. `keep` stores it and leaves what runs
 * running; `wait` also looks again at what it waits for. The others stop its
 * check or merge: `resume` works on where it is, `requeue` goes back to its
 * queue, `chain` moves its chain. `follow` opens a new task after a done one.
 */
export type ReplyMove =
  | { readonly kind: "follow" }
  | { readonly kind: "keep" | "wait" | "resume" | "requeue" | "chain"; readonly task: Task };

export function replyMove(
  task: Task,
  posted: TaskMessage,
  replied: Task,
  tasks: Tasks,
  now: number,
  options: Pick<ReplyOptions, "delivered" | "offered" | "sender">,
): ReplyMove {
  const returned = replyReturn(task, replied, now);
  if (returned !== undefined) {
    const waived = [...task.waived, ...unwaivedClosedAfter(task, tasks())];
    return { kind: "chain", task: { ...returned, waived } };
  }
  const atWork = task.state === "working" && task.step === "work";
  if (atWork && options.delivered !== true &&
    task.links?.some((link) => link.state === "open" && link.taskId !== undefined) === true) {
    return { kind: "keep", task: replied };
  }
  // A reply changes what a queued task will do; it still waits for what it waited
  // for, and it will work on the reply before any check from an older round.
  if (task.state === "queued") return { kind: "wait", task: changeTask(replied, now, { step: undefined }) };
  if (task.state === "closed") throw new TaskClosedError(`task "${task.id}" is closed; a reply cannot reopen it`);
  if (task.state === "done") return { kind: "follow" };
  const held = options.delivered === true ? { delivered: true } : options.offered === true ? { offered: true } : undefined;
  if (held !== undefined && atWork) {
    return { kind: "keep", task: { ...replied, messages: [...task.messages, { ...posted, ...held }] } };
  }
  const fromPersonOrOpener = options.sender?.type !== "server";
  const unplacedCheck = task.step === "check" && task.checkUnplaced === true;
  if (task.state === "working" && (task.step === "review" || unplacedCheck)) {
    // A review holds no place and no agent, nor does such a check: a reply returns the task to its queue.
    const step = unplacedCheck && task.prepareAgain === true ? "prepare" : undefined;
    return { kind: "requeue", task: replyLinks(task, queuedAgain(replied, now, step), now, fromPersonOrOpener) };
  }
  if (task.state === "working" && task.step === "merge") {
    // A merge holds no place: a reply stops it and returns the task to its queue.
    const queued = queuedAgain(replied, now, task.prepareAgain === true ? "prepare" : undefined);
    return { kind: "requeue", task: changeTask(queued, now, { prepareCancelled: undefined }) };
  }
  if (task.state === "working") {
    const preparing = task.step === "prepare" || task.prepareAgain === true;
    const moved = changeTask(workingAgain(replied, now, preparing), now, {
      prepareCancelled: task.step === "prepare" ? true : undefined,
    });
    return { kind: "resume", task: replyLinks(task, moved, now, true) };
  }
  // A pending task holds no place (D8): it goes back to its queue and waits for
  // one before it works on the message. It goes on without closed earlier tasks.
  const closed = unwaivedClosedAfter(task, tasks());
  const queued = queuedAgain(replied, now);
  return {
    kind: "requeue",
    task: closed.length === 0 ? queued : changeTask(queued, now, { waived: [...task.waived, ...closed] }),
  };
}

/** The task a reply to a done task opens: the same rules, after that one. */
export function followUp(task: Task, message: string, sender: ReplyOptions["sender"]): OpenTaskInput {
  return {
    owner: task.owner,
    opener: task.opener,
    message,
    ...(sender === undefined ? {} : { sender }),
    ...(task.model === undefined ? {} : { model: task.model }),
    // A trigger's task keeps the chain that lets a person in before files change.
    ...(task.opener.type === "trigger" ? chainInput(task) : {}),
    rules: {
      after: [task.id],
      queue: task.rules.queue,
      checks: task.rules.checks,
      doneBy: task.rules.doneBy,
      openerAuthorised: task.rules.openerAuthorised,
    },
  };
}
