/**
 * Kept workers: a harness child that may serve more than one reply stays in a
 * directory of its own home, with a record of how another process reaches it.
 *
 * A kept worker has no run marker: the run that started it is over, and the
 * sweep for a step's left-over processes must leave it alone. The record here
 * is how `serve` and its clients tell a kept worker from an ordinary process,
 * find it for the next reply, end it when its owner asks, and never signal a
 * pid that has since been reused by another program.
 */

import { rmSync } from "node:fs";
import { connect } from "node:net";
import {
  endJob,
  realJobKernel,
  TREE_END_WAIT_MS,
  type JobHandle,
  type JobKernel,
} from "./job-object.ts";
import { killProcessGroup, systemClock, type Clock } from "./process-group.ts";
import { readProcessTable } from "./step-reap.ts";

/** How long a kept worker gets to end after the stop request, before SIGKILL. */
export const KEPT_STOP_GRACE_MS = 500;

/** The command-line argument that names a kept worker's record. */
export const KEPT_WORKER_FLAG = "--operad-kept";

/** One kept worker as its owner records it. */
export interface KeptWorkerRecord {
  readonly pid: number;
  /** The random id that is also on the worker's command line. */
  readonly token: string;
  /** The chat (or other owner) the worker answers. */
  readonly scope: string;
  /** What the worker was started with; a different key means another worker. */
  readonly key: string;
  readonly socket: string;
  /** The record itself; filled in when the record is read. */
  readonly meta: string;
  readonly session: string | null;
  readonly startedAt: number;
  readonly lastUsedAt: number;
  /** True while the worker is answering a reply. */
  readonly busy?: boolean | undefined;
}

/** The argument a kept worker carries, so a record's pid can be checked before it is signalled. */
export function keptWorkerArgument(token: string): string {
  return `${KEPT_WORKER_FLAG}=${token}`;
}

/** The job a kept worker holds, named from its record's token (ADR 0041 D8). */
export function keptWorkerJobName(token: string): string {
  return `Global\\operad-kept-${token}`;
}

/** The job a kept worker makes and joins before it starts anything. */
export interface KeptWorkerJob {
  readonly name: string;
  close(): void;
}

/**
 * Makes the kept worker's job and puts this process in it. Undefined when
 * Windows refuses, and then the worker is not kept (ADR 0041 D8).
 */
export function joinKeptWorkerJob(
  token: string,
  options: { readonly kernel?: JobKernel | undefined; readonly pid?: number | undefined } = {},
): KeptWorkerJob | undefined {
  const kernel = options.kernel ?? realJobKernel();
  const pid = options.pid ?? process.pid;
  const name = keptWorkerJobName(token);
  let handle: JobHandle | undefined;
  try {
    handle = kernel.create(name);
    kernel.assign(handle, pid);
  } catch {
    if (handle !== undefined) kernel.close(handle);
    return undefined;
  }
  let closed = false;
  return {
    name,
    close: () => {
      if (closed) return;
      closed = true;
      kernel.close(handle);
    },
  };
}

/** Removes a worker's record and socket; safe when they are already gone. */
export function removeKeptWorker(record: Pick<KeptWorkerRecord, "meta" | "socket">): void {
  rmSync(record.meta, { force: true });
  rmSync(record.socket, { force: true });
}

/** True when `pid` is still the kept worker named by `token`, not a reused pid. */
async function isWorkerProcess(pid: number, token: string): Promise<boolean> {
  const wanted = keptWorkerArgument(token);
  try {
    const rows = await readProcessTable();
    return rows.some((row) => row.pid === pid && row.command.includes(wanted));
  } catch {
    return false;
  }
}

/** Asks a worker to stop over its socket; true when it answered. */
function requestStop(socketPath: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = connect(socketPath);
    const finish = (stopped: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(stopped);
    };
    socket.setTimeout(Math.max(1, timeoutMs));
    socket.once("connect", () => {
      socket.write(`${JSON.stringify({ type: "stop" })}\n`);
      socket.end();
    });
    socket.once("close", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}

export interface StopKeptWorkerOptions {
  readonly clock?: Clock | undefined;
  /** The system this stop is for; a test can ask for the Windows path. */
  readonly platform?: NodeJS.Platform | undefined;
  /** The kernel32 calls a Windows stop uses; a test supplies a fake. */
  readonly jobKernel?: JobKernel | undefined;
  /** How long ending the job may take to leave no live process. */
  readonly treeWaitMs?: number | undefined;
}

/**
 * Ends one kept worker: ask it over its socket, then end what it started. On
 * Windows that is the job named from its token, never a pid (ADR 0041 D8).
 * Answers whether a Windows job was found and ended; with no job the caller
 * has only the worker's own handle left to end it through.
 */
export async function stopKeptWorker(
  record: KeptWorkerRecord,
  options: StopKeptWorkerOptions = {},
): Promise<boolean> {
  const clock = options.clock ?? systemClock;
  const answered = await requestStop(record.socket, KEPT_STOP_GRACE_MS);
  if (answered) {
    // Give the worker its grace to remove the record and leave.
    await clock.sleep(KEPT_STOP_GRACE_MS);
  }
  if ((options.platform ?? process.platform) === "win32") {
    // A worker with no socket still gets the grace before its job is ended.
    if (!answered) await clock.sleep(KEPT_STOP_GRACE_MS);
    const kernel = options.jobKernel ?? realJobKernel();
    const job = kernel.open(keptWorkerJobName(record.token));
    if (job !== undefined) {
      endJob(kernel, job, { waitMs: options.treeWaitMs ?? TREE_END_WAIT_MS });
    }
    removeKeptWorker(record);
    return job !== undefined;
  }
  // A worker that answered may already be gone; a dead one never is signalled.
  if (await isWorkerProcess(record.pid, record.token)) {
    killProcessGroup(record.pid, "SIGTERM");
    await clock.sleep(KEPT_STOP_GRACE_MS);
    if (await isWorkerProcess(record.pid, record.token)) {
      killProcessGroup(record.pid, "SIGKILL");
    }
  }
  removeKeptWorker(record);
  return false;
}
