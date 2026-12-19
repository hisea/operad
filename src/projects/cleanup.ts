/** Safe removal of a task's own worktree. */

import { existsSync } from "node:fs";
import { branchExists, currentBranch, git, isRegistered } from "./git.ts";
import { workBranch, worktreePath, type RemoveWorktreeOptions } from "./worktree.ts";

export type RemovalResult = "removed" | "branch-failed" | "changes" | "failed" | "absent";

/** Remove only a registered, clean worktree; never discard files on failure. */
export function removeTaskWorktree(options: RemoveWorktreeOptions): RemovalResult {
  const { projectPath, settings, taskId } = options;
  const path = worktreePath(projectPath, settings, taskId);
  if (!isRegistered(projectPath, path)) return existsSync(path) ? "failed" : "absent";
  const status = git(path, ["status", "--porcelain", "--untracked-files=normal"]);
  if (!status.ok) return "failed";
  if (status.out.length > 0) return "changes";
  if (!git(projectPath, ["worktree", "remove", path]).ok) return "failed";
  if (options.branch !== false) {
    const branch = workBranch(taskId);
    if (currentBranch(projectPath) !== branch && branchExists(projectPath, branch)) {
      if (!git(projectPath, ["branch", "-d", branch]).ok) return "branch-failed";
    }
  }
  return "removed";
}

export interface CleanupFacts {
  readonly ending: "merged" | "done" | "closed";
  readonly ownsTree: boolean;
  readonly reviewOpen: boolean;
  readonly inUse: boolean;
}

export type CleanupDecision = "remove-branch" | "remove" | "wait" | "nothing";

/** Decide what can happen to an ended task's own tree. */
export function decideCleanup(facts: CleanupFacts): CleanupDecision {
  if (!facts.ownsTree) return "nothing";
  if (facts.reviewOpen || facts.inUse) return "wait";
  return facts.ending === "merged" ? "remove-branch" : "remove";
}

/** Process a pass in groups of three and report its results once. */
export async function sweepCleanup<T>(
  tasks: Iterable<T>,
  remove: (task: T) => Promise<RemovalResult | "wait" | "nothing">,
  prune: () => void,
  log: (message: string) => void,
): Promise<void> {
  let removed = 0;
  let changes = 0;
  let batch: Promise<RemovalResult | "wait" | "nothing">[] = [];
  const finishBatch = async (): Promise<void> => {
    for (const result of await Promise.all(batch)) {
      if (result === "removed" || result === "branch-failed") removed += 1;
      if (result === "changes") changes += 1;
    }
    batch = [];
  };
  for (const task of tasks) {
    batch.push(Promise.resolve().then(() => remove(task)).catch(() => "failed"));
    if (batch.length === 3) await finishBatch();
  }
  if (batch.length > 0) await finishBatch();
  prune();
  log(`removed ${removed}, kept with changes ${changes}`);
}
