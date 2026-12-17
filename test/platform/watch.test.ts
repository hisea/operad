import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_POLL_MS,
  openFileWatchCount,
  resolveSubscriptionWatch,
  watchDirectory,
  watchFile,
} from "../../src/platform/index.ts";
import { manualClock } from "../manual-clock.ts";

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the injected watch, timer and period replace the defaults", () => {
  const stop = (): void => undefined;
  const watch = (): (() => void) => stop;
  const repeat = (): (() => void) => stop;
  const resolved = resolveSubscriptionWatch({ pollMs: 7, repeat, watch });
  expect(resolved.pollMs).toBe(7);
  expect(resolved.repeat).toBe(repeat);
  expect(resolved.watch).toBe(watch);
});

test("without options the real watch and the default period are used", () => {
  const resolved = resolveSubscriptionWatch({});
  expect(resolved.pollMs).toBe(DEFAULT_POLL_MS);
  expect(resolved.watch).toBe(watchDirectory);
});

test("a change in the directory is reported with its entry name", async () => {
  const directory = mkdtempSync(join(tmpdir(), "operad-watch-test-"));
  directories.push(directory);
  // The platform may start delivering events a moment after `watch` returns,
  // so the entry is rewritten until the first event arrives.
  const changed = new Promise<string | null>((resolve) => {
    let writes = 0;
    const writer = setInterval(() => {
      writeFileSync(join(directory, "entry.txt"), String((writes += 1)));
    }, 20);
    const stop = watchDirectory(directory, (name) => {
      clearInterval(writer);
      stop();
      resolve(name);
    });
  });
  expect(await changed).toBe("entry.txt");
});

test("watching a missing directory does nothing and can be stopped", () => {
  const stop = watchDirectory(join(tmpdir(), "operad-no-such-directory-xyz"), () => {
    throw new Error("unexpected change");
  });
  expect(() => stop()).not.toThrow();
});

test("watchFile uses the injected clock when no directory event arrives", () => {
  const directory = mkdtempSync(join(tmpdir(), "operad-watch-file-clock-"));
  directories.push(directory);
  const file = join(directory, "settings.json");
  writeFileSync(file, "one");
  const clock = manualClock();
  let changes = 0;
  const before = openFileWatchCount();
  const stop = watchFile(
    file,
    () => {
      changes += 1;
    },
    { watch: () => () => undefined, clock, pollMs: 25 },
  );
  expect(openFileWatchCount()).toBe(before + 1);
  writeFileSync(file, "two changed");
  expect(changes).toBe(0);
  clock.advance(25);
  expect(changes).toBe(1);
  stop();
  expect(openFileWatchCount()).toBe(before);
  clock.advance(25);
  expect(changes).toBe(1);
});

test("watchFile reports nothing on a quiet fallback tick", () => {
  const directory = mkdtempSync(join(tmpdir(), "operad-watch-file-quiet-"));
  directories.push(directory);
  const file = join(directory, "settings.json");
  writeFileSync(file, "one");
  const clock = manualClock();
  let changes = 0;
  const stop = watchFile(
    file,
    () => {
      changes += 1;
    },
    { watch: () => () => undefined, clock, pollMs: 25 },
  );
  clock.advance(25);
  clock.advance(25);
  expect(changes).toBe(0);
  writeFileSync(file, "two changed");
  clock.advance(25);
  expect(changes).toBe(1);
  clock.advance(25);
  expect(changes).toBe(1);
  stop();
});

test("watchFile reports an in-place edit that keeps size and mtime from the directory event", async () => {
  const directory = mkdtempSync(join(tmpdir(), "operad-watch-file-edit-"));
  directories.push(directory);
  const file = join(directory, "settings.json");
  writeFileSync(file, "aaaa");
  const fixed = new Date(1_700_000_000_000);
  utimesSync(file, fixed, fixed);
  const before = statSync(file, { bigint: true });
  let fallbacks = 0;
  let wake: (() => void) | undefined;
  const changed = new Promise<void>((resolve) => {
    wake = resolve;
  });
  const stop = watchFile(
    file,
    () => {
      const resolve = wake;
      wake = undefined;
      resolve?.();
    },
    {
      repeat: () => {
        fallbacks += 1;
        return () => undefined;
      },
    },
  );
  try {
    writeFileSync(file, "bbbb");
    utimesSync(file, fixed, fixed);
    await changed;
    const after = statSync(file, { bigint: true });
    expect(after.ino).toBe(before.ino);
    expect(after.size).toBe(before.size);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    expect(fallbacks).toBe(1);
  } finally {
    stop();
  }
});

test("watchFile re-arms after its directory is replaced", async () => {
  const root = mkdtempSync(join(tmpdir(), "operad-watch-file-rearm-"));
  directories.push(root);
  const folder = join(root, ".operad");
  mkdirSync(folder);
  const file = join(folder, "project.json");
  writeFileSync(file, "one");
  let changes = 0;
  let wake: (() => void) | undefined;
  const nextChange = (): Promise<void> =>
    new Promise((resolve) => {
      wake = resolve;
    });
  const stop = watchFile(
    file,
    () => {
      changes += 1;
      const resolve = wake;
      wake = undefined;
      resolve?.();
    },
    { repeat: () => () => undefined },
  );
  const gone = nextChange();
  rmSync(folder, { recursive: true, force: true });
  await gone;
  const appeared = nextChange();
  mkdirSync(folder);
  writeFileSync(file, "two");
  await appeared;
  const changed = nextChange();
  writeFileSync(file, "three");
  await changed;
  const renamed = nextChange();
  renameSync(folder, join(root, "old-operad"));
  mkdirSync(folder);
  writeFileSync(file, "four");
  await renamed;
  const afterRename = nextChange();
  writeFileSync(file, "five");
  await afterRename;
  expect(changes).toBeGreaterThanOrEqual(5);
  stop();
});
