import { afterAll, expect, test } from "bun:test";
import type { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  startWindowsProgram,
  WINDOWS_NO_JOB_NOTICE,
  watchLauncherNotice,
} from "../../src/platform/index.ts";
import { manualClock } from "../manual-clock.ts";
import { FakeKernel, useTmpdir } from "./windows-fakes.ts";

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

/** A watcher of a new notice file whose timer the test drives; the test fires the watch itself. */
function watched(before?: string) {
  const directory = scratch();
  const notice = join(directory, "fallback");
  if (before !== undefined) writeFileSync(notice, before);
  const clock = manualClock();
  const warnings: string[] = [];
  const fires = new Map<string, (filename: string | null) => void>();
  const opened: string[] = [];
  const closed: string[] = [];
  const stop = watchLauncherNotice(notice, (message) => warnings.push(message), {
    watch: (path, onChange) => {
      fires.set(path, onChange);
      opened.push(path);
      return () => closed.push(path);
    },
    clock,
    pollMs: 25,
  });
  const fire = (): void => fires.get(dirname(notice))?.("fallback");
  return { notice, clock, warnings, opened, closed, fire, stop };
}

test.each([
  { file: "an existing file", before: "old\n" },
  { file: "a new file", before: undefined },
])("a notice written into $file is reported once when the watch drops every event", ({ before }) => {
  const { notice, clock, warnings, stop } = watched(before);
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
  const { notice, clock, warnings, fire, stop } = watched();
  try {
    writeFileSync(notice, "");
    fire();
    expect(warnings).toEqual([]);
    writeFileSync(notice, "fallback\n");
    clock.advance(25);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
    fire();
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  } finally {
    stop();
  }
});

test("a notice seen by both the event and the tick is reported once", () => {
  const { notice, clock, warnings, fire, stop } = watched();
  try {
    writeFileSync(notice, "fallback\n");
    clock.advance(25);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
    fire();
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  } finally {
    stop();
  }
});

test("stopping closes the notice watch and its timer", () => {
  const { clock, warnings, opened, closed, stop } = watched();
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
  const restore = useTmpdir(root);
  const clock = manualClock();
  let pendingDuringLaunch = 0;
  const kernel = new FakeKernel();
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
    restore();
  }
});
