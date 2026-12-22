/**
 * What a task's agent was given last (ADR 0002 D3), so that after a restart its
 * next round goes on from there: the messages and failures it was told of, the
 * tries after a stopped reply, and the mark of a round the server's own stop
 * ended. The only file that writes `task-run`; the marks (`task-run-stop`) are
 * set by the runner's stop and taken away by the round that reads them.
 */

import { isRecord } from "../platform/support.ts";
import type { JsonObject, Store } from "../store/index.ts";
import type { Task, TaskMessage, Tasks } from "./types.ts";

/** The store object of what a task's agent was already given. */
export const RUN_OBJECT_TYPE = "task-run";

/** Marks a work round whose cancelled reply came from stopping the server. */
export const RUN_STOP_OBJECT_TYPE = "task-run-stop";

/** What a task's agent was given last. */
export interface RunRecord {
  /** How many of the task's messages the agent has. */
  readonly sent: number;
  /** How many failed check runs the agent was told of. */
  readonly failures: number;
  /** The revision the last prompt worked towards. */
  readonly head: number;
  readonly agent: string;
  /** The chat message of the last prompt. */
  readonly posted: string;
  readonly continues: number;
  /** How many passing failures in a row have been tried again, or are waiting to be. */
  readonly retries: number;
  /** When the wait after a passing failure ends, while a wait is pending. */
  readonly retryAt?: number | undefined;
  /** The failed agent reply whose passing failure is being tried again. */
  readonly retryReply?: string | undefined;
}

export function readRecord(store: Store, id: string): RunRecord | undefined {
  const data = store.get(RUN_OBJECT_TYPE, id)?.data;
  if (!isRecord(data)) return undefined;
  const { sent, failures, head, agent, posted, continues, retries, retryAt, retryReply } = data;
  if (
    typeof sent !== "number" ||
    typeof failures !== "number" ||
    typeof head !== "number" ||
    typeof agent !== "string" ||
    typeof posted !== "string" ||
    typeof continues !== "number"
  ) {
    return undefined;
  }
  return {
    sent,
    failures,
    head,
    agent,
    posted,
    continues,
    retries: typeof retries === "number" && Number.isFinite(retries) && retries >= 0 ? retries : 0,
    ...(typeof retryAt === "number" && Number.isFinite(retryAt) ? { retryAt } : {}),
    ...(typeof retryReply === "string" && retryReply.length > 0 ? { retryReply } : {}),
  };
}

export function writeRecord(store: Store, id: string, record: RunRecord): void {
  const data: JsonObject = {
    sent: record.sent,
    failures: record.failures,
    head: record.head,
    agent: record.agent,
    posted: record.posted,
    continues: record.continues,
    retries: record.retries,
    ...(record.retryAt === undefined ? {} : { retryAt: record.retryAt }),
    ...(record.retryReply === undefined ? {} : { retryReply: record.retryReply }),
  };
  store.put(RUN_OBJECT_TYPE, id, data, "tasks:run");
}

/** Forgets the tries after stopped replies, once a round ended well or a person has to look. */
export function clearTries(store: Store, id: string): void {
  const record = readRecord(store, id);
  if (record === undefined) return;
  const { continues, retries, retryAt, retryReply } = record;
  if (continues === 0 && retries === 0 && retryAt === undefined && retryReply === undefined) return;
  writeRecord(store, id, { ...record, continues: 0, retries: 0, retryAt: undefined, retryReply: undefined });
}

/** The task's messages the agent does not have yet. */
export function unsent(task: Task, record: RunRecord | undefined): readonly TaskMessage[] {
  return task.messages
    .slice(record?.sent ?? 0)
    .filter((message) => message.note !== true && message.delivered !== true);
}

/** Whether a task message is a reply from the person or the task's opener. */
export function fromPersonOrOpener(task: Task, message: TaskMessage): boolean {
  const sender = message.sender;
  if (sender === undefined || sender.type === "person") return true;
  return sender.type === "session" && sender.id === task.opener.id;
}

export function clearStopMarker(store: Store, id: string): void {
  if (store.get(RUN_STOP_OBJECT_TYPE, id) === undefined) return;
  store.remove(RUN_STOP_OBJECT_TYPE, id, "tasks:run-stop");
}

export function clearTerminalStopMarkers(store: Store, tasks: Tasks): void {
  let cursor: string | undefined;
  do {
    const page = store.list(RUN_STOP_OBJECT_TYPE, {
      limit: 1000,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const object of page.objects) {
      const task = tasks.get(object.id);
      if (task === undefined || task.state !== "working") clearStopMarker(store, object.id);
    }
    cursor = page.next;
  } while (cursor !== undefined);
}
