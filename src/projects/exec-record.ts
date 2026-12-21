/**
 * What the server keeps of a task's exec runs in its work tree: the run that is
 * on, so a server that was killed can end what it left before the commands run
 * again, and the untracked files the runs made, which are no uncommitted work.
 */

import type { ObjectRef } from "../store/index.ts";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { killProcessGroup, readProcessTable, type Clock } from "../platform/index.ts";
import type { JsonObject, Store } from "../store/index.ts";
import { git, type GitResult } from "./git.ts";

/** The store object kind of a task's exec runs. */
export const EXEC_RUN_TYPE = "project-exec-run";

/** How long to wait before looking again whether a killed run has ended. */
const LOOK_AGAIN_MS = 20;

export interface ExecRunRecord {
  readonly link: number;
  /** Names the processes of this run in the process table. */
  readonly run: string;
  readonly running: boolean;
  /** Untracked files that were there before the link first ran. */
  readonly before: readonly string[];
  /** Untracked files the task's exec runs made. */
  readonly made: readonly string[];
}

function keyOf(projectPath: string, taskId: string): string {
  return `${projectPath}/${taskId}`;
}

function textsOf(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function readExecRun(
  store: Store,
  projectPath: string,
  taskId: string,
): ExecRunRecord | undefined {
  const data = store.get(EXEC_RUN_TYPE, keyOf(projectPath, taskId))?.data;
  if (data === undefined) return undefined;
  const { link, run } = data;
  if (typeof link !== "number" || typeof run !== "string") return undefined;
  return {
    link,
    run,
    running: data["running"] === true,
    before: textsOf(data["before"]),
    made: textsOf(data["made"]),
  };
}

function saveExecRun(store: Store, projectPath: string, taskId: string, record: ExecRunRecord): void {
  const data: JsonObject = {
    link: record.link,
    run: record.run,
    running: record.running,
    before: [...record.before],
    made: [...record.made],
  };
  store.put(EXEC_RUN_TYPE, keyOf(projectPath, taskId), data, "projects:exec-run");
}

/** The untracked files of a work tree that git does not ignore. */
export function untrackedFiles(tree: string): readonly string[] {
  const listed = git(tree, ["ls-files", "--others", "--exclude-standard", "-z"], true);
  if (!listed.ok) throw new Error(`git ls-files: ${listed.err || listed.out || "git failed"}`);
  return listed.out.split("\u0000").filter((file) => file.length > 0);
}

/**
 * Records that a link's run begins. A link that a killed server left running
 * keeps the files it first saw, so what that run made is not taken for work.
 */
export function beginExecRun(
  store: Store,
  projectPath: string,
  taskId: string,
  link: number,
  tree: string,
): ExecRunRecord {
  const last = readExecRun(store, projectPath, taskId);
  const made = last?.made ?? [];
  const known = new Set(made);
  const record: ExecRunRecord = {
    link,
    run: randomUUID(),
    running: true,
    before:
      last?.running === true && last.link === link
        ? last.before
        : untrackedFiles(tree).filter((file) => !known.has(file)),
    made,
  };
  saveExecRun(store, projectPath, taskId, record);
  return record;
}

/** Records that a run ended, and the untracked files it made. */
export function endExecRun(
  store: Store,
  projectPath: string,
  taskId: string,
  record: ExecRunRecord,
  tree: string,
): void {
  const before = new Set(record.before);
  const made = new Set([...record.made, ...untrackedFiles(tree).filter((file) => !before.has(file))]);
  saveExecRun(store, projectPath, taskId, { ...record, running: false, made: [...made] });
}

/** The line a run starts, with a comment that names the run in the process table. */
export function markedLine(line: string, run: string): string {
  return `${line}\n# operad-exec ${run}`;
}

/**
 * Ends what a killed server left of a run, and waits until it is gone, so two
 * runs of one link are never in the work tree together. Windows ends a run
 * with the server that started it.
 */
export async function endLeftRun(run: string, clock: Clock): Promise<void> {
  if (process.platform === "win32") return;
  const groups = new Set<number>();
  for (;;) {
    const rows = await readProcessTable();
    const own = rows.find((row) => row.pid === process.pid)?.pgid;
    for (const row of rows) {
      if (row.pgid !== own && row.command.includes(`operad-exec ${run}`)) groups.add(row.pgid);
    }
    const left = new Set(rows.filter((row) => groups.has(row.pgid)).map((row) => row.pgid));
    if (left.size === 0) return;
    for (const group of left) killProcessGroup(group, "SIGKILL");
    await clock.sleep(LOOK_AGAIN_MS);
  }
}

/** The untracked files a task's exec runs made in its work tree. */
export function filesExecMade(
  store: Store | undefined,
  projectPath: string,
  taskId: string,
): ReadonlySet<string> {
  return new Set(
    store === undefined ? [] : readExecRun(store, projectPath, taskId)?.made,
  );
}

/**
 * Removes the files exec runs made that are still not committed, so that git
 * removes the work tree without being forced and still refuses anything else.
 */
export function removeFilesExecMade(tree: string, made: ReadonlySet<string>): void {
  if (made.size === 0) return;
  for (const file of untrackedFiles(tree)) {
    // A name ending in a slash is a repository of its own, whose content git does not list.
    if (made.has(file) && !file.endsWith("/")) rmSync(join(tree, file), { force: true });
  }
}

/** Git's short status of a work tree: empty when all that is there was made by exec runs. */
export function uncommittedStatus(tree: string, made: ReadonlySet<string>): GitResult {
  const status = git(tree, ["status", "--porcelain", "--untracked-files=normal"]);
  if (!status.ok || status.out.length === 0 || made.size === 0) return status;
  if (status.out.split("\n").some((line) => !line.startsWith("??"))) return status;
  return untrackedFiles(tree).every((file) => made.has(file)) ? { ...status, out: "" } : status;
}

/** What is recorded of a task's exec links, to purge with the task (ADR 0002 D7). */
export function execRecordRef(projectPath: string, taskId: string): ObjectRef {
  return { type: EXEC_RUN_TYPE, id: keyOf(projectPath, taskId) };
}
