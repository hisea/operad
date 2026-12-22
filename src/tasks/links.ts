/**
 * The link records of a task's chain: numbering, entering a link and ending
 * it. Pure functions over a task record: no I/O and no service fields.
 */

import { openingChain, type ChainLink } from "./chain.ts";
import type { ProjectSettings } from "./project-settings.ts";
import { failureReturnTarget, personReplyReturnTarget } from "./rules.ts";
import type { OpenTaskInput, Task, TaskRules, TaskStep } from "./types.ts";
import { isWaitingReason } from "./waiting.ts";
import { inReview, pendingWith } from "./task-moves.ts";

/** How a link ended. `open` is the one link that is running now. */
export type TaskLinkState =
  | "open"
  | "passed"
  | "failed"
  | "returned"
  | "stoppedByPerson"
  | "stoppedByRestart";

/** Why a link returned to an earlier link. */
export type LinkReturnCause = "failure" | "person";

/** One link a task ran, or is running: its number, kind, state and end. */
export interface TaskLink {
  readonly id: string;
  readonly number: number;
  readonly kind: string;
  readonly state: TaskLinkState;
  readonly startedAt: number;
  readonly endedAt?: number | undefined;
  readonly commit?: string | undefined;
  /** The commit an agent link first began on; a link entered again keeps it. */
  readonly startCommit?: string | undefined;
  /** The id of the review task this review link belongs to. */
  readonly reviewTaskId?: string | undefined;
  /** The task running a read-only agent link. */
  readonly taskId?: string | undefined;
  /** When the same link was entered again after a return. */
  readonly reenteredAt?: readonly number[] | undefined;
  /** How many of its runs failed before it was entered again. */
  readonly earlierFailures?: number | undefined;
  /** The link number a return went to. */
  readonly returnedTo?: number | undefined;
  readonly returnedBy?: LinkReturnCause | undefined;
}

/** The links a task has run so far, in the order they were opened. */
export function taskLinks(task: Task): readonly TaskLink[] {
  return task.links ?? [];
}

/**
 * The link the chain task's own agent runs in the task's own chat: the first
 * agent link that changes files. Every other agent link runs as a task of its
 * own; -1 says the chain has no such link, so all of them do.
 */
export function ownLinkPosition(chain: readonly ChainLink[]): number {
  return chain.findIndex((link) => link.doer === "agent" && link.changes && !link.reviews);
}

/** A chain link and whether a separate task runs it. */
interface NextLink {
  readonly link: ChainLink;
  readonly ownTask: boolean;
}

/** The next chain link and whether a separate task runs it. */
export function nextLinkToRun(task: Task): NextLink | undefined {
  const chain = linkChainOf(task);
  const work = ownLinkPosition(chain);
  if (task.chainRun !== undefined) {
    const { position } = task.chainRun;
    const current = chain[position];
    if (current === undefined) return undefined;
    return { link: current, ownTask: current.doer === "agent" && !current.reviews && position !== work };
  }
  if (work < 0) return undefined;
  for (const link of chain.slice(0, work)) {
    const last = taskLinks(task).findLast((item) => item.kind === link.kind);
    if (last?.state !== "passed") return { link, ownTask: true };
  }
  const step = task.step;
  const kind = step === "check" || step === "review" ? expectedLinkKind(task, step) : chain[work]?.kind;
  const link = chain.find((item) => item.kind === kind);
  return link === undefined ? undefined : { link, ownTask: false };
}

/** Opens a read-only link for a separate task. */
export function beginAgentLink(task: Task, kind: string, taskId: string | undefined, at: number, commit: string | undefined): Task {
  if (!hasTaskLinks(task)) return task;
  const links = taskLinks(task);
  const number = links.reduce((max, link) => Math.max(max, link.number), 0) + 1;
  return { ...task, links: [...links, { id: `${task.id}-${number}`, number, kind, state: "open", startedAt: at, ...(taskId === undefined ? {} : { taskId }), ...(commit === undefined ? {} : { commit }) }] };
}

