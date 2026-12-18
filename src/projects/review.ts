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

interface BranchFileChange {
  readonly path: string;
  readonly meta: string;
  readonly content: string;
}

interface RawDiffEntry {
  readonly path: string;
  readonly meta: string;
}

function parseRawDiff(raw: string): readonly RawDiffEntry[] | undefined {
  if (raw.length === 0) return [];
  const parts = raw.split("\0");
  const entries: RawDiffEntry[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const header = parts[index] ?? "";
    const path = parts[index + 1] ?? "";
    const match = /^:(\d+) (\d+) [0-9a-f]+ [0-9a-f]+ (.+)$/.exec(header);
    if (match === null) return undefined;
    const [, oldMode = "", newMode = "", status = ""] = match;
    entries.push({ path, meta: `${oldMode} ${newMode} ${status}` });
  }
  return entries;
}

function parseBinaryPaths(numstat: string): ReadonlySet<string> | undefined {
  const paths = new Set<string>();
  if (numstat.length === 0) return paths;
  for (const entry of numstat.split("\0")) {
    if (entry.length === 0) continue;
    const fields = entry.split("\t");
    if (fields.length < 3) return undefined;
    if (fields[0] === "-") paths.add(fields.slice(2).join("\t"));
  }
  return paths;
}

function textPatchContent(patch: string): string {
  const lines = patch.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let inBody = false;
  let content = "";
  for (const line of lines) {
    if (!inBody) {
      if (line.startsWith("@@")) inBody = true;
      continue;
    }
    if (line.startsWith("diff --git ")) break;
    if (line.startsWith("@@")) continue;
    content += line;
  }
  return content;
}

/**
 * What a commit changes against main, file by file: path, old/new mode and
 * status, and the exact lines added and removed without line numbers or
 * unchanged context. Binary files compare their full binary patch.
 */
function branchChanges(
  projectPath: string,
  main: string,
  commit: string,
): readonly BranchFileChange[] | undefined {
  const base = git(projectPath, ["merge-base", main, commit]);
  if (!base.ok || base.out.length === 0) return undefined;
  const raw = git(
    projectPath,
    ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", base.out, commit],
    { raw: true },
  );
  if (!raw.ok) return undefined;
  const entries = parseRawDiff(raw.out);
  if (entries === undefined) return undefined;
  if (entries.length === 0) return [];
  const numstat = git(
    projectPath,
    ["diff", "--numstat", "-z", "--no-renames", base.out, commit],
    { raw: true },
  );
  if (!numstat.ok) return undefined;
  const binaries = parseBinaryPaths(numstat.out);
  if (binaries === undefined) return undefined;
  const sorted = [...entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const changes: BranchFileChange[] = [];
  for (const entry of sorted) {
    const pathspec = `:(literal)${entry.path}`;
    const isBinary = binaries.has(entry.path);
    const patch = isBinary
      ? git(
          projectPath,
          [
            "diff",
            "--binary",
            "--full-index",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            base.out,
            commit,
            "--",
            pathspec,
          ],
          { raw: true },
        )
      : git(
          projectPath,
          [
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--unified=0",
            base.out,
            commit,
            "--",
            pathspec,
          ],
          { raw: true },
        );
    if (!patch.ok) return undefined;
    changes.push({
      path: entry.path,
      meta: entry.meta,
      content: isBinary ? patch.out : textPatchContent(patch.out),
    });
  }
  return changes;
}

function sameBranchChanges(
  before: readonly BranchFileChange[],
  after: readonly BranchFileChange[],
): boolean {
  if (before.length !== after.length) return false;
  return before.every((entry, index) => {
    const other = after[index];
    return (
      other !== undefined &&
      entry.path === other.path &&
      entry.meta === other.meta &&
      entry.content === other.content
    );
  });
}

/**
 * True when two commits make the same change against main, file by file.
 * False whenever either comparison cannot be made.
 */
export function sameTaskChange(
  projectPath: string,
  settings: ProjectSettings,
  reviewedCommit: string,
  presentCommit: string,
): boolean {
  const main = baseRef(resolveRemote(projectPath, settings));
  const before = branchChanges(projectPath, main, reviewedCommit);
  if (before === undefined) return false;
  if (reviewedCommit === presentCommit) return true;
  const after = branchChanges(projectPath, main, presentCommit);
  if (after === undefined) return false;
  return sameBranchChanges(before, after);
}

/** The latest review of a task that was not closed. */
export function latestReview(tasks: Tasks, task: Task): Task | undefined {
  let latest: Task | undefined;
  for (const candidate of tasks.list({ owner: task.owner })) {
    if (candidate.review?.of !== task.id || candidate.state === "closed") continue;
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
      if (now === undefined || !sameTaskChange(projectPath, settings, read, now)) {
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
