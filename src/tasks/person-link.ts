/**
 * A person link of a chain: the chain waits until the person approves it
 * (docs/backlog/task-kinds.md, rules 1, 6, 7 and 14). It runs nothing and holds
 * no queue place: its task is pending, in the inbox, with the link open. Pure
 * functions over a task record.
 */

import type { ChainLink } from "./chain.ts";
import { beginPersonLink, linkChainOf, taskLinks, type TaskLink } from "./links.ts";
import { personLinkApprovesMerge, personReplyReturnTarget } from "./rules.ts";
import type { Task } from "./types.ts";
import { WAITING_FOR_ACCEPTANCE, waitingForApproval } from "./waiting.ts";

/** The person link a chain stands at, whether it was opened yet or not. */
export function personLinkAt(task: Task): ChainLink | undefined {
  if (task.chainRun === undefined) return undefined;
  const link = linkChainOf(task)[task.chainRun.position];
  return link?.doer === "person" ? link : undefined;
}

/** The open record of the person link a chain waits at. */
export function openPersonLink(task: Task): TaskLink | undefined {
  if (task.state !== "pending" || personLinkAt(task) === undefined) return undefined;
  return taskLinks(task).find((link) => link.state === "open");
}

/** The chain waiting at the person link it stands at: its record opens here, unless it is open. */
export function waitForPerson(task: Task, now: number): Task {
  const kind = personLinkAt(task)?.kind;
  const waiting: Task = {
    ...task,
    state: "pending",
    step: undefined,
    reason: kind === undefined ? WAITING_FOR_ACCEPTANCE : waitingForApproval(kind),
    agent: undefined,
    agentModel: undefined,
    mergingRevision: undefined,
    updatedAt: now,
  };
  return taskLinks(task).some((link) => link.state === "open") ? waiting : beginPersonLink(waiting, now);
}

/** Whether a chain ends with a person link, whose approval is the approval to merge (rule 6). */
function endsWithPerson(task: Task): boolean {
  const chain = linkChainOf(task);
  return personLinkApprovesMerge(chain, chain.length - 1);
}

/** Whether a chain went past its end by the approval of its last person link. */
export function endsApproved(task: Task): boolean {
  return (
    task.chainRun !== undefined &&
    task.chainRun.position >= linkChainOf(task).length &&
    endsWithPerson(task)
  );
}

/**
 * Whether the approval of the person link a chain waits at opens the next link
 * and merges nothing.
 */
export function approvesNextLink(task: Task): boolean {
  return (
    openPersonLink(task) !== undefined &&
    !personLinkApprovesMerge(linkChainOf(task), task.chainRun?.position ?? -1)
  );
}

/** Whether only the person may end a chain where it stands: a person link is to come, or ends it. */
export function onlyPersonEnds(task: Task): boolean {
  if (task.chainRun === undefined) return false;
  return (
    endsWithPerson(task) ||
    linkChainOf(task).slice(task.chainRun.position).some((link) => link.doer === "person")
  );
}

/** Rule 7: the approval a chain ended with no longer holds, so its last person link is opened again. */
export function askPersonAgain(task: Task, now: number): Task {
  if (task.chainRun === undefined) return task;
  return waitForPerson(
    {
      ...task,
      accepted: false,
      acceptedBy: undefined,
      unchecked: undefined,
      chainRun: { ...task.chainRun, position: linkChainOf(task).length - 1 },
    },
    now,
  );
}

/**
 * Whether a chain stands at a person link with no agent link before it: a reply
 * has no work to return to, so the chain still waits for the person, and the
 * first agent link gets the message with the rest (rule 1).
 */
export function asksBeforeWork(task: Task): boolean {
  return (
    personLinkAt(task) !== undefined &&
    personReplyReturnTarget(linkChainOf(task), task.chainRun?.position ?? 0) === undefined
  );
}
