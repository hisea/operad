/**
 * A review is a task that reads another task's work (ADR 0002 D6). It records
 * the commit it was opened on, and a stale review refuses the acceptance.
 */

import { TaskStateError } from "../tasks/errors.ts";
import type { AcceptOptions, Task, TaskAcceptActor, Tasks } from "../tasks/types.ts";
import { commitOf } from "./git.ts";
import { workBranch } from "./worktree.ts";

/** The commit of a task's branch, the one a merge would take. */
export function taskCommit(projectPath: string, taskId: string): string | undefined {
  return commitOf(projectPath, `refs/heads/${workBranch(taskId)}`);
}

/** The latest review of a task that was not closed. */
export function latestReview(tasks: Tasks, task: Task): Task | undefined {
  let latest: Task | undefined;
  for (const candidate of tasks.list({ owner: task.owner })) {
    if (candidate.review?.of !== task.id || candidate.state === "closed") continue;
    if (latest === undefined || newerReview(candidate, latest)) latest = candidate;
  }
  return latest;
}

function newerReview(candidate: Task, latest: Task): boolean {
  if (candidate.createdOrder !== undefined && latest.createdOrder !== undefined) {
    return candidate.createdOrder > latest.createdOrder;
  }
  if (candidate.createdAt !== latest.createdAt) {
    return candidate.createdAt > latest.createdAt;
  }
  return candidate.createdOrder !== undefined && latest.createdOrder === undefined;
}

/** Accepts a task as done unless its latest review read an older commit. */
export function acceptProjectTask(
  tasks: Tasks,
  projectPath: string,
  taskId: string,
  by: TaskAcceptActor,
  options: AcceptOptions = {},
): Task {
  const task = tasks.get(taskId);
  if (task !== undefined) {
    const latest = latestReview(tasks, task);
    const read = latest?.review?.commit;
    if (read !== undefined) {
      const now = taskCommit(projectPath, taskId);
      if (now !== read) {
        throw new TaskStateError(
          `the latest review of task "${taskId}" read commit ${read.slice(0, 12)}, but the commit to be merged is ${
            now?.slice(0, 12) ?? "missing"
          }; open a new review or reply to the task`,
        );
      }
    }
    if (
      latest?.findings?.some(
        (finding) => finding.severity === "critical" || finding.severity === "major",
      ) === true &&
      !(by === "person" && options.pastReviewFindings === true)
    ) {
      throw new TaskStateError(
        `the latest review of task "${taskId}" has major or critical findings; reply to the task to fix them, or a person can confirm to accept past them`,
      );
    }
  }
  return tasks.accept(taskId, by, options);
}
