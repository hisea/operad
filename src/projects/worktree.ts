/**
 * A task's worktree and branch. Each task works in
 * `<project>/<worktreeRoot>/<task id>` on `work/<task id>`, starting from main
 * and merging the latest main when it is reused. A conflict leaves the merge
 * open so the worker can resolve it, and the caller gets the files.
 */

import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { releaseFolder } from "../platform/index.ts";
import {
  assertInsideProject,
  baseName,
  baseRef,
  branchExists,
  commitOf,
  conflictedFiles,
  currentBranch,
  effectiveRemote,
  fetchRemote,
  git,
  gitOrThrow,
  headOf,
  isAncestor,
  isRegistered,
  isWorktreePath,
  mergeCommit,
  mergeInProgress,
  pathInside,
} from "./git.ts";
import {
  resolveProjectSettings,
  type ProjectSettings,
  type ResolvedProjectSettings,
} from "./settings.ts";

/** The branch a task works on. */
export function workBranch(taskId: string): string {
  return `work/${taskId}`;
}

/** The path of a task's worktree. */
export function worktreePath(
  projectPath: string,
  settings: Pick<ProjectSettings, "worktreeRoot">,
  taskId: string,
): string {
  const path = resolve(
    projectPath,
    settings.worktreeRoot ?? ".operad-worktrees",
    taskId,
  );
  assertInsideProject(projectPath, path, "worktreeRoot");
  return path;
}

/** The path of a temporary gate worktree under the project's .gates folder. */
export function gateWorktreePath(
  projectPath: string,
  settings: Pick<ProjectSettings, "worktreeRoot">,
  name: string,
): string {
  const path = resolve(
    projectPath,
    settings.worktreeRoot ?? ".operad-worktrees",
    ".gates",
    name,
  );
  assertInsideProject(projectPath, path, "worktreeRoot");
  return path;
}

/** The project settings with the effective remote already chosen. */
export function resolveRemote(
  projectPath: string,
  settings: ProjectSettings,
): ResolvedProjectSettings {
  const full = resolveProjectSettings(settings);
  const remote = effectiveRemote(projectPath, full);
  return { ...full, ...(remote === undefined ? {} : { remote }) };
}

export type WorktreeResult =
  | {
      readonly kind: "ready";
      readonly path: string;
      readonly branch: string;
      readonly base: string | undefined;
      /** True when this call created the worktree and branch from main. */
      readonly created?: boolean | undefined;
      /** True when main was fast-forwarded into a branch with no own commits. */
      readonly fastForwarded?: boolean | undefined;
    }
  | {
      readonly kind: "conflict";
      readonly path: string;
      readonly branch: string;
      readonly files: readonly string[];
      readonly message: string;
    }
  | { readonly kind: "failed"; readonly message: string };

function conflictMessage(files: readonly string[], heading = "main"): string {
  const list =
    files.length === 0
      ? ""
      : ` in these files:\n${files.map((file) => `- ${file}`).join("\n")}\n\n`;
  return [
    files.length === 0
      ? `The task conflicts with the latest ${heading}.`
      : `The task conflicts with the latest ${heading}${list.trimEnd()}`,
    "Merge the latest main into the task branch, resolve the conflict, and continue.",
  ].join("\n\n");
}

/** Merges the latest main into a reused worktree. */
export function mergeLatest(
  projectPath: string,
  settings: ProjectSettings,
  path: string,
  branch: string,
): WorktreeResult {
  const resolved = resolveRemote(projectPath, settings);
  const ref = baseRef(resolved);
  const baseNameValue = baseName(resolved);
  if (isAncestor(path, ref, "HEAD")) {
    return { kind: "ready", path, branch, base: headOf(path) };
  }
  if (mergeInProgress(path)) {
    const files = conflictedFiles(path);
    return { kind: "conflict", path, branch, files, message: conflictMessage(files, baseNameValue) };
  }
  // A branch with no commits of its own is fast-forwarded to main instead of
  // getting an empty --no-ff merge commit that would hide that it changed nothing.
  if (isAncestor(path, "HEAD", ref)) {
    const fast = git(path, ["merge", "--ff-only", ref]);
    if (!fast.ok) {
      return {
        kind: "failed",
        message: `cannot fast-forward "${branch}" to "${baseNameValue}": ${fast.err || fast.out}`,
      };
    }
    return { kind: "ready", path, branch, base: headOf(path), fastForwarded: true };
  }
  const merge = mergeCommit(path, ref, `Merge ${baseNameValue} into ${branch}`);
  if (!merge.ok) {
    const files = conflictedFiles(path);
    if (files.length > 0 || mergeInProgress(path)) {
      return {
        kind: "conflict",
        path,
        branch,
        files,
        message: conflictMessage(files, baseNameValue),
      };
    }
    return {
      kind: "failed",
      message: `cannot merge "${baseNameValue}" into the worktree: ${merge.err || merge.out}`,
    };
  }
  return { kind: "ready", path, branch, base: headOf(path) };
}

export interface EnsureWorktreeOptions {
  readonly projectPath: string;
  readonly settings: ProjectSettings;
  readonly taskId: string;
  /** Fetch the remote first; true by default. */
  readonly fetch?: boolean | undefined;
  /** Merge the latest main into a reused worktree; true by default. */
  readonly mergeMain?: boolean | undefined;
}

/**
 * Ensures a task's worktree exists on its branch, creating it from main or
 * reusing a branch from an earlier visit. When reused, merges the latest main.
 */