/** Whether the next work runs in a separate task. */
export function startsWithoutPlace(task: Task): boolean {
  if (task.chainRun !== undefined) {
    // Only the task's own link takes a place in its queue: a check takes one in
    // the checks queue, and a separate link's task takes its own.
    const chain = linkChainOf(task);
    return task.chainRun.position < chain.length && task.chainRun.position !== ownLinkPosition(chain);
  }
  return hasTaskLinks(task) && nextLinkToRun(task)?.ownTask === true;
}

/** Whether a link that uses the work tree has run: a person link runs nothing and needs no tree. */
export function usedWorkTree(task: Task): boolean {
  const persons = new Set(linkChainOf(task).filter((link) => link.doer === "person").map((link) => link.kind));
  return taskLinks(task).some((link) => !persons.has(link.kind));
}

/** Whether a read-only link has already used the prepared tree. */
export function preparedReadOnly(task: Task): boolean {
  if (task.chainRun !== undefined && startsWithoutPlace(task) && usedWorkTree(task)) return true;
  return linkChainOf(task).some((item) => item.doer === "agent" && !item.changes && !item.reviews &&
    taskLinks(task).some((link) => link.kind === item.kind && link.state === "passed"));
}

/** Begin the next read-only link or the task's work link. */
export function beginNextWorkLink(task: Task, at: number): Task {
  const next = nextLinkToRun(task);
  if (task.chainRun !== undefined && next !== undefined) return beginChainLink(task, next, at);
  if (hasTaskLinks(task) && next?.ownTask === true) {
    return beginAgentLink(task, next.link.kind, undefined, at, undefined);
  }
  return beginWorkLink(task, at);
}

/**
 * Begin the agent link a chain stands at, from its queue. One that passed before
 * is here by a return and is entered again, with its number; links after it are
 * opened as new ones when the chain goes on. A separate link that failed gets a
 * new number; the task's own link keeps its number, since its chat goes on.
 */
function beginChainLink(task: Task, next: NextLink, at: number): Task {
  const links = taskLinks(task);
  const last = links.findLast((link) => link.kind === next.link.kind);
  if (last?.state === "open") return task;
  return last !== undefined && (last.state === "passed" || !next.ownTask)
    ? reenterLink(task, last, at)
    : appendLink(task, links, next.link.kind, at);
}

/** Whether a link's last run ended in failure, returned for it or not. */
export function linkFailed(link: TaskLink): boolean {
  return link.state === "failed" || (link.state === "returned" && link.returnedBy === "failure");
}

/** Moves the start of the open link's present run on by the time its round waited for a place: no agent ran then. */
export function withoutWait(task: Task, waited: number, at: number): Task {
  if (waited <= 0 || !hasTaskLinks(task)) return task;
  const later = (start: number): number => Math.max(start, Math.min(start + waited, at));
  return {
    ...task,
    links: taskLinks(task).map((link) => {
      if (link.state !== "open") return link;
      const entered = link.reenteredAt?.at(-1);
      return entered === undefined
        ? { ...link, startedAt: later(link.startedAt) }
        : { ...link, reenteredAt: [...(link.reenteredAt ?? []).slice(0, -1), later(entered)] };
    }),
  };
}

/** Opens an ended link once more: the same number, with the time it was entered again. */
function reenterLink(task: Task, existing: TaskLink, at: number): Task {
  const {
    endedAt: _endedAt,
    commit: _commit,
    returnedTo: _returnedTo,
    returnedBy: _returnedBy,
    reviewTaskId: _reviewTaskId,
    taskId: _taskId,
    ...rest
  } = existing;
  const reopened: TaskLink = {
    ...rest,
    state: "open",
    reenteredAt: [...(existing.reenteredAt ?? []), Math.max(at, existing.startedAt)],
    ...(linkFailed(existing) ? { earlierFailures: (existing.earlierFailures ?? 0) + 1 } : {}),
  };
  return {
    ...task,
    links: taskLinks(task).map((link) => (link.number === existing.number ? reopened : link)),
  };
}

/**
 * Keep the commit the task's own open link begins on. Entered again it keeps its
 * first one, unless the branch has no commits of its own (`fresh`): main may have
 * moved the branch on since, and what main brought is not the link's.
 */
