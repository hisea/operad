/** What a task's work looks like to a reader: its check result and its diff. */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { isMissingFile } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { linkChainOf, type TaskLink } from "../tasks/links.ts";
import type { Task, TaskChange } from "../tasks/types.ts";
import { execLogName } from "./exec-link.ts";
import { baseRef, git } from "./git.ts";
import { projectLogDirectoryFor, safeLogName, type ProjectLogLocation } from "./log.ts";
import { taskCommit } from "./review.ts";
import type { ResolvedProjectSettings } from "./settings.ts";
import { readCheckRecord, type CheckRecord } from "./state.ts";
import { resolveRemote } from "./worktree.ts";

/** How much of the end of a check log a reader gets. */
export const LOG_TAIL_READ_BYTES = 8 * 1024;

/** The reason a reader gets when the recorded check log is gone. */
export const MISSING_CHECK_LOG = "the check log is no longer there";

/** The latest check of a task with the end of its log. */
export interface TaskCheckView {
  readonly record: CheckRecord;
  readonly logTail?: string | undefined;
}

function tailOf(path: string, bytes: number): string | undefined {
  let file: number;
  try {
    file = openSync(path, "r");
  } catch (error) {
    if (isMissingFile(error)) return MISSING_CHECK_LOG;
    throw error;
  }
  try {
    const size = fstatSync(file).size;
    const buffer = Buffer.alloc(Math.min(size, bytes));
    const read = readSync(file, buffer, 0, buffer.length, size - buffer.length);
    return buffer.subarray(0, read).toString("utf8");
  } finally {
    closeSync(file);
  }
}

export function latestCheck(
  store: Store,
  projectPath: string,
  taskId: string,
): TaskCheckView | undefined {
  const record = readCheckRecord(store, projectPath, taskId);
  if (record === undefined) return undefined;
  const logTail = record.log === undefined ? undefined : tailOf(record.log, LOG_TAIL_READ_BYTES);
  return { record, ...(logTail === undefined ? {} : { logTail }) };
}

/**
 * The end of what an exec link's commands wrote: the log is written as they
 * run, so an open link's output grows. Undefined for a link with no commands.
 */
export function linkOutput(
  location: ProjectLogLocation,
  task: Task,
  link: TaskLink,
): string | undefined {
  if (linkChainOf(task).find((item) => item.kind === link.kind)?.doer !== "exec") return undefined;
  const name = execLogName(task, link);
  if (name === undefined) return MISSING_CHECK_LOG;
  const directory = projectLogDirectoryFor(location);
  // Before the first command there is only what the prepare commands write.
  for (const file of [name, `${name}-prepare`]) {
    const text = tailOf(join(directory, `${safeLogName(file)}.log`), LOG_TAIL_READ_BYTES);
    if (text !== MISSING_CHECK_LOG) return text;
  }
  return link.state === "open" ? "" : MISSING_CHECK_LOG;
}

/** The files a task's branch changes against main, or undefined without a branch. */
export function diffSummary(
  projectPath: string,
  settings: ResolvedProjectSettings,
  taskId: string,
): string | undefined {
  const commit = taskCommit(projectPath, taskId);
  if (commit === undefined) return undefined;
  const base = baseRef(resolveRemote(projectPath, settings));
  const result = git(projectPath, ["diff", "--stat=100", `${base}...${commit}`]);
  return result.ok ? result.out : undefined;
}

/** The size of the change of a commit against a base, in one git call, or undefined when git cannot tell. */
export function changeSize(projectPath: string, base: string, commit: string): TaskChange | undefined {
  const result = git(projectPath, ["diff", "--shortstat", `${base}...${commit}`]);
  if (!result.ok) return undefined;
  const stat = result.out.trim();
  if (stat.length === 0) return { files: 0, added: 0, removed: 0 };
  const files = /(\d+) files? changed/.exec(stat);
  if (files === null) return undefined;
  const added = /(\d+) insertions?\(\+\)/.exec(stat);
  const removed = /(\d+) deletions?\(-\)/.exec(stat);
  return { files: Number(files[1]), added: Number(added?.[1] ?? 0), removed: Number(removed?.[1] ?? 0) };
}
