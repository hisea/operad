import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  openFileWatchCount,
  WINDOWS_NO_JOB_NOTICE,
  watchLauncherNotice,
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

test("a notice the watch missed is reported after one tick of the clock", () => {
  const directory = scratch();
  const notice = join(directory, "fallback");
  const clock = manualClock();
  const warnings: string[] = [];
  const before = openFileWatchCount();
  const stop = watchLauncherNotice(notice, (message) => warnings.push(message), {
    watch: () => () => undefined,
    clock,
    pollMs: 25,
  });
  try {
    expect(clock.pending).toBe(1);
    writeFileSync(notice, "fallback\n");
    expect(warnings).toEqual([]);
    clock.advance(25);
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  } finally {
    stop();
  }
  expect(openFileWatchCount()).toBe(before);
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
  const before = openFileWatchCount();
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
  expect(openFileWatchCount()).toBe(before + 1);
  stop();
  expect(closed).toEqual(opened);
  expect(clock.pending).toBe(0);
  expect(openFileWatchCount()).toBe(before);
  clock.advance(25);
  expect(warnings).toEqual([]);
});