export function startOwnLink(task: Task, commit: string, fresh: boolean): Task {
  if (!hasTaskLinks(task)) return task;
  const own = linkChainOf(task)[ownLinkPosition(linkChainOf(task))]?.kind;
  const open = taskLinks(task).find((link) => link.state === "open" && link.kind === own);
  if (open === undefined || open.startCommit === commit || (open.startCommit !== undefined && !fresh)) return task;
  return { ...task, links: taskLinks(task).map((link) => (link === open ? { ...link, startCommit: commit } : link)) };
}

/** Name the task running the open link and the commit it begins on. */
export function attachAgentLink(task: Task, taskId: string, commit: string): Task {
  return { ...task, links: taskLinks(task).map((link) => link.state === "open" ? { ...link, taskId, commit, startCommit: link.startCommit ?? commit } : link) };
}

/** End a read-only link and begin the next one, when another is needed. */
export function finishAgentLink(task: Task, at: number, state: "passed" | "failed" | "stoppedByPerson", commit?: string): Task {
  const ended = endOpenLink(task, at, state, { commit });
  if (state !== "passed") return ended;
  const next = nextLinkToRun(ended);
  return next?.ownTask === true ? beginAgentLink(ended, next.link.kind, undefined, at, undefined) : ended;
}

/** Only a project chain task has links; bot, review and pre-chain records do not. */
export function hasTaskLinks(task: Task): boolean {
  return task.owner.type === "project" && task.review === undefined && task.treeOf === undefined && task.chain !== undefined;
}

/** The chain used to read a task's links: its stored chain, or the default steps. */
export function linkChainOf(task: Task): readonly ChainLink[] {
  if (task.chain !== undefined && task.chain.length > 0) return task.chain;
  return [
    {
      kind: "code",
      doer: "agent",
      changes: true,
      reviews: false,
    },
    {
      kind: "check",
      doer: "exec",
      changes: false,
      reviews: false,
    },
    {
      kind: "review",
      doer: "agent",
      changes: false,
      reviews: true,
    },
  ];
}

/** The kind a link of this step has in the task's chain. */
export function expectedLinkKind(task: Task, step: "work" | "check" | "review"): string {
  const chain = linkChainOf(task);
  if (step === "work") {
    return (
      chain.find((link) => link.doer === "agent" && link.changes && !link.reviews)?.kind ??
      "code"
    );
  }
  if (step === "check") {
    const at = task.chainRun === undefined ? undefined : chain[task.chainRun.position];
    return (at?.doer === "exec" ? at : chain.find((link) => link.doer === "exec"))?.kind ?? "check";
  }
  return chain.find((link) => link.reviews)?.kind ?? "review";
}

function appendLink(
  task: Task,
  links: readonly TaskLink[],
  kind: string,
  at: number,
  extra: Pick<TaskLink, "reviewTaskId" | "commit"> = {},
): Task {
  const number = links.reduce((max, link) => Math.max(max, link.number), 0) + 1;
  const link: TaskLink = {
    id: `${task.id}-${number}`,
    number,
    kind,
    state: "open",
    startedAt: at,
    ...(extra.reviewTaskId === undefined ? {} : { reviewTaskId: extra.reviewTaskId }),
    ...(extra.commit === undefined ? {} : { commit: extra.commit }),
  };
  return { ...task, links: [...links, link] };
}

/** Starts a work link: the first one is new, a later one is the same code link entered again. */
export function beginWorkLink(task: Task, at: number): Task {
  if (!hasTaskLinks(task)) return task;
  const links = taskLinks(task);
  const kind = expectedLinkKind(task, "work");
  let index = -1;
  for (let current = links.length - 1; current >= 0; current -= 1) {
    const link = links[current];
    if (link !== undefined && link.kind === kind) {
      index = current;
      break;
    }
  }
  if (index < 0) return appendLink(task, links, kind, at);
  const existing = links[index];
  if (existing === undefined) return appendLink(task, links, kind, at);
  if (existing.state === "open") return task;
  return reenterLink(task, existing, at);
}

/** Starts a new check link. */
export function beginCheckLink(task: Task, at: number): Task {
  if (!hasTaskLinks(task)) return task;
  return appendLink(task, taskLinks(task), expectedLinkKind(task, "check"), at);
}

