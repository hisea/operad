/**
 * The files of a chain's branch as an app shows them: the names a link changed,
 * and one file at a commit. Read from git only, never from a folder, so no path
 * leads out of the branch, and only at a commit the chain itself has.
 */

import { linkChainOf, taskLinks, type TaskLink } from "../tasks/links.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import type { Task } from "../tasks/types.ts";
import { changedNames, filesCommitted } from "./approval.ts";
import { baseRef, blobBytes, commitOf, git, isAncestor } from "./git.ts";
import { taskCommit } from "./review.ts";
import { resolveRemote } from "./worktree.ts";

/** The largest file that is served, in bytes. */
export const MAX_TASK_FILE_BYTES = 10 * 1024 * 1024;

/** The commit a link ended on and the files it changed. */
export interface LinkFiles {
  readonly commit?: string | undefined;
  readonly files: readonly string[];
}

/**
 * Main as the files of a link with no start are compared with it: main itself, and once main holds
 * the commit, main just before the merge that brought it in, so that a finished
 * chain shows what it showed before. A merge of a task is a commit on main's own
 * line, whose first parent is main before it.
 */
function mainWithout(projectPath: string, main: string, commit: string): string {
  if (!isAncestor(projectPath, commit, main)) return main;
  const listed = (...args: readonly string[]): readonly string[] =>
    git(projectPath, ["rev-list", ...args, `${commit}..${main}`]).out.split("\n");
  const holding = new Set(listed("--ancestry-path"));
  const merge = listed("--first-parent").findLast((item) => item !== "" && holding.has(item));
  return merge === undefined ? main : `${merge}^1`;
}

/**
 * The files of a link's own commits: those on the branch's own line from the
 * commit it began on to the one it ended on, and of a merge only the files it
 * resolved itself, which differ from both sides. A file counts also when it ends
 * as it began: a merge may settle on that against main. One the link made and
 * took away again, which is at neither end, is none.
 *
 * A commit on main's own line is never a link's: a fast-forward, a reset to main
 * or a rebase puts those on the branch's line. Below the newest of them the two
 * lines are one, so the link's own are those above it. Main takes a chain in by
 * a merge commit, so the chain's commits are never on main's line. Two cases
 * cannot be told apart: a rebase writes the commits of earlier links anew, as
 * the link's own, and a main fast-forwarded to the branch by hand has them all.
 */
function filesOfCommits(projectPath: string, main: string, began: string, end: string): readonly string[] {
  const line = (to: string): readonly string[] =>
    git(projectPath, ["rev-list", "--first-parent", `${began}..${to}`]).out.split("\n").filter((item) => item !== "");
  const mains = new Set(line(main));
  const start = line(end).find((item) => mains.has(item)) ?? began;
  const args = ["log", "--first-parent", "-c", "--format=", "-z", "--no-renames", "--name-only", `${start}..${end}`];
  const listed = git(projectPath, args, true);
  const own = new Set(listed.ok ? listed.out.split("\u0000").filter((name) => name !== "") : []);
  const tree = git(projectPath, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", end], true);
  const there = new Set([...(tree.ok ? tree.out.split("\u0000") : []), ...changedNames(projectPath, [start, end])]);
  return [...own].filter((name) => there.has(name));
}

/**
 * The files an agent link changed, without what a merge of main brought in. A
 * link entered again keeps its first start, so after a return its list may also
 * hold what the links between committed. One stored without a start is compared
 * with main and with the end of the link before it.
 */
export function linkFiles(
  projectPath: string,
  settings: ProjectSettings,
  task: Task,
  link: TaskLink,
): LinkFiles {
  const kind = linkChainOf(task).find((item) => item.kind === link.kind);
  const commit = link.state === "open" ? undefined : link.commit;
  if (kind?.doer !== "agent" || !kind.changes || kind.reviews || commit === undefined) return { files: [] };
  if (commitOf(projectPath, commit) === undefined) return { commit, files: [] };
  const main = baseRef(resolveRemote(projectPath, settings));
  if (link.startCommit !== undefined) {
    return { commit, files: [...filesOfCommits(projectPath, main, link.startCommit, commit)].sort() };
  }
  const before = taskLinks(task).findLast(
    (item) => item.number < link.number && item.commit !== undefined,
  )?.commit;
  const base = mainWithout(projectPath, main, commit);
  return { commit, files: [...new Set(filesCommitted(projectPath, base, commit, before))].sort() };
}

/** A file of a chain's branch, or why it is not served. */
export type TaskFile =
  | { readonly kind: "file"; readonly data: Uint8Array }
  | { readonly kind: "path" }
  | { readonly kind: "commit" }
  | { readonly kind: "missing" }
  | { readonly kind: "large" };

/** Whether a path names a file below the top of a tree, written the one way git writes it. */
function insideTree(path: string): boolean {
  return (
    !path.includes("\\") &&
    !path.includes("\u0000") &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/**
 * One file of a chain's branch at a commit: the branch's present commit, or one
 * a link of the chain recorded. A link to another place, a folder and a
 * submodule are not files.
 */
export function taskFile(projectPath: string, task: Task, commit: string, path: string): TaskFile {
  if (!insideTree(path)) return { kind: "path" };
  const known =
    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) &&
    (taskLinks(task).some((link) => link.commit === commit) || taskCommit(projectPath, task.id) === commit);
  if (!known) return { kind: "commit" };
  const args = ["--literal-pathspecs", "ls-tree", "-z", "-l", "--full-tree", commit, "--", path];
  const listed = git(projectPath, args, true);
  const [entry = "", ...more] = listed.ok ? listed.out.split("\u0000") : [];
  const match = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t([^]+)$/.exec(entry);
  const [, blob = "", size = "", name] = match ?? [];
  if (name !== path || more.length !== 1) return { kind: "missing" };
  if (Number(size) > MAX_TASK_FILE_BYTES) return { kind: "large" };
  const data = blobBytes(projectPath, blob);
  return data === undefined ? { kind: "missing" } : { kind: "file", data };
}
