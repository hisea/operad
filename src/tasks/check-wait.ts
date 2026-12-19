/** Persisted state of a check that waits for a quiet machine before its second run. */

import { isRecord } from "../platform/support.ts";
import type { Store } from "../store/index.ts";

/** The store object kind for a check waiting for a quiet machine. */
export const CHECK_WAIT_TYPE = "task-check-wait";

export type CheckWaitMode = "not-code" | "untouched";

export interface CheckWaitRecord {
  readonly taskId: string;
  readonly repository: string;
  readonly revision: number;
  readonly mode: CheckWaitMode;
  readonly failure: string;
  readonly testName?: string | undefined;
}

/** Records that a task's check waits for a quiet machine before running once more. */
export function saveCheckWait(store: Store, record: CheckWaitRecord): void {
  store.put(
    CHECK_WAIT_TYPE,
    record.taskId,
    {
      taskId: record.taskId,
      repository: record.repository,
      revision: record.revision,
      mode: record.mode,
      failure: record.failure,
      ...(record.testName === undefined ? {} : { testName: record.testName }),
    },
    "tasks:check-wait",
  );
}

/** The waiting check of a task, when one is stored and valid. */
export function readCheckWait(store: Store, taskId: string): CheckWaitRecord | undefined {
  const object = store.get(CHECK_WAIT_TYPE, taskId);
  if (object === undefined) return undefined;
  const data = object.data;
  if (!isRecord(data)) return undefined;
  const repository = data.repository;
  const revision = data.revision;
  const mode = data.mode;
  const failure = data.failure;
  const testName = data.testName;
  if (
    typeof repository !== "string" ||
    typeof revision !== "number" ||
    (mode !== "not-code" && mode !== "untouched") ||
    typeof failure !== "string"
  ) {
    return undefined;
  }
  return {
    taskId,
    repository,
    revision,
    mode,
    failure,
    ...(typeof testName === "string" ? { testName } : {}),
  };
}

/** Removes a task's waiting check, when there is one. */
export function clearCheckWait(store: Store, taskId: string): void {
  if (store.get(CHECK_WAIT_TYPE, taskId) === undefined) return;
  store.remove(CHECK_WAIT_TYPE, taskId, "tasks:check-wait");
}
