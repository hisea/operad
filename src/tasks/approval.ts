/**
 * What the person's approval at a person link does to its chain
 * (docs/backlog/task-kinds.md, rule 6). Pure functions over
 * a task record.
 */

import { linkPassed } from "./chain-run.ts";
import { execStartCommit } from "./exec-link.ts";
import { openPersonLink } from "./person-link.ts";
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
