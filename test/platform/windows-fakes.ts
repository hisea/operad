/** What the tests of the Windows paths share: a stand-in for kernel32 jobs and the clean-up around it. */

import type { JobHandle, JobKernel } from "../../src/platform/index.ts";
import { checkedPid } from "../support.ts";

class FakeJob {
  readonly members = new Map<number, string | undefined>();
  terminated = false;
  closed = false;
}

/** A kernel32 stand-in: jobs, their members and which pids are alive. */
export class FakeKernel implements JobKernel {
  readonly jobs = new Map<string, FakeJob>();
  readonly live = new Set<number>();
  readonly taskkills: number[] = [];
  readonly created: string[] = [];
  /** The names of the jobs ended and closed, one for each call. */
  readonly terminated: string[] = [];
  readonly closed: string[] = [];
  readonly calls: string[] = [];
  readonly #realProcesses: boolean;
  readonly #createFails: boolean;

  constructor(options: { readonly realProcesses?: boolean; readonly createFails?: boolean } = {}) {
    this.#realProcesses = options.realProcesses === true;
    this.#createFails = options.createFails === true;
  }

  create(name: string): JobHandle {
    if (this.#createFails) throw new Error("no job");
    this.created.push(name);
    this.jobs.set(name, new FakeJob());
    return { name };
  }

  open(name: string): JobHandle | undefined {
    this.calls.push("open");
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(job: JobHandle, pid: number): void {
    this.calls.push("assign");
    const found = this.jobs.get(job.name);
    if (found === undefined) throw new Error("no job");
    found.members.set(pid, undefined);
    this.live.add(pid);
  }

  terminate(job: JobHandle): boolean {
    this.terminated.push(job.name);
    const found = this.jobs.get(job.name);
    if (found === undefined) return false;
    found.terminated = true;
    for (const pid of found.members.keys()) this.live.delete(pid);
    return true;
  }

  members(job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    const found = this.jobs.get(job.name);
    if (found === undefined || found.terminated) return [];
    return [...found.members].map(([pid, image]) => ({ pid, image }));
  }

  close(job: JobHandle): void {
    this.calls.push("close");
    this.closed.push(job.name);
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.closed = true;
  }

  isProcessLive(pid: number): boolean {
    if (this.live.has(pid)) return true;
    if (!this.#realProcesses) return false;
    const valid = checkedPid(pid, "the fake kernel pid");
    try {
      process.kill(valid, 0);
      return true;
    } catch {
      return false;
    }
  }

  taskkillTree(pid: number): boolean {
    this.taskkills.push(pid);
    const wasLive = this.live.delete(pid);
    if (!this.#realProcesses) return wasLive;
    const valid = checkedPid(pid, "the fake kernel pid");
    try {
      process.kill(valid, "SIGKILL");
      return true;
    } catch {
      return wasLive;
    }
  }

  setImage(pid: number, image: string): void {
    for (const job of this.jobs.values()) {
      if (job.members.has(pid)) job.members.set(pid, image);
    }
  }
}

/** Kills what is left of the processes a test started. */
export function killLeft(...pids: readonly (number | undefined)[]): void {
  for (const pid of pids) {
    if (pid === undefined) continue;
    try {
      process.kill(checkedPid(pid, "a pid a test started"), "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/** Points TMPDIR at `directory` until the returned function is called. */
export function useTmpdir(directory: string): () => void {
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = directory;
  return () => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  };
}