/** Opens the person link a chain stands at: a new link each time the chain comes to it. */
export function beginPersonLink(task: Task, at: number): Task {
  const kind = linkChainOf(task)[task.chainRun?.position ?? -1]?.kind;
  return kind === undefined ? task : appendLink(task, taskLinks(task), kind, at);
}

/** Starts a new review link, naming the review task it belongs to. */
export function beginReviewLink(
  task: Task,
  at: number,
  reviewTaskId?: string,
  commit?: string,
): Task {
  if (!hasTaskLinks(task)) return task;
  return appendLink(task, taskLinks(task), expectedLinkKind(task, "review"), at, {
    ...(reviewTaskId === undefined ? {} : { reviewTaskId }),
    ...(commit === undefined ? {} : { commit }),
  });
}

// A check ended by the person or a restart never gave a commit: it checked what the nearest work link before it ended on.
// A work link is any link of the chain that is an agent link changing files, whatever its kind.
function workCommitBefore(
  task: Task,
  links: readonly TaskLink[],
  index: number,
  state: Exclude<TaskLinkState, "open">,
): string | undefined {
  if (state !== "stoppedByPerson" && state !== "stoppedByRestart") return undefined;
  const chain = linkChainOf(task);
  const checking = links[index]?.kind;
  if (!chain.some((link) => link.kind === checking && link.doer === "exec")) return undefined;
  const work = new Set(
    chain.filter((link) => link.doer === "agent" && link.changes && !link.reviews).map((link) => link.kind),
  );
  return links.slice(0, index).findLast((link) => work.has(link.kind))?.commit;
}

export interface LinkEndDetails {
  readonly commit?: string | undefined;
  readonly returnedTo?: number | undefined;
  readonly returnedBy?: LinkReturnCause | undefined;
}

/** Ends the one open link, saying how it ended and the commit it ended on. */
export function endOpenLink(
  task: Task,
  at: number,
  state: Exclude<TaskLinkState, "open">,
  details: LinkEndDetails = {},
): Task {
  if (!hasTaskLinks(task)) return task;
  const links = taskLinks(task);
  let index = -1;
  for (let current = links.length - 1; current >= 0; current -= 1) {
    if (links[current]?.state === "open") {
      index = current;
      break;
    }
  }
  if (index < 0) return task;
  const existing = links[index];
  if (existing === undefined) return task;
  const commit = details.commit ?? existing.commit ?? workCommitBefore(task, links, index, state);
  const ended: TaskLink = {
    ...existing,
    state,
    endedAt: Math.max(at, existing.startedAt),
    ...(commit === undefined ? {} : { commit }),
    ...(details.returnedTo === undefined ? {} : { returnedTo: details.returnedTo }),
    ...(details.returnedBy === undefined ? {} : { returnedBy: details.returnedBy }),
  };
  return {
    ...task,
    links: links.map((link, current) => (current === index ? ended : link)),
  };
}

/** The link number a failure or a person's reply returns to in the task's chain. */
export function returnTargetLinkNumber(
  task: Task,
  cause: LinkReturnCause,
): number | undefined {
  const chain = linkChainOf(task);
  const step = task.step;
  if (step !== "work" && step !== "check" && step !== "review") return undefined;
  const kind = expectedLinkKind(task, step);
  const position = chain.findIndex((link) => link.kind === kind);
  if (position < 0) return undefined;
  const target =
    cause === "failure"
      ? failureReturnTarget(chain, position)
      : personReplyReturnTarget(chain, position);
  if (target === undefined) return undefined;
  const targetKind = chain[target]?.kind;
  if (targetKind === undefined) return undefined;
  let number: number | undefined;
  for (const link of taskLinks(task)) {
    if (link.kind === targetKind && (number === undefined || link.number > number)) {
      number = link.number;
    }
  }
  return number;
}

/** The open review link of a chain from `kinds` or `then`. */
function openChainReview(task: Task): TaskLink | undefined {
  if (task.chainRun === undefined || task.state !== "working" || task.step !== "review") return undefined;
  return taskLinks(task).find((link) => link.state === "open");
}

/** The chain's open review link whose review task is not opened yet. */
export function reviewLinkToOpen(task: Task): TaskLink | undefined {
  const link = openChainReview(task);
  return link?.reviewTaskId === undefined ? link : undefined;
}

