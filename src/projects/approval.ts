/**
 * What a person link asks approval of (docs/backlog/task-kinds.md, rule 14):
 * the result before it, the commit, and the files that changed since the person
 * last approved. The approval itself names the commit, so it is read here only.
 */

import { previousApproval, resultToApprove } from "../tasks/approval.ts";
import { openPersonLink } from "../tasks/person-link.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import type { Task, Tasks } from "../tasks/types.ts";
import { baseRef, git } from "./git.ts";
import { taskCommit } from "./review.ts";
import { resolveRemote } from "./worktree.ts";

/** What the person is asked to approve at an open person link. */
export interface ApprovalAsked {
  readonly result?: string | undefined;
  readonly commit?: string | undefined;
  /** Names only; an image is named as any other file. */
  readonly files: readonly string[];
}

/** The names of the files that differ in a range, as they are on disk: git quotes none of them. */
function changedNames(projectPath: string, range: readonly string[]): readonly string[] {
  const listed = git(projectPath, ["diff", "--name-only", "--no-renames", "-z", ...range], true);
  return listed.ok ? listed.out.split("\u0000").filter((name) => name.length > 0) : [];
}

/**
 * The files a branch changed up to a commit, since an earlier commit of it or
 * since it left main. What a merge of main brought in is not the branch's.
 */
function filesChanged(
  projectPath: string,
  base: string,
  commit: string,
  since: string | undefined,
): readonly string[] {
  const own = changedNames(projectPath, [`${base}...${commit}`]);
  if (since === undefined) return [...own].sort();
  const branch = new Set([...own, ...changedNames(projectPath, [`${base}...${since}`])]);
  return changedNames(projectPath, [since, commit]).filter((name) => branch.has(name)).sort();
}

/** What the open person link of a task asks approval of, or undefined when none is open. */
export function approvalAsked(
  project: { readonly projectPath: string; readonly tasks: Tasks; settings(): ProjectSettings },
  task: Task,
): ApprovalAsked | undefined {
  if (openPersonLink(task) === undefined) return undefined;
  const { projectPath } = project;
  const result = resultToApprove(task, (id) => project.tasks.get(id)?.result);
  const commit = taskCommit(projectPath, task.id);
  const base = baseRef(resolveRemote(projectPath, project.settings()));
  return {
    ...(result === undefined ? {} : { result }),
    ...(commit === undefined ? {} : { commit }),
    files: commit === undefined ? [] : filesChanged(projectPath, base, commit, previousApproval(task)?.commit),
  };
}
