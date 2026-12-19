import { afterAll, expect, test } from "bun:test";
import type { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  startWindowsProgram,
  WINDOWS_NO_JOB_NOTICE,
  watchLauncherNotice,
  type JobHandle,
  type JobKernel,
} from "../../src/platform/index.ts";
import { manualClock } from "../manual-clock.ts";

const directories: string[] = [];

afterAll(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "operad-launcher-notice-"));
  directories.push(directory);
  return directory;
}

class ClosingKernel implements JobKernel {
  readonly closed: string[] = [];

  create(name: string): JobHandle {
    return { name };
  }
  open(_name: string): JobHandle | undefined {
    return undefined;
  }
  assign(_job: JobHandle, _pid: number): void {}
  terminate(_job: JobHandle): boolean {
    return true;
  }
  members(_job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [];
  }
  close(job: JobHandle): void {
    this.closed.push(job.name);
  }
  isProcessLive(_pid: number): boolean {
    return false;
  }
  taskkillTree(_pid: number): boolean {
    return false;
  }
}

test("a notice written into an existing file is reported once when the watch drops every event", () => {
  const directory = scratch();
  const notice = join(directory, "fallback");
  writeFileSync(notice, "old\n");
  const clock = manualClock();
  const warnings: string[] = [];
  const stop = watchLauncherNotice(notice, (message) => warnings.push(message), {
    watch: () => () => undefined,
    clock,
    pollMs: 25,
  });
  try {
    expect(warnings).toEqual([]);
    writeFileSync(notice, "fallback\n");
    clock.advance(25);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
    clock.advance(25);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  } finally {
    stop();
  }
});

test("a create event before the notice is written is followed by the timer", () => {
  const directory = scratch();
  const notice = join(directory, "fallback");
  const clock = manualClock();
  const warnings: string[] = [];
  const fires = new Map<string, (filename: string | null) => void>();
  const stop = watchLauncherNotice(notice, (message) => warnings.push(message), {
    watch: (path, onChange) => {
      fires.set(path, onChange);
      return () => undefined;
    },
    clock,
    pollMs: 25,
  });
  try {
    writeFileSync(notice, "");
    fires.get(directory)?.("fallback");
    expect(warnings).toEqual([]);
    writeFileSync(notice, "fallback\n");
    clock.advance(25);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
    fires.get(directory)?.("fallback");
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  } finally {
    stop();
  }
});

test("a notice seen by both the event and the tick is reported once", () => {
  const directory = scratch();
  const notice = join(directory, "fallback");
  const clock = manualClock();
  const warnings: string[] = [];
  const fires = new Map<string, (filename: string | null) => void>();
  const stop = watchLauncherNotice(notice, (message) => warnings.push(message), {
    watch: (path, onChange) => {
      fires.set(path, onChange);
      return () => undefined;
    },
    clock,
    pollMs: 25,
  });
  try {
    writeFileSync(notice, "fallback\n");
    clock.advance(25);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
    fires.get(dirname(notice))?.("fallback");
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  } finally {
    stop();
  }
});

test("stopping closes the notice watch and its timer", () => {
  const directory = scratch();
  const notice = join(directory, "fallback");
  const clock = manualClock();
  const opened: string[] = [];
  const closed: string[] = [];
  const warnings: string[] = [];
  const stop = watchLauncherNotice(notice, (message) => warnings.push(message), {
    watch: (path) => {
      opened.push(path);
      return () => closed.push(path);
    },
    clock,
    pollMs: 25,
  });
  expect(opened.length).toBeGreaterThan(0);
  expect(clock.pending).toBe(1);
  stop();
  expect(closed).toEqual(opened);
  expect(clock.pending).toBe(0);
  clock.advance(25);
  expect(warnings).toEqual([]);
});

test("a plain launcher start that throws closes the notice watch and removes its directory", () => {
  const root = scratch();
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = root;
  const clock = manualClock();
  let pendingDuringLaunch = 0;
  const kernel = new ClosingKernel();
  const failedSpawn = (() => {
    pendingDuringLaunch = clock.pending;
    throw new Error("launcher spawn failed");
  }) as unknown as typeof spawn;
  try {
    expect(() =>
      startWindowsProgram({
        program: process.execPath,
        args: ["-e", ""],
        cwd: root,
        env: { ...process.env },
        kernel,
        spawn: failedSpawn,
        clock,
        warn: () => undefined,
      }),
    ).toThrow("launcher spawn failed");
    expect(pendingDuringLaunch).toBeGreaterThan(0);
    expect(clock.pending).toBe(0);
    expect(kernel.closed).toHaveLength(1);
    expect(readdirSync(root)).toEqual([]);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
});
