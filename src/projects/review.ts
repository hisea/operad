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
    if (latest === undefined || candidate.createdAt >= latest.createdAt) latest = candidate;
  }
  return latest;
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
    const read = latestReview(tasks, task)?.review?.commit;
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
  }
  return tasks.accept(taskId, by, options);
}
