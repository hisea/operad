/** Safe removal of a task's own worktree. */

import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { canonicalPath } from "../platform/support.ts";
import { Database } from "bun:sqlite";
import { homePaths } from "../platform/home-paths.ts";
import { baseRef, branchExists, currentBranch, git, isAncestor, isRegistered } from "./git.ts";
import { filesExecMade, removeFilesExecMade, uncommittedStatus } from "./exec-record.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import { resolveRemote, workBranch, worktreePath, } from "./worktree.ts";

export type RemovalResult = "removed" | "branch-failed" | "changes" | "failed" | "absent";

export interface TaskRemovalOptions {
  readonly projectPath: string;
  readonly settings: ProjectSettings;
  readonly taskId: string;
  /** False keeps the task's local and remote branch. */
  readonly branch?: boolean | undefined;
  /** Called with the reason when a branch deletion was refused and the branch stays. */
  readonly refused?: ((reason: string) => void) | undefined;
  /** Untracked files the task's exec links made: they go with the tree. */
  readonly madeByExec?: ReadonlySet<string> | undefined;
}

/** Delete a task's branch only when its tip is in the main branch; false when it was kept. */
function deleteMergedBranch(options: TaskRemovalOptions): boolean {
  const { projectPath, taskId } = options;
  const settings = resolveRemote(projectPath, options.settings);
  const branch = workBranch(taskId);
  const local = branchExists(projectPath, branch);
  const remote = settings.remote;
  const remoteExists = remote !== undefined && branchExists(projectPath, branch, remote);
  if (currentBranch(projectPath) === branch || (!local && !remoteExists)) return true;
  const tip = local ? `refs/heads/${branch}` : `refs/remotes/${remote}/${branch}`;
  const mains = [`refs/heads/${settings.mainBranch}`, baseRef(settings)].filter(
    (ref) => git(projectPath, ["show-ref", "--verify", "--quiet", ref]).ok,
  );
  if (!mains.some((main) => isAncestor(projectPath, tip, main))) {
    options.refused?.(`not merged into ${settings.mainBranch}`);
    return false;
  }
  if (local) {
    const deleted = git(projectPath, ["branch", "-D", branch]);
    if (!deleted.ok) {
      options.refused?.(deleted.err || deleted.out || "git failed");
      return false;
    }
  }
  if (remote !== undefined && remoteExists) {
    const pushed = git(projectPath, ["push", remote, "--delete", branch], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    if (!pushed.ok) {
      options.refused?.(pushed.err || pushed.out || "git failed");
      return false;
    }
  }
  return true;
}

/** Remove only a registered, clean worktree; never discard files on failure. */
export function removeTaskWorktree(options: TaskRemovalOptions): RemovalResult {
  const { projectPath, settings, taskId } = options;
  const path = worktreePath(projectPath, settings, taskId);
  if (!isRegistered(projectPath, path)) {
    if (existsSync(path)) return "failed";
    // The tree is already gone: finish the branch an earlier pass left.
    return options.branch !== false && !deleteMergedBranch(options) ? "branch-failed" : "absent";
  }
  const made = options.madeByExec ?? new Set<string>();
  const status = uncommittedStatus(path, made);
  if (!status.ok) return "failed";
  if (status.out.length > 0) return "changes";
  removeFilesExecMade(path, made);
  // What is still there, such as a repository a command made, is not thrown away.
  const left = uncommittedStatus(path, new Set());
  if (!left.ok) return "failed";
  if (left.out.length > 0) return "changes";
  if (!git(projectPath, ["worktree", "remove", path]).ok) return "failed";
  if (options.branch !== false && !deleteMergedBranch(options)) return "branch-failed";
  return "removed";
}

/** Whether a project has nothing left of a task's tree: no branch, no folder and no work tree git knows of. */
export type NothingLeft = (settings: ProjectSettings, taskId: string) => boolean;

/**
 * What a sweep over many ended tasks asks git once for, instead of once for
 * each: the branches and the work trees there are. Undefined when git does not
 * say, and each task is then looked at by itself.
 */
export function nothingLeftIn(projectPath: string): NothingLeft | undefined {
  const refs = git(projectPath, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"]);
  const trees = git(projectPath, ["worktree", "list", "--porcelain"]);
  if (!refs.ok || !trees.ok) return undefined;
  // A remote's branch is `refs/remotes/<remote>/<branch>`: every tail of it counts, which only keeps more.
  const branches = new Set<string>();
  for (const ref of refs.out.split("\n")) {
    const parts = ref.split("/");
    for (let at = 2; at < parts.length; at += 1) branches.add(parts.slice(at).join("/"));
  }
  const registered = new Set(
    trees.out
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => canonicalPath(line.slice("worktree ".length).trim())),
  );
  return (settings, taskId) => {
    const path = worktreePath(projectPath, settings, taskId);
    return !branches.has(workBranch(taskId)) && !existsSync(path) && !registered.has(canonicalPath(path));
  };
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
    if (batch.length === 3) {
      await finishBatch();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  if (batch.length > 0) await finishBatch();
  prune();
  log(`removed ${removed}, kept with changes ${changes}`);
}

export const KEPT_TREE_TYPE = "kept-task-tree";

/** Apply the decision after the runner's users of this tree have settled. */
export function cleanupEndedTask(options: {
  readonly task: import("../tasks/types.ts").Task;
  readonly tasks: import("../tasks/types.ts").Tasks;
  readonly project: import("./projects.ts").Projects;
  readonly store: import("../store/index.ts").Store;
  readonly chats: import("../chats/types.ts").Chats;
  readonly inUse: (id: string) => boolean;
  /** What a sweep already asked git; without it the task is looked at by itself. */
  readonly nothingLeft?: NothingLeft | undefined;
  readonly log: (message: string) => void;
}): RemovalResult | "wait" | "nothing" {
  const { task, tasks, project, store, chats, inUse, log } = options;
  if (task.state !== "done" && task.state !== "closed") return "nothing";
  const reviews = tasks.view().namersOf(task.id).filter((candidate) => candidate.review?.of === task.id);
  const decision = decideCleanup({
    ending: task.state === "closed" ? "closed" : task.merged >= 0 ? "merged" : "done",
    ownsTree: task.owner.type === "project" && task.review === undefined,
    reviewOpen: reviews.some((review) => review.state !== "done" && review.state !== "closed"),
    inUse: inUse(task.id) || reviews.some((review) => inUse(review.id)),
  });
  if (decision === "wait" || decision === "nothing") return decision;
  let refusal = "";
  const result = options.nothingLeft?.(project.settings(), task.id) === true ? "absent" : removeTaskWorktree({
    refused: (reason) => {
      refusal = reason;
    },
    projectPath: project.projectPath,
    settings: project.settings(),
    taskId: task.id,
    branch: decision === "remove-branch",
    madeByExec: filesExecMade(store, project.projectPath, task.id),
  });
  if (result === "changes") {
    if (store.get(KEPT_TREE_TYPE, task.id) === undefined) {
      store.put(KEPT_TREE_TYPE, task.id, { project: task.owner.id, path: project.worktreePath(task.id) }, "tasks:tree-kept");
      try {
        chats.note(task.id, "The work tree was kept because it has uncommitted changes.");
      } catch (error) {
        log(`task ${task.id}: ${String(error)}`);
      }
    }
  } else if (result === "removed" || result === "branch-failed" || result === "absent") {
    if (store.get(KEPT_TREE_TYPE, task.id) !== undefined) store.remove(KEPT_TREE_TYPE, task.id, "tasks:tree-removed");
  }
  if (result === "branch-failed") log(branchRefusedLine(task.id, refusal));
  return result;
}

/** The log line for a branch that was kept, with the reason it was refused. */
export function branchRefusedLine(taskId: string, reason: string): string {
  return `task ${taskId}: could not delete branch ${workBranch(taskId)}: ${reason}`;
}

/** The recorded kept trees of the store, with their project and path. */
export function keptTreeRecords(databasePath: string): readonly { readonly project: string; readonly path: string }[] {
  if (!existsSync(databasePath)) return [];
  let db: Database | undefined;
  try {
    db = new Database(databasePath, { readonly: true });
    const rows = db.query<{ data: string }, [string]>("SELECT data FROM objects WHERE type = ?").all(KEPT_TREE_TYPE);
    const paths = homePaths(dirname(databasePath));
    const found: { readonly project: string; readonly path: string }[] = [];
    for (const row of rows) {
      const data = paths.parse(row.data);
      if (
        typeof data === "object" &&
        data !== null &&
        "project" in data &&
        typeof data.project === "string" &&
        "path" in data &&
        typeof data.path === "string"
      ) {
        found.push({ project: data.project, path: data.path });
      }
    }
    return found;
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

/** Count recorded trees still present for one project. */
export function countKeptTrees(databasePath: string, project: string): number {
  return keptTreeRecords(databasePath).filter((tree) => tree.project === project && existsSync(tree.path)).length;
}
