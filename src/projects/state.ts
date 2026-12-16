/** Small records the projects module keeps in the store beside tasks. */

import { isRecord } from "../platform/support.ts";
import type { JsonObject, Store } from "../store/index.ts";

/** The store object kind for the result of checking one task revision. */
export const CHECK_RECORD_TYPE = "project-check";

/** What checking one task revision found. */
export interface CheckRecord {
  readonly taskId: string;
  readonly repository: string;
  readonly revision: number;
  readonly commit: string;
  readonly passed: boolean;
  readonly reason?: string | undefined;
  readonly log?: string | undefined;
  readonly at: number;
}

function keyOf(repository: string, taskId: string): string {
  return `${repository}/${taskId}`;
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
    at: record.at,
    ...(record.reason === undefined ? {} : { reason: record.reason }),
    ...(record.log === undefined ? {} : { log: record.log }),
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
  const stored = isRecord(data) ? data : {};
  return {
    taskId: typeof stored["taskId"] === "string" ? stored["taskId"] : taskId,
    repository: typeof stored["repository"] === "string" ? stored["repository"] : repository,
    revision,
    commit,
    passed,
    ...(reason === undefined ? {} : { reason }),
    ...(log === undefined ? {} : { log }),
    at,
  };
}
