/**
 * What a person link asks approval of (docs/backlog/task-kinds.md, rule 14):
 * the result before it, the commit, and the files that changed since the person
 * last approved, with those not committed yet. The approval itself names the
 * commit, so it is read here only.
 */

import { existsSync } from "node:fs";
import type { Store } from "../store/index.ts";
import { previousApproval, resultToApprove } from "../tasks/approval.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import type { Task, Tasks } from "../tasks/types.ts";
import { filesExecMade, untrackedFiles } from "./exec-record.ts";
import { baseRef, changedAgainstMain, git } from "./git.ts";
import { taskCommit } from "./review.ts";
import { resolveRemote } from "./worktree.ts";

/** What the person is asked to approve at an open person link. */
export interface ApprovalAsked {
  readonly result?: string | undefined;
  readonly commit?: string | undefined;
  /** Names only; an image is named as any other file. */
  readonly files: readonly string[];
  /** Which of `files` differ from the commit in the work tree: what it holds of them is not what is asked about. */
  readonly notCommitted: readonly string[];
}

/** The names of the files that differ in a range, as they are on disk: git quotes none of them. */
export function changedNames(folder: string, range: readonly string[]): readonly string[] {
  const listed = git(folder, ["diff", "--name-only", "--no-renames", "-z", ...range], true);
  return listed.ok ? listed.out.split("\u0000").filter((name) => name.length > 0) : [];
}

/**
 * The files a branch changed up to a commit, since an earlier commit of it or
 * since it left main. What a merge of main brought in is not the branch's.
 */
export function filesCommitted(
  projectPath: string,
  base: string,
  commit: string,
  since: string | undefined,
): readonly string[] {
  const own = changedAgainstMain(projectPath, base, commit);
  if (since === undefined) return own;
  const branch = new Set([...own, ...changedAgainstMain(projectPath, base, since)]);
  return changedNames(projectPath, [since, commit]).filter((name) => branch.has(name));
}

/** The files of a work tree that differ from its commit, without what exec links made. */
function filesNotCommitted(tree: string, made: ReadonlySet<string>): readonly string[] {
  if (!existsSync(tree)) return [];
  return [...changedNames(tree, ["HEAD"]), ...untrackedFiles(tree).filter((file) => !made.has(file))];
}

/** What a pending task asks the person to approve, or undefined when it waits for nothing. */
export function approvalAsked(
  project: {
    readonly projectPath: string;
    readonly tasks: Tasks;
    settings(): ProjectSettings;
    worktreePath(taskId: string): string;
  },
  store: Store,
  task: Task,
): ApprovalAsked | undefined {
  if (task.state !== "pending" || task.review !== undefined) return undefined;
  const { projectPath } = project;
  const result =
    task.chainRun === undefined
      ? task.result
      : resultToApprove(task, (id) => project.tasks.get(id)?.result);
  const commit = taskCommit(projectPath, task.id);
  const base = baseRef(resolveRemote(projectPath, project.settings()));
  const committed =
    commit === undefined ? [] : filesCommitted(projectPath, base, commit, previousApproval(task)?.commit);
  const left = filesNotCommitted(project.worktreePath(task.id), filesExecMade(store, projectPath, task.id));
  return {
    ...(result === undefined ? {} : { result }),
    ...(commit === undefined ? {} : { commit }),
    files: [...new Set([...committed, ...left])].sort(),
    notCommitted: [...new Set(left)].sort(),
  };
}
