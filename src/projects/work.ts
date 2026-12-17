/** What a task's work looks like to a reader: its check result and its diff. */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { isMissingFile } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { baseRef, git } from "./git.ts";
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
