/**
 * A review is a task that reads another task's work (ADR 0002 D6). It records
 * the commit it was opened on, and a stale review refuses the acceptance.
 */

import { TaskStateError } from "../tasks/errors.ts";
import {
  fileMatchesAcceptByPerson,
  loadProjectSettingsSync,
  type ProjectSettings,
  type ResolvedProjectSettings,
} from "../tasks/project-settings.ts";
import type { AcceptOptions, Task, TaskAcceptActor, Tasks } from "../tasks/types.ts";
import { baseRef, commitOf, git } from "./git.ts";
import { resolveRemote, workBranch } from "./worktree.ts";

/** The commit of a task's branch, the one a merge would take. */
export function taskCommit(projectPath: string, taskId: string): string | undefined {
  return commitOf(projectPath, `refs/heads/${workBranch(taskId)}`);
}

/** The merge base with main and the commit of a task's branch. */
export interface TaskReviewRange {
  readonly base: string;
  readonly commit: string;
}

/** What a task's review range is, or why it has none. */
export type TaskReviewRangeResult =
  | { readonly kind: "ready"; readonly range: TaskReviewRange }
  | { readonly kind: "no-commit" }
  | { readonly kind: "no-merge-base"; readonly detail: string };

/** Where a task left main and the commit to review, or why it has none. */
export function taskReviewRange(
  projectPath: string,
  settings: ProjectSettings,
  taskId: string,
): TaskReviewRangeResult {
  const commit = taskCommit(projectPath, taskId);
  if (commit === undefined) return { kind: "no-commit" };
  const main = baseRef(resolveRemote(projectPath, settings));
  const base = git(projectPath, ["merge-base", main, commit]);
  if (!base.ok || base.out.length === 0) {
    const detail =
      (base.err || base.out || "git merge-base printed nothing")
        .split(/\r?\n/, 1)[0]
        ?.trim() || "git merge-base failed";
    return { kind: "no-merge-base", detail };
  }
  return { kind: "ready", range: { base: base.out, commit } };
}

/** The line a review reads that names its whole range and, later, the previous read. */
export function reviewRangeText(
  range: TaskReviewRange,
  previous?: string | undefined,
): string {
  const lines = [
    `The whole change to review is from the merge base ${range.base} with the main branch to commit ${range.commit}.`,
    `Read it with \`git diff ${range.base}...${range.commit}\` and \`git log ${range.base}..${range.commit}\`.`,
    "A later commit that only adds tests or mutation rows does not stand for the work before it.",
  ];
  if (previous !== undefined) {
    lines.push(
      `The previous review read commit ${previous}. See what changed since with \`git diff ${previous}..${range.commit}\` and \`git log ${previous}..${range.commit}\`, but review the whole change above.`,
    );
  }
  return lines.join("\n");
}

/** The files a task changed since it left main, sorted. */
export function taskChangedFiles(
  projectPath: string,
  settings: ProjectSettings,
  taskId: string,
): readonly string[] {
  const commit = taskCommit(projectPath, taskId);
  if (commit === undefined) return [];
  const base = baseRef(resolveRemote(projectPath, settings));
  const result = git(projectPath, [
    "diff",
    "--name-only",
    "--no-renames",
    `${base}...${commit}`,
  ]);
  if (!result.ok || result.out.length === 0) return [];
  return [...new Set(
    result.out
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  )].sort();
}

/** The changed files that match the project's acceptByPerson globs. */
export function filesOnlyPersonAccepts(
  settings: Pick<ResolvedProjectSettings, "acceptByPerson">,
  files: readonly string[],
): readonly string[] {
  const patterns = settings.acceptByPerson ?? [];
  if (patterns.length === 0) return [];
  return files.filter((file) => fileMatchesAcceptByPerson(patterns, file));
}

/** The latest review of a task that was not closed. */
export function latestReview(tasks: Tasks, task: Task): Task | undefined {
  return newestReviewWhere(tasks, task, true);
}

/** The newest review of a task, including a closed one. */
export function newestReview(tasks: Tasks, task: Task): Task | undefined {
  return newestReviewWhere(tasks, task, false);
}

function newestReviewWhere(tasks: Tasks, task: Task, skipClosed: boolean): Task | undefined {
  let latest: Task | undefined;
  for (const candidate of tasks.list({ owner: task.owner })) {
    if (candidate.review?.of !== task.id) continue;
    if (skipClosed && candidate.state === "closed") continue;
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
    const settings = loadProjectSettingsSync(projectPath);
    const listed = filesOnlyPersonAccepts(
      settings,
      taskChangedFiles(projectPath, settings, taskId),
    ).slice(0, 3);
    if (listed.length > 0 && by === "opener") {
      throw new TaskStateError(
        `task "${taskId}" changes files only the person accepts: ${listed.join(", ")}; only the person may accept it, or its opener may relay the person's decision with relayed: true`,
      );
    }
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
