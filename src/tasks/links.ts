/**
 * The link records of a task's chain: numbering, entering a link and ending
 * it. Pure functions over a task record: no I/O and no service fields.
 */

import type { ChainLink } from "./chain.ts";
import { failureReturnTarget, personReplyReturnTarget } from "./rules.ts";
import type { Task, TaskStep } from "./types.ts";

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
  /** The id of the review task this review link belongs to. */
  readonly reviewTaskId?: string | undefined;
  /** When the same link was entered again after a return. */
  readonly reenteredAt?: readonly number[] | undefined;
  /** The link number a return went to. */
  readonly returnedTo?: number | undefined;
  readonly returnedBy?: LinkReturnCause | undefined;
}

/** The links a task has run so far, in the order they were opened. */
export function taskLinks(task: Task): readonly TaskLink[] {
  return task.links ?? [];
}

/** Only a project chain task has links; bot, review and pre-chain records do not. */
export function hasTaskLinks(task: Task): boolean {
  return task.owner.type === "project" && task.review === undefined && task.chain !== undefined;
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
    return chain.find((link) => link.doer === "exec")?.kind ?? "check";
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
  const {
    endedAt: _endedAt,
    commit: _commit,
    returnedTo: _returnedTo,
    returnedBy: _returnedBy,
    reviewTaskId: _reviewTaskId,
    ...rest
  } = existing;
  const reopenedAt = Math.max(at, existing.startedAt);
  const reopened: TaskLink = {
    ...rest,
    state: "open",
    reenteredAt: [...(existing.reenteredAt ?? []), reopenedAt],
  };
  return {
    ...task,
    links: links.map((link, current) => (current === index ? reopened : link)),
  };
}

/** Starts a new check link. */
export function beginCheckLink(task: Task, at: number): Task {
  if (!hasTaskLinks(task)) return task;
  return appendLink(task, taskLinks(task), expectedLinkKind(task, "check"), at);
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
  const commit = details.commit ?? existing.commit;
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
    reason === "waiting for acceptance" ||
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
  if (step === "work") return beginWorkLink(task, at);
  if (step === "check") return beginCheckLink(task, at);
  if (step === "review") return beginReviewLink(task, at, reviewTaskId, reviewCommit);
  return task;
}
