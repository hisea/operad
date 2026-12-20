/**
 * How a task's chain moves: what follows a link that passed, where a failure or
 * a reply returns to, the one limit of automatic returns, and what the chain's
 * end needs before it merges (docs/backlog/task-kinds.md, rules 1 to 9). Pure
 * functions over a task record; a task without `chainRun` keeps the fixed steps.
 */

import type { ChainLink } from "./chain.ts";
import { TaskStateError } from "./errors.ts";
import {
  beginAgentLink,
  beginCheckLink,
  beginReviewLink,
  endOpenLink,
  linkChainOf,
  ownLinkPosition,
  taskLinks,
  usedWorkTree,
  type LinkReturnCause,
} from "./links.ts";
import {
  askPersonAgain,
  asksBeforeWork,
  endsApproved,
  openPersonLink,
  waitForPerson,
} from "./person-link.ts";
import type { ProjectSettings } from "./project-settings.ts";
import { failureReturnTarget, personReplyReturnTarget } from "./rules.ts";
import type { ChainRun, OpenTaskInput, Task, WorkResult } from "./types.ts";

/** The reason a task shows while its chain's end is decided. */
const WAITING = "waiting for acceptance";

const NO_PLACE = { agent: undefined, mergingRevision: undefined } as const;

function isAgent(link: ChainLink | undefined): boolean {
  return link?.doer === "agent" && !link.reviews;
}

/** Whether a link is the project's check: the exec link that does not run in the work tree. */
export function isProjectCheck(link: ChainLink): boolean {
  return link.doer === "exec" && link.inWorkTree !== true;
}

/** A new task's place in its chain, when its chain comes from `kinds` or `then`. */
export function openingChainRun(
  input: OpenTaskInput,
  settings: ProjectSettings | undefined,
): ChainRun | undefined {
  if (settings?.kinds === undefined && input.then === undefined) return undefined;
  return { position: 0, rounds: 0, news: 1 };
}

/** The link a chain stands at, or undefined at its end. */
export function currentLink(task: Task): ChainLink | undefined {
  return task.chainRun === undefined ? undefined : linkChainOf(task)[task.chainRun.position];
}

/** Whether every link of the chain has run. */
export function atChainEnd(task: Task): boolean {
  return task.chainRun !== undefined && task.chainRun.position >= linkChainOf(task).length;
}

/** Whether a separate link's task may write and commit in its chain's work tree. */
export function linkTaskMayChange(chainTask: Task | undefined, linkTaskId: string): boolean {
  if (chainTask === undefined) return false;
  const record = taskLinks(chainTask).find(
    (link) => link.id === linkTaskId || link.taskId === linkTaskId,
  );
  return linkChainOf(chainTask).some(
    (link) => link.kind === record?.kind && isAgent(link) && link.changes,
  );
}

/** How many failures one chain may have before it waits for the person. */
export function returnLimit(settings: ProjectSettings | undefined, fallback: number): number {
  return settings?.review?.rounds ?? fallback;
}

/**
 * Whether the check of the merged content is what proves this work: the chain
 * has not checked its latest commits, and no check failed on them. The merge
 * runs the task's checks on the merged content in every case.
 */
export function mergeCheckDecides(task: Task): boolean {
  return (
    task.chainRun !== undefined &&
    task.head > 0 &&
    task.checked !== task.head &&
    task.failedRevision !== task.head
  );
}

/** Whether the checks failed on the task's latest commits: they stay failed while the task waits for a person and after it is closed. */
export function checksFailedOn(task: Task): boolean {
  return task.head > 0 && task.failedRevision === task.head;
}

/** Whether a chain's work may be accepted where it stands: not before its agent link ended well. */
export function chainMayBeAccepted(task: Task): boolean {
  return task.chainRun === undefined || !isAgent(currentLink(task));
}

/** Whether a chain has a review link. */
export function hasReviewLink(task: Task): boolean {
  return linkChainOf(task).some((link) => link.reviews);
}

/** Whether the chain's end merges with nobody accepting it: its done rule, or a clean review in a project that has reviews. */
export function endsByItself(task: Task, settings: ProjectSettings): boolean {
  if (task.rules.doneBy === "checks") return true;
  return hasReviewLink(task) && settings.review !== undefined;
}

/** The chain in review at the review link it stands at; the runner opens the review's own task. */
function enterReview(task: Task, now: number): Task {
  return beginReviewLink(
    {
      ...task,
      ...NO_PLACE,
      state: "working",
      step: "review",
      reason: undefined,
      agentModel: undefined,
      updatedAt: now,
    },
    now,
  );
}

/**
 * A waiting chain back at its review, for a review asked for by hand: a new
 * link. Undefined when the chain has no review or has not come to it.
 */