export function ensureWorktree(options: EnsureWorktreeOptions): WorktreeResult {
  const projectPath = options.projectPath;
  const settings = resolveRemote(projectPath, options.settings);
  const fetch = options.fetch ?? true;
  const mergeMain = options.mergeMain ?? true;
  if (fetch) {
    const fetched = fetchRemote(projectPath, settings);
    if (!fetched.ok) {
      return {
        kind: "failed",
        message: `cannot fetch "${settings.remote ?? ""}": ${
          fetched.err || fetched.out || "git fetch failed"
        }`,
      };
    }
  }
  const ref = baseRef(settings);
  if (!git(projectPath, ["show-ref", "--verify", "--quiet", ref]).ok) {
    return {
      kind: "failed",
      message:
        settings.remote === undefined
          ? `the branch "${settings.mainBranch}" does not exist`
          : `"${baseName(settings)}" does not exist after the fetch`,
    };
  }
  const path = worktreePath(projectPath, settings, options.taskId);
  const branch = workBranch(options.taskId);
  const registered = isRegistered(projectPath, path);
  const pathExists = existsSync(path);
  if (pathExists && !registered) {
    return { kind: "failed", message: `${path} exists but is not a git worktree of this repository` };
  }
  if (!pathExists && registered) {
    git(projectPath, ["worktree", "prune"]);
  }
  if (pathExists) {
    if (!isWorktreePath(path)) {
      return { kind: "failed", message: `${path} is not a git worktree` };
    }
    const current = currentBranch(path);
    if (current !== branch) {
      return {
        kind: "failed",
        message: `${path} is on "${current ?? "no branch"}", not "${branch}"`,
      };
    }
    if (!mergeMain) {
      return { kind: "ready", path, branch, base: headOf(path) };
    }
    if (mergeInProgress(path)) {
      const files = conflictedFiles(path);
      return {
        kind: "conflict",
        path,
        branch,
        files,
        message: conflictMessage(files, baseName(settings)),
      };
    }
    return mergeLatest(projectPath, options.settings, path, branch);
  }

  mkdirSync(dirname(path), { recursive: true });
  let add: ReturnType<typeof git>;
  let reused = false;
  if (branchExists(projectPath, branch)) {
    add = git(projectPath, ["worktree", "add", path, branch]);
    reused = true;
  } else if (
    settings.remote !== undefined &&
    branchExists(projectPath, branch, settings.remote)
  ) {
    add = git(projectPath, [
      "worktree",
      "add",
      "--no-track",
      "-b",
      branch,
      path,
      `${settings.remote}/${branch}`,
    ]);
    reused = true;
  } else {
    add = git(projectPath, [
      "worktree",
      "add",
      "--no-track",
      "-b",
      branch,
      path,
      baseName(settings),
    ]);
  }
  if (!add.ok) {
    return {
      kind: "failed",
      message: `cannot create worktree at ${path}: ${add.err || add.out}`,
    };
  }
  if (reused && mergeMain) {
    return mergeLatest(projectPath, options.settings, path, branch);
  }
  return {
    kind: "ready",
    path,
    branch,
    base: headOf(path),
    ...(reused ? {} : { created: true }),
  };
}

function pathPresent(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

export interface RemoveWorktreeOptions {
  readonly projectPath: string;
  readonly settings: ProjectSettings;
  readonly taskId: string;
  readonly home?: string | undefined;
  readonly branch?: boolean | undefined;
}

/** Removes a task's worktree and, when asked, its local and remote branch. */
export async function removeWorktree(options: RemoveWorktreeOptions): Promise<void> {
  const projectPath = options.projectPath;
  const settings = resolveRemote(projectPath, options.settings);
  const path = worktreePath(projectPath, settings, options.taskId);
  if (options.home !== undefined) await releaseFolder(options.home, path);
  if (isRegistered(projectPath, path)) {
    const removed = git(projectPath, ["worktree", "remove", "--force", path]);
    if (!removed.ok) {
      rmSync(path, { recursive: true, force: true });
      git(projectPath, ["worktree", "prune"]);
    }
  } else if (pathPresent(path)) {
    rmSync(path, { recursive: true, force: true });
    git(projectPath, ["worktree", "prune"]);
  }
  if (options.branch !== false) {
    const branch = workBranch(options.taskId);
    const current = currentBranch(projectPath);
    if (current !== branch && branchExists(projectPath, branch)) {
      git(projectPath, ["branch", "-D", branch]);
    }
    if (settings.remote !== undefined && branchExists(projectPath, branch, settings.remote)) {
      git(projectPath, ["push", settings.remote, "--delete", branch], {
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
    }
  }
}

/** Older name of ensureWorktree, accepting either options or positional arguments. */
export function prepareWorktree(options: EnsureWorktreeOptions): WorktreeResult;
export function prepareWorktree(
  projectPath: string,
  settings: ProjectSettings,
  taskId: string,
  mergeMain?: boolean,
): WorktreeResult;
export function prepareWorktree(
  first: EnsureWorktreeOptions | string,
  settings?: ProjectSettings,
  taskId?: string,
  mergeMain?: boolean,
): WorktreeResult {
  if (typeof first === "string") {
    if (settings === undefined || taskId === undefined) {
      throw new Error("prepareWorktree needs settings and a task id");
    }
    return ensureWorktree({
      projectPath: first,
      settings,
      taskId,
      ...(mergeMain === undefined ? {} : { mergeMain }),
    });
  }
  return ensureWorktree(first);
}

export const createWorktree = ensureWorktree;

export { commitOf, gitOrThrow, pathInside };
