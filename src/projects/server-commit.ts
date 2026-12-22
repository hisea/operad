/**
 * The commit the server makes of what an agent left in a task's work tree
 * (docs/backlog/task-kinds.md, rule 11): tracked changes and new files git does
 * not ignore, without the files exec links made.
 */

import { existsSync } from "node:fs";
import type { Store } from "../store/index.ts";
import { nextLinkToRun, usedWorkTree } from "../tasks/links.ts";
import type { Task } from "../tasks/types.ts";
import { settledInFile } from "./conflict.ts";
import { filesExecMade, untrackedFiles } from "./exec-record.ts";
import { commitWithMessage, conflictedFiles, git, gitOrThrow, headOf, mergeInProgress } from "./git.ts";
import type { Projects } from "./projects.ts";
import type { ProjectSettings } from "./settings.ts";
import { ensureWorktree, worktreePath } from "./worktree.ts";

/** How many names one git command is given, well under what a system takes as arguments. */
const NAMES_PER_COMMAND = 200;

/**
 * Commits what is left in a task's work tree on the task's branch, as whoever
 * git is set up for there. Nothing left is no commit and no error, so a server
 * that was killed after the commit does not make a second one. Throws with
 * git's own words when it cannot commit.
 */
export function commitLeftWork(
  project: Pick<Projects, "projectPath" | "ensureWorktree">,
  store: Store | undefined,
  taskId: string,
  message: string,
): void {
  const worktree = project.ensureWorktree(taskId, { fetch: false, mergeMain: false });
  if (worktree.kind !== "ready") throw new Error(worktree.message);
  const tree = worktree.path;
  // Adding a file says its conflict is settled: git refuses the commit while one is not.
  if (conflictedFiles(tree).every((file) => settledInFile(tree, file))) {
    const made = filesExecMade(store, project.projectPath, taskId);
    gitOrThrow(tree, ["add", "--update"]);
    // A name ending in a slash is a repository of its own, which is not this task's work.
    const files = untrackedFiles(tree).filter((file) => !made.has(file) && !file.endsWith("/"));
    for (let start = 0; start < files.length; start += NAMES_PER_COMMAND) {
      gitOrThrow(tree, ["--literal-pathspecs", "add", "--", ...files.slice(start, start + NAMES_PER_COMMAND)]);
    }
    if (!mergeInProgress(tree) && git(tree, ["diff", "--cached", "--quiet"]).ok) return;
  }
  const committed = commitWithMessage(tree, message);
  if (committed.ok) return;
  const lines = (committed.err || committed.out || "git failed").split("\n");
  // Git's hints are for who typed the command; the reason a person reads is one line.
  throw new Error(`git commit: ${lines.filter((line) => !line.startsWith("hint:")).join(" ")}`);
}

const UNFINISHED = "Unfinished work of ";

/**
 * Commits what a task's agent left when its round was cut off, before a newer
 * main is merged into the tree: git refuses that merge over changes in the same
 * files. Only for a link that may write, once a link has run in the tree.
 * `commit` is the one at the branch's end, also when a server made it and was
 * killed before the agent was told. `refused`: git made none, as over a conflict
 * that is not settled, and the changes are still there.
 */
export function commitUnfinishedWork(
  projectPath: string,
  settings: ProjectSettings,
  store: Store | undefined,
  task: Task,
): { readonly commit?: string | undefined; readonly refused: boolean } {
  const tree = worktreePath(projectPath, settings, task.id);
  if (nextLinkToRun(task)?.link.changes !== true || !usedWorkTree(task) || !existsSync(tree)) return { refused: false };
  const project: Pick<Projects, "projectPath" | "ensureWorktree"> = {
    projectPath,
    ensureWorktree: (taskId, options) => ensureWorktree({ projectPath, settings, taskId, ...options }),
  };
  const name = (task.title ?? task.id).replace(/\s+/g, " ");
  try {
    commitLeftWork(project, store, task.id, `${UNFINISHED}${name} (${task.id})`);
  } catch {
    return { refused: true };
  }
  const subject = git(tree, ["log", "-1", "--format=%s"]).out;
  const made = subject.startsWith(UNFINISHED) && subject.endsWith(`(${task.id})`);
  return { refused: false, ...(made ? { commit: headOf(tree) } : {}) };
}