/** Name the review task of the chain's open review link and the commit it reads. */
export function attachReview(task: Task, reviewTaskId: string, commit: string): Task {
  const open = reviewLinkToOpen(task);
  if (open === undefined) return task;
  return {
    ...task,
    links: taskLinks(task).map((link) => (link === open ? { ...link, reviewTaskId, commit } : link)),
  };
}

/**
 * Whether a review task is the one a chain's open review link waits for, so an
 * earlier review says nothing about it. The fixed steps take the latest review.
 */
export function waitsForReview(task: Task, reviewTaskId: string): boolean {
  const link = openChainReview(task);
  return link === undefined || link.reviewTaskId === reviewTaskId;
}

/** Whether a review task runs one of a task's review links: it has the link's id. */
export function isReviewLinkTask(task: Task, review: Task): boolean {
  return review.review?.of === task.id && taskLinks(task).some((link) => link.id === review.id);
}

/**
 * Whether a restart goes on with the open review link. A review stored before
 * reviews were opened as links has an id of its own, and its link is replaced.
 */
function keepsReviewLink(task: Task): boolean {
  const link = openChainReview(task);
  return link !== undefined && (link.reviewTaskId === undefined || link.reviewTaskId === link.id);
}

/** Whether a restart goes on with the open link: an exec link runs again from its first command. */
function keepsExecLink(task: Task): boolean {
  if (task.chainRun === undefined || task.step !== "check") return false;
  return linkChainOf(task)[task.chainRun.position]?.inWorkTree === true;
}

/** Ends the open link that was running when the server started again, and opens its next attempt. */
export function restartLinks(
  task: Task,
  at: number,
  reviewTaskId?: string,
  reviewCommit?: string,
): Task {
  if (!hasTaskLinks(task)) return task;
  if (task.state !== "working") return task;
  const step = task.step;
  if (step !== "work" && step !== "check" && step !== "review") return task;
  const ended = endOpenLink(task, at, "stoppedByRestart");
  const links = taskLinks(ended);
  return appendLink(ended, links, expectedLinkKind(ended, step), at, {
    ...(step === "review" && reviewTaskId !== undefined ? { reviewTaskId } : {}),
    ...(step === "review" && reviewCommit !== undefined ? { commit: reviewCommit } : {}),
  });
}

/** How a review link ends when its task waits for a person, from the waiting reason. */
export function reviewWaitEnd(reason: string): Exclude<TaskLinkState, "open"> {
  if (
    reason === "review is clean" ||
    isWaitingReason(reason) ||
    reason.startsWith("changes files only the person accepts") ||
    reason.startsWith("could not accept after review")
  ) {
    return "passed";
  }
  if (reason === "the review was closed") return "stoppedByPerson";
  return "failed";
}

/** Enters the link of the given step, for a service call that only has the step name. */
export function beginStepLink(
  task: Task,
  at: number,
  step: TaskStep,
  reviewTaskId?: string,
  reviewCommit?: string,
): Task {
  if (step === "work") return beginNextWorkLink(task, at);
  if (step === "check") return beginCheckLink(task, at);
  if (step === "review") return beginReviewLink(task, at, reviewTaskId, reviewCommit);
  return task;
}
/**
 * Which of two tasks was opened first, for a sort: by creation order, which the
 * computer's clock does not change. A record without one is older than every
 * record with one; two without go by time, then id.
 */
export function compareOpened(left: Task, right: Task): number {
  return (
    (left.createdOrder ?? 0) - (right.createdOrder ?? 0) ||
    left.createdAt - right.createdAt ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  );
}

/** Whether a task was opened after another, used to pick the latest review. */
export function newerTask(candidate: Task, latest: Task): boolean {
  return compareOpened(candidate, latest) > 0;
}

/** The latest automatic review task of a task. */
export function latestAutomaticReviewOf(
  tasks: Iterable<Task>,
  taskId: string,
): Task | undefined {
  let latest: Task | undefined;
  for (const candidate of tasks) {
    if (candidate.review?.of !== taskId || candidate.reviewAutomatic !== true) continue;
    if (latest === undefined || newerTask(candidate, latest)) latest = candidate;
  }
  return latest;
}

/** A task that waits for a person, with its review fields cleared. */
export function waitingForReview(task: Task, now: number, reason: string): Task {
  return pendingWith(task, now, reason);
}

