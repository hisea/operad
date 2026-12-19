/**
 * What the person's approval at a person link does to its chain, and when it no
 * longer holds (docs/backlog/task-kinds.md, rules 6 and 7). Pure functions over
 * a task record.
 */

import { linkPassed } from "./chain-run.ts";
import { execStartCommit } from "./exec-link.ts";
import { linkChainOf, taskLinks, type TaskLink } from "./links.ts";
import { askPersonAgain, endsApproved, openPersonLink } from "./person-link.ts";
import type { Task } from "./types.ts";

/**
 * A commit that no link of the chain made is a new revision: what was checked
 * before says nothing about it.
 */
function withCommit(task: Task, commit: string | undefined): Task {
  const known = execStartCommit(task);
  if (commit === undefined || known === undefined || known === commit) return task;
  return { ...task, head: task.head + 1, changed: true };
}

/**
 * The person approved the link the chain waits at, on this commit: the link
 * passed, and the next one begins in the same record. After the last link the
 * chain is at its end, or done when it changed nothing.
 */
export function personApproved(task: Task, now: number, commit: string | undefined): Task {
  return openPersonLink(task) === undefined ? task : linkPassed(withCommit(task, commit), now, commit);
}

/** Whether the chain's approval to merge was given for another commit than this one. */
export function approvalIsStale(task: Task, commit: string | undefined): boolean {
  const approved = endsApproved(task) && task.accepted ? execStartCommit(task) : undefined;
  return approved !== undefined && commit !== undefined && approved !== commit;
}

/** A merge that found another commit than the approved one: the person is asked about that one. */
export function approvalWentStale(task: Task, now: number, commit: string): Task {
  return askPersonAgain(withCommit(task, commit), now);
}

/**
 * The text the person reads before they approve: the result of the nearest link
 * before that has one. A review's is in the review task, which `resultOf` reads;
 * commands and persons leave none.
 */
export function resultToApprove(
  task: Task,
  resultOf: (reviewTaskId: string) => string | undefined,
): string | undefined {
  for (const link of linkChainOf(task).slice(0, task.chainRun?.position ?? 0).reverse()) {
    if (link.doer !== "agent") continue;
    if (!link.reviews) return task.result;
    const id = taskLinks(task).findLast((item) => item.kind === link.kind)?.reviewTaskId;
    const result = id === undefined ? undefined : resultOf(id);
    if (result !== undefined) return result;
  }
  return undefined;
}

/**
 * The person's last approval in a chain that still holds, which names the commit
 * they saw. A return clears the approvals after the link it went to: that link
 * has a lower number and was entered again since. An approval whose person link
 * was opened again, as after a new commit, gave its place to the newer link.
 */
export function previousApproval(task: Task): TaskLink | undefined {
  const persons = new Set(linkChainOf(task).filter((link) => link.doer === "person").map((link) => link.kind));
  const links = taskLinks(task);
  const noLongerHolds = (approval: TaskLink): boolean =>
    links.some((link) =>
      link.number > approval.number
        ? link.kind === approval.kind
        : link.number < approval.number &&
          (link.reenteredAt?.at(-1) ?? -Infinity) >= (approval.endedAt ?? approval.startedAt),
    );
  return links.findLast(
    (link) =>
      persons.has(link.kind) && link.state === "passed" && link.commit !== undefined && !noLongerHolds(link),
  );
}
