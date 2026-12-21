/** Small records the projects module keeps in the store beside tasks. */

import type { ObjectRef } from "../store/index.ts";
import { isRecord } from "../platform/support.ts";
import type { JsonObject, Store } from "../store/index.ts";
import { readCheckPlan, type CheckPlan } from "./check-plan.ts";
import { EXEC_RUN_TYPE } from "./exec-record.ts";

/** The store object kind for the result of checking one task revision. */
export const CHECK_RECORD_TYPE = "project-check";

/** The store object kind of the latest check run started for a task. */
export const CHECK_RUN_TYPE = "project-check-run";

/** The latest check run of a task, so a superseded run cannot overwrite its result. */
export interface CheckRunRecord {
  readonly taskId: string;
  readonly repository: string;
  readonly run: string;
  readonly at: number;
}

/** What checking one task revision found. */
export interface CheckRecord {
  readonly taskId: string;
  readonly repository: string;
  readonly revision: number;
  readonly commit: string;
  readonly passed: boolean;
  /** Non-merge commits in `<main at check time>..<checked commit>`. */
  readonly work: readonly string[];
  /** Whether the checked tree differs from main's tree at check time. */
  readonly changedTree: boolean;
  readonly reason?: string | undefined;
  readonly log?: string | undefined;
  /** What the check ran; a record from before this was kept has none. */
  readonly plan?: CheckPlan | undefined;
  readonly at: number;
}

function keyOf(repository: string, taskId: string): string {
  return `${repository}/${taskId}`;
}

/**
 * What is recorded of these tasks' checks and exec links, to purge with them
 * (ADR 0002 D7). Each is keyed by the project's path and the task id. They are
 * found by the task id, which is unique, so a project that is no longer served,
 * or has moved since, leaves none behind.
 */
export function taskRecordRefs(store: Store, taskIds: ReadonlySet<string>): readonly ObjectRef[] {
  const refs: ObjectRef[] = [];
  for (const type of [CHECK_RECORD_TYPE, CHECK_RUN_TYPE, EXEC_RUN_TYPE]) {
    let cursor: string | undefined;
    do {
      const page = store.list(type, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
      for (const { id } of page.objects) {
        if (taskIds.has(id.slice(id.lastIndexOf("/") + 1))) refs.push({ type, id });
      }
      cursor = page.next;
    } while (cursor !== undefined);
  }
  return refs;
}

/** Records that a new check run started for a task. */
export function claimCheckRun(
  store: Store,
  repository: string,
  taskId: string,
  run: string,
  at: number,
): void {
  store.put(
    CHECK_RUN_TYPE,
    keyOf(repository, taskId),
    { taskId, repository, run, at },
    "projects:check-run",
  );
}

/** True when `run` is still the latest check run started for the task. */
export function isLatestCheckRun(
  store: Store,
  repository: string,
  taskId: string,
  run: string,
): boolean {
  const object = store.get(CHECK_RUN_TYPE, keyOf(repository, taskId));
  return object !== undefined && object.data["run"] === run;
}

/** Saves the outcome of a check for a task revision. */
export function saveCheckRecord(
  store: Store,
  repository: string,
  record: CheckRecord,
): void {
  const data: JsonObject = {
    taskId: record.taskId,
    repository,
    revision: record.revision,
    commit: record.commit,
    passed: record.passed,
    work: [...record.work],
    changedTree: record.changedTree,
    at: record.at,
    ...(record.reason === undefined ? {} : { reason: record.reason }),
    ...(record.log === undefined ? {} : { log: record.log }),
    ...(record.plan === undefined
      ? {}
      : { plan: { ran: record.plan.ran, known: [...record.plan.known] } }),
  };
  store.put(
    CHECK_RECORD_TYPE,
    keyOf(repository, record.taskId),
    data,
    "projects:check-result",
  );
}

/** Reads the last check record of a task, if one was saved. */
export function readCheckRecord(
  store: Store,
  repository: string,
  taskId: string,
): CheckRecord | undefined {
  const object = store.get(CHECK_RECORD_TYPE, keyOf(repository, taskId));
  if (object === undefined) return undefined;
  const data = object.data;
  const revision = data["revision"];
  const commit = data["commit"];
  const passed = data["passed"];
  const at = data["at"];
  const work = Array.isArray(data["work"])
    ? data["work"].filter((item): item is string => typeof item === "string")
    : [];
  const changedTree = data["changedTree"] === true;
  if (
    typeof revision !== "number" ||
    typeof commit !== "string" ||
    typeof passed !== "boolean" ||
    typeof at !== "number"
  ) {
    return undefined;
  }
  let reason: string | undefined;
  if (typeof data["reason"] === "string") reason = data["reason"];
  let log: string | undefined;
  if (typeof data["log"] === "string") log = data["log"];
  const plan = readCheckPlan(data["plan"]);
  const stored = isRecord(data) ? data : {};
  return {
    taskId: typeof stored["taskId"] === "string" ? stored["taskId"] : taskId,
    repository: typeof stored["repository"] === "string" ? stored["repository"] : repository,
    revision,
    commit,
    passed,
    work,
    changedTree,
    ...(reason === undefined ? {} : { reason }),
    ...(log === undefined ? {} : { log }),
    ...(plan === undefined ? {} : { plan }),
    at,
  };
}