export function reviewAgain(task: Task, now: number): Task | undefined {
  const run = task.chainRun;
  if (run === undefined || task.state !== "pending" || task.changed !== true) return undefined;
  const position = linkChainOf(task).findIndex((link) => link.reviews);
  if (position < 0 || run.position < position) return undefined;
  const left = endOpenLink(task, now, "stoppedByPerson");
  return enterReview({ ...left, chainRun: { ...run, position } }, now);
}

/** The chain moved to the link after the one that passed, in the same record. */
function goOn(task: Task, run: ChainRun, now: number): Task {
  const chain = linkChainOf(task);
  const next = run.position + 1;
  // With nothing changed, no agent left to change it, no exec link of the chain's
  // own left to run and no person to ask, nothing is left to check, review or merge.
  const works = (link: ChainLink): boolean =>
    isAgent(link) || link.inWorkTree === true || link.doer === "person";
  const position = task.changed !== true && !chain.slice(next).some(works) ? chain.length : next;
  // A person link is given no messages: those that came before its end are for the link after it.
  const news = chain[run.position]?.doer === "person" ? run.news : task.messages.length;
  const moved: Task = {
    ...task,
    ...NO_PLACE,
    reason: undefined,
    chainRun: { position, rounds: run.rounds, news },
    updatedAt: now,
  };
  const link = chain[position];
  if (link === undefined && moved.changed !== true) {
    return { ...moved, state: "done", step: undefined, changed: false, result: moved.result ?? "" };
  }
  if (link === undefined) return { ...moved, state: "pending", step: undefined, reason: WAITING };
  if (link.doer === "person") return waitForPerson(moved, now);
  if (link.reviews) return enterReview(moved, now);
  if (link.doer === "exec") {
    return beginCheckLink({ ...moved, state: "working", step: "check" }, now);
  }
  // The first link after person links that began the chain has no work tree yet.
  if (position === ownLinkPosition(chain) || !usedWorkTree(moved)) {
    return { ...moved, state: "queued", step: undefined };
  }
  return beginAgentLink(
    { ...moved, state: "working", step: "work", agentModel: undefined },
    link.kind,
    undefined,
    now,
    undefined,
  );
}

/** A check or a review link passed: its record ends and the chain goes on. */
export function linkPassed(task: Task, now: number, commit?: string): Task {
  if (task.chainRun === undefined) return task;
  return goOn(endOpenLink(task, now, "passed", { commit }), task.chainRun, now);
}

/** An agent link passed. One that may change files makes a new revision, so older checks are stale. */
export function agentLinkPassed(task: Task, now: number, work: WorkResult): Task {
  const changes = currentLink(task)?.changes === true;
  return linkPassed(
    {
      ...task,
      unworked: undefined,
      result: work.result ?? task.result,
      ...(changes
        ? { head: task.head + 1, changed: work.changed ?? true, lastFailure: undefined }
        : {}),
    },
    now,
    work.commit,
  );
}

/** The task in its queue for the link it returns to; earlier approvals no longer hold (rule 7). */
function goBack(
  task: Task,
  run: ChainRun,
  cause: LinkReturnCause,
  now: number,
): Task {
  const kind = linkChainOf(task)[run.position]?.kind;
  const returnedTo = taskLinks(task).findLast((link) => link.kind === kind)?.number;
  return {
    ...endOpenLink(task, now, "returned", { returnedBy: cause, returnedTo }),
    ...NO_PLACE,
    state: "queued",
    step: undefined,
    reason: undefined,
    accepted: false,
    acceptedBy: undefined,
    unchecked: undefined,
    unworked: true,
    chainRun: run,
    updatedAt: now,
  };
}

/** What went wrong at the link a chain stands at, or at its merge. */
export interface ChainFailure {
  /** What the link it returns to is told, when the task itself does not hold it. */
  readonly text?: string | undefined;
  /** The line the task waits with when it does not return. */
  readonly reason: string;
  readonly commit?: string | undefined;
}

/**
 * Rules 1 to 4: a failed check, a review with a critical or major finding, a
 * failed check of the merged content and a merge conflict return to the nearest
 * earlier agent link that changes files and count one round; with no such link,
 * or with the limit used up, the chain waits for the person.
 */
export function chainFailed(
  task: Task,
  failure: ChainFailure,
  now: number,
  limit: number,
): Task {
  const run = task.chainRun;
  if (run === undefined) return task;
  const chain = linkChainOf(task);
  // Done may start the merge before the chain's end: the link it stood at counts too.
  const from = task.step === "merge" ? run.position + 1 : run.position;
  const target = failureReturnTarget(chain, from);
  const rounds = run.rounds + 1;
  // Another task's link gets the text, so the task's own agent is not told again.
  const separate = target !== undefined && target !== ownLinkPosition(chain);
  const told: Task =
    failure.text === undefined
      ? task
      : {
          ...task,
          messages: [
            ...task.messages,
            {
              text: failure.text,
              time: now,
              sender: { type: "server" },
              ...(separate ? { delivered: true } : {}),
            },
          ],
        };
  if (target === undefined || rounds >= limit) {
    return {
      ...endOpenLink(told, now, "failed", { commit: failure.commit }),
      ...NO_PLACE,
      state: "pending",
      step: undefined,
      reason: failure.reason,
      accepted: false,
      acceptedBy: undefined,
      unchecked: undefined,
      chainRun: { ...run, rounds },
      updatedAt: now,
    };
  }
  return goBack(told, { position: target, rounds, news: run.news }, "failure", now);
}