/** The chain fixed at opening. A bot task and a review task have none. */
export function chainForNewTask(
  input: OpenTaskInput,
  settings: ProjectSettings | undefined,
  rules: TaskRules,
): ReturnType<typeof openingChain> | undefined {
  if (input.owner.type !== "project" || input.review !== undefined || input.treeOf !== undefined) return undefined;
  const base =
    settings ?? {
      defaultQueue: rules.queue,
      queues: {},
      checks: [...rules.checks],
    };
  return openingChain(base, input.kind, rules.queue, input.then);
}

/** The working records whose open link a server restart stops and replaces. */
export function restartedTaskLinks(
  tasks: ReadonlyMap<string, Task>,
  clock: () => number,
): readonly Task[] {
  const now = clock();
  const changed: Task[] = [];
  for (const task of tasks.values()) {
    if (!hasTaskLinks(task) || task.state !== "working") continue;
    if (task.step === "work" && startsWithoutPlace(task)) continue;
    if (task.step !== "work" && task.step !== "check" && task.step !== "review") continue;
    if (keepsReviewLink(task) || keepsExecLink(task)) continue;
    const review =
      task.step === "review" ? latestAutomaticReviewOf(tasks.values(), task.id) : undefined;
    const next = restartLinks(task, now, review?.id, review?.review?.commit);
    if (next !== task) changed.push(next);
  }
  return changed;
}

/** A pending task whose open review restores to working at the review step. */
export function beginRestoredReviewLink(
  task: Task,
  now: number,
  latest: Task | undefined,
): Task {
  return beginReviewLink(inReview(task, now), now, latest?.id, latest?.review?.commit);
}

function restoredReviewEnd(latest: Task | undefined): Exclude<TaskLinkState, "open"> {
  if (latest === undefined) return "failed";
  if (latest.state === "closed") return "stoppedByPerson";
  if (latest.state === "pending") return "failed";
  if (latest.state === "done" && latest.reviewCancelled === true) return "stoppedByPerson";
  return "failed";
}

/** A review-step task restored to pending, ending its open review link for that reason. */
export function reviewRestoredWait(
  task: Task,
  now: number,
  reason: string,
  latest: Task | undefined,
): Task {
  return endOpenLink(
    waitingForReview(task, now, reason),
    now,
    restoredReviewEnd(latest),
  );
}

/** The link changes of a reply to a working task: return, stop, or continue its open link. */
export function replyLinks(
  before: Task,
  after: Task,
  now: number,
  fromPersonOrOpener: boolean,
): Task {
  if (before.state !== "working") return after;
  if (before.step === "review") {
    const cause: LinkReturnCause = fromPersonOrOpener ? "person" : "failure";
    const target = returnTargetLinkNumber(before, cause);
    return endOpenLink(after, now, "returned", {
      returnedBy: cause,
      ...(target === undefined ? {} : { returnedTo: target }),
    });
  }
  if (before.step === "check") {
    const target = returnTargetLinkNumber(before, "person");
    const ended = endOpenLink(after, now, "returned", {
      returnedBy: "person",
      ...(target === undefined ? {} : { returnedTo: target }),
    });
    return after.step === "work" ? beginWorkLink(ended, now) : ended;
  }
  const preparing = before.step === "prepare" || before.prepareAgain === true;
  if (before.step === "work" && preparing) {
    return endOpenLink(after, now, "stoppedByPerson");
  }
  return after;
}

/** The link changes of a failed check: return to the code link, or fail and wait. */
export function linkFailedCheck(
  before: Task,
  next: Task,
  now: number,
  commit?: string,
): Task {
  // Queued is a return that waits for its place; its work link begins when it starts.
  const returning = next.state !== "pending";
  const target = returning ? returnTargetLinkNumber(before, "failure") : undefined;
  const ended = endOpenLink(next, now, returning ? "returned" : "failed", {
    ...(commit === undefined ? {} : { commit }),
    ...(returning ? { returnedBy: "failure" as const } : {}),
    ...(target === undefined ? {} : { returnedTo: target }),
  });
  if (next.state === "working" && next.step === "work") return beginWorkLink(ended, now);
  return ended;
}
