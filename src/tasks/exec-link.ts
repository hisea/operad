/**
 * An exec link of a chain: the server runs its commands in the chain's work
 * tree, with no agent (docs/backlog/task-kinds.md, rule 12). Pure functions
 * over a task record. The project's check is an exec link too, but it runs on
 * the commit in a tree of its own, so none of this is about it.
 */

import { chainFailed, currentLink, linkPassed } from "./chain-run.ts";
import type { ChainLink } from "./chain.ts";
import { linkChainOf, taskLinks, type TaskLink } from "./links.ts";
import type { CheckRunResult, Task } from "./types.ts";

/** The exec link a chain stands at and its open record, when it runs in the work tree. */
export function workTreeLink(
  task: Task,
): { readonly link: ChainLink; readonly record: TaskLink } | undefined {
  if (task.state !== "working" || task.step !== "check") return undefined;
  const link = currentLink(task);
  const record = taskLinks(task).find((item) => item.state === "open");
  return link?.inWorkTree === true && record !== undefined ? { link, record } : undefined;
}

/**
 * Whether a chain stands at an exec link, the project's check included, whose
 * commands run or wait for a place. The person may end the chain there: the
 * link is stopped, the links after it are left out, and the merge still runs
 * the project's checks on what it merges.
 */
export function execRuns(task: Task): boolean {
  return task.chainRun !== undefined && task.state === "working" && task.step === "check";
}

/** The commit an exec link starts on: the one the link before it ended on. */
export function execStartCommit(task: Task): string | undefined {
  const before = linkChainOf(task)[(task.chainRun?.position ?? 0) - 1];
  return taskLinks(task).findLast((link) => link.kind === before?.kind)?.commit;
}

/** The line an exec link failed with, naming its kind. */
export function execFailureLine(kind: string, result: CheckRunResult): string {
  const changed = result.changedFiles ?? [];
  if (changed.length > 0) return `${kind} changed files: ${changed.slice(0, 3).join(", ")}`;
  // A command that went silent is described as the check; here it is this link.
  const reason = (result.reason ?? "no reason").replace(/^check (?=wrote nothing)/, `${kind} `);
  return `${kind} failed: ${reason}`;
}

/**
 * The link whose output a reader of the whole task gets: the last exec link,
 * running or ended. The project's check, once ended, is the task's check result.
 */
export function linkWithOutput(task: Task): TaskLink | undefined {
  const chain = linkChainOf(task);
  const execs = new Map(chain.filter((link) => link.doer === "exec").map((link) => [link.kind, link]));
  const last = taskLinks(task).findLast((link) => execs.has(link.kind));
  if (last === undefined || last.state === "open") return last;
  return execs.get(last.kind)?.inWorkTree === true ? last : undefined;
}

/**
 * The exec link whose failure a chain's `lastFailure` is, or undefined when the
 * project's check failed. The next work that passes clears `lastFailure`, so it
 * is the last link that failed or returned.
 */
export function failedExecLink(task: Task): TaskLink | undefined {
  const last = taskLinks(task).findLast(
    (link) => link.state === "failed" || (link.state === "returned" && link.returnedBy === "failure"),
  );
  const chainLink = linkChainOf(task).find((link) => link.kind === last?.kind);
  return chainLink?.inWorkTree === true ? last : undefined;
}

/**
 * How an exec link ended. It says nothing about the project's checks: a pass
 * does not let the work merge, and a failure returns as a failed check does.
 */
export function execLinkEnded(
  task: Task,
  result: CheckRunResult,
  now: number,
  limit: number,
): Task {
  const at = workTreeLink(task);
  if (at === undefined) return task;
  if (result.passed) return linkPassed(task, now, result.commit);
  const reason = execFailureLine(at.link.kind, result);
  const told: Task = { ...task, lastFailure: reason, failures: (task.failures ?? 0) + 1 };
  return chainFailed(told, { reason, commit: result.commit, sentBackBy: "check" }, now, limit);
}