/**
 * Rule 1 for a reply: the agent link the chain stands at, or else the nearest
 * agent link before it, read-only ones included. Undefined when the reply only
 * adds a message: the link is queued, or its agent runs. A chain that asks the
 * person before any work goes on asking.
 */
export function replyReturn(before: Task, after: Task, now: number): Task | undefined {
  const run = before.chainRun;
  if (run === undefined) return undefined;
  if (before.state === "done" || before.state === "closed") return undefined;
  if (before.state === "queued" && !before.accepted) return undefined;
  if (before.state === "working" && (before.step === "prepare" || before.step === "work")) {
    return undefined;
  }
  if (asksBeforeWork(before) && openPersonLink(before) !== undefined) return waitForPerson(after, now);
  const chain = linkChainOf(before);
  const position = isAgent(chain[run.position])
    ? run.position
    : personReplyReturnTarget(chain, run.position);
  if (position === undefined) return undefined;
  return goBack(after, { position, rounds: 0, news: run.news }, "person", now);
}

/** A reply starts the count of automatic returns again (rule 4); a queued chain's reply does not. */
export function replyChanges(task: Task, fromPersonOrOpener: boolean): Partial<Task> {
  if (task.chainRun === undefined) return {};
  return {
    result: task.result,
    // No work answers it before the person is asked, so it does not hold the approval.
    ...(asksBeforeWork(task) ? { unworked: undefined } : {}),
    ...(fromPersonOrOpener && task.state !== "queued"
      ? { chainRun: { ...task.chainRun, rounds: 0 } }
      : {}),
  };
}

/**
 * A chain put back at its project's check, for running the checks again; a person
 * link it waited at ends and is reached again. Undefined when the chain has no check
 * or has not come to it.
 */
export function atCheckAgain(task: Task): Task | undefined {
  const run = task.chainRun;
  if (run === undefined) return task;
  const position = linkChainOf(task).findIndex(isProjectCheck);
  if (position < 0 || run.position < position) return undefined;
  const left =
    openPersonLink(task) === undefined ? task : endOpenLink(task, task.updatedAt, "stoppedByPerson");
  return { ...left, chainRun: { ...run, position } };
}

/** A chain with no check of its own whose checks changed: a merge that started is decided anew. */
export function withoutCheck(task: Task, wasAccepted: boolean, now: number): Task {
  if (!wasAccepted) return task;
  if (endsApproved(task)) return askPersonAgain(task, now);
  if (currentLink(task)?.reviews === true) return enterReview(task, now);
  return { ...task, state: "pending", step: undefined, reason: WAITING, updatedAt: now };
}

/** The text a separate link's task gets: the first message and the last result, or only what is new. */
export function linkTaskText(
  task: Task,
  entry: {
    readonly again: boolean;
    readonly commit: string;
    readonly failure?: string | undefined;
  },
): string {
  const news = task.messages
    .slice(Math.max(1, task.chainRun?.news ?? task.messages.length))
    .filter((message) => message.note !== true)
    .map((message) => message.text);
  const parts = entry.again
    ? [...news, entry.failure]
    : [task.openerText ?? task.messages[0]?.text, task.result, ...news, entry.failure];
  return [...parts, `Commit: ${entry.commit}`]
    .filter((part) => part !== undefined && part.length > 0)
    .join("\n\n");
}

/** The kinds a repeating task's runs open with: the template's own chain. */
export function chainInput(template: Task): Pick<OpenTaskInput, "kind" | "then"> {
  if (template.chainRun === undefined) return {};
  const [kind, ...then] = linkChainOf(template).map((link) => link.kind);
  return { kind, then };
}

/** An ended link task in its queue again with one more message, so its chat goes on. */
export function linkTaskAgain(task: Task, text: string, now: number): Task {
  if (task.treeOf === undefined || task.state !== "done") {
    throw new TaskStateError(`task "${task.id}" is ${task.state}, not done`);
  }
  return {
    ...task,
    state: "queued",
    messages: [...task.messages, { text, time: now, sender: { type: "server" } }],
    unworked: true,
    accepted: false,
    acceptedBy: undefined,
    result: undefined,
    updatedAt: now,
  };
}
