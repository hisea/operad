/**
 * The commit the server makes of what an agent left in a task's work tree
 * (docs/backlog/task-kinds.md, rule 11): tracked changes and new files git does
 * not ignore, without the files exec links made.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store/index.ts";
import { filesExecMade, untrackedFiles } from "./exec-record.ts";
import { commitWithMessage, conflictedFiles, git, gitOrThrow, mergeInProgress } from "./git.ts";
import type { Projects } from "./projects.ts";

/** How many names one git command is given, well under what a system takes as arguments. */
const NAMES_PER_COMMAND = 200;

/** Whether a file still holds the marks git leaves where a merge met a conflict. */
function holdsConflict(tree: string, file: string): boolean {
  try {
    return /^<{7} /m.test(readFileSync(join(tree, file), "utf8"));
  } catch {
    // The file was taken away, which settles its conflict.
    return false;
  }
}

/**
 * Commits what is left in a task's work tree on the task's branch, as whoever
 * git is set up for there. Nothing left is no commit and no error, so a server
 * that was killed after the commit does not make a second one. Throws with
 * git's own words when it cannot commit.
 */
export function commitLeftWork(
  project: Pick<Projects, "projectPath" | "ensureWorktree">,
  store: Store,
  taskId: string,
  message: string,
): void {
  const worktree = project.ensureWorktree(taskId, { fetch: false, mergeMain: false });
  if (worktree.kind !== "ready") throw new Error(worktree.message);
  const tree = worktree.path;
  // Adding a file says its conflict is settled: git refuses the commit while one is not.
  if (!conflictedFiles(tree).some((file) => holdsConflict(tree, file))) {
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
