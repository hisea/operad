import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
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

test("a change in the directory is reported with its entry name", () => {
  const directory = mkdtempSync(join(tmpdir(), "operad-watch-test-"));
  directories.push(directory);
  const clock = manualClock();
  let fire: ((filename: string | null) => void) | undefined;
  let seen: string | null | undefined;
  const stop = watchDirectory(
    directory,
    (name) => {
      seen = name;
    },
    {
      watch: (_path, onChange) => {
        fire = onChange;
        return () => undefined;
      },
      clock,
    },
  );
  try {
    writeFileSync(join(directory, "entry.txt"), "one");
    fire?.("entry.txt");
    expect(seen).toBe("entry.txt");
    clock.advance(25);
    expect(seen).toBe("entry.txt");
  } finally {
    stop();
  }
});

test("watching a missing directory does nothing and can be stopped", () => {
  const root = mkdtempSync(join(tmpdir(), "operad-watch-missing-"));
  directories.push(root);
  const stop = watchDirectory(join(root, "no-such-directory"), () => {
    throw new Error("unexpected change");
  });
  expect(() => stop()).not.toThrow();
});

test("watchDirectory in parent mode waits for a missing directory and re-arms on its replacement", () => {
  const root = mkdtempSync(join(tmpdir(), "operad-watch-parent-"));
  directories.push(root);
  const folder = join(root, "later");
  const fires = new Map<string, (filename: string | null) => void>();
  const clock = manualClock();
  const seen: (string | null)[] = [];
  const stop = watchDirectory(
    folder,
    (name) => {
      seen.push(name);
    },
    {
      parent: true,
      watch: (path, onChange) => {
        fires.set(path, onChange);
        return () => undefined;
      },
      clock,
      pollMs: 25,
    },
  );
  try {
    mkdirSync(folder);
    writeFileSync(join(folder, "entry.txt"), "one");
    fires.get(root)?.("later");
    expect(seen).toEqual([null]);

    fires.get(folder)?.("entry.txt");
    expect(seen).toEqual([null, "entry.txt"]);

    renameSync(folder, join(root, "old"));
    mkdirSync(folder);
    writeFileSync(join(folder, "entry.txt"), "two");
    fires.get(root)?.("later");
    expect(seen).toEqual([null, "entry.txt", null]);

    fires.get(folder)?.("entry.txt");
    expect(seen).toEqual([null, "entry.txt", null, "entry.txt"]);
  } finally {
    stop();
  }
});

test("watchDirectory parent mode uses the injected clock for a missed directory event", () => {
  const directory = mkdtempSync(join(tmpdir(), "operad-watch-parent-clock-"));
  directories.push(directory);
  const clock = manualClock();
  let changes = 0;
  const stop = watchDirectory(
    directory,
    () => {
      changes += 1;
    },
    {
      parent: true,
      watch: () => () => undefined,
      clock,
      pollMs: 25,
    },
  );
  clock.advance(25);
  expect(changes).toBe(0);
  writeFileSync(join(directory, "entry.txt"), "one");
  expect(changes).toBe(0);
  clock.advance(25);
  expect(changes).toBe(1);
  clock.advance(25);
  expect(changes).toBe(1);
  stop();
  clock.advance(25);
  expect(changes).toBe(1);
});

test("watchDirectory parent mode uses the injected clock when a missing directory appears without an event", () => {
  const root = mkdtempSync(join(tmpdir(), "operad-watch-parent-missing-clock-"));
  directories.push(root);
  const folder = join(root, "later");
  const clock = manualClock();
  let changes = 0;
  const stop = watchDirectory(
    folder,
    () => {
      changes += 1;
    },
    { parent: true, watch: () => () => undefined, clock, pollMs: 25 },
  );
  clock.advance(25);
  expect(changes).toBe(0);
  mkdirSync(folder);
  expect(changes).toBe(0);
  clock.advance(25);
  expect(changes).toBe(1);
  clock.advance(25);
  expect(changes).toBe(1);
  stop();
  clock.advance(25);
  expect(changes).toBe(1);
});

test("watchDirectory in parent mode arms the directory before reporting it appeared", () => {
  const root = mkdtempSync(join(tmpdir(), "operad-watch-parent-arm-"));
  directories.push(root);
  const folder = join(root, "later");
  const fires = new Map<string, (filename: string | null) => void>();
  const clock = manualClock();
  let wrote = false;
  let sawInside = false;
  let folderFireAtWrite: ((filename: string | null) => void) | undefined;
  const stop = watchDirectory(
    folder,
    () => {
      if (!wrote && existsSync(folder)) {
        wrote = true;
        folderFireAtWrite = fires.get(folder);
        writeFileSync(join(folder, "inside.txt"), "one");
        folderFireAtWrite?.("inside.txt");
        return;
      }
      if (wrote) sawInside = true;
    },
    {
      parent: true,
      watch: (path, onChange) => {
        fires.set(path, onChange);
        return () => undefined;
      },
      clock,
      pollMs: 25,
    },
  );
  try {
    mkdirSync(folder);
    fires.get(root)?.("later");
    expect(wrote).toBe(true);
    expect(folderFireAtWrite).toBeDefined();
    expect(sawInside).toBe(true);
  } finally {
    stop();
  }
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

test("watchFile fallback re-arms after its directory is replaced when no event arrives", () => {
  const root = mkdtempSync(join(tmpdir(), "operad-watch-file-rearm-clock-"));
  directories.push(root);
  const folder = join(root, ".operad");
  mkdirSync(folder);
  const file = join(folder, "project.json");
  writeFileSync(file, "one");
  const clock = manualClock();
  let changes = 0;
  let opened = 0;
  let closed = 0;
  const stop = watchFile(
    file,
    () => {
      changes += 1;
    },
    {
      watch: () => {
        opened += 1;
        return () => {
          closed += 1;
        };
      },
      clock,
      pollMs: 25,
    },
  );
  expect(opened).toBe(2);
  renameSync(folder, join(root, "old-operad"));
  mkdirSync(folder);
  writeFileSync(file, "two");
  expect(changes).toBe(0);
  clock.advance(25);
  expect(changes).toBe(1);
  expect(closed).toBe(2);
  expect(opened).toBe(4);
  stop();
  expect(closed).toBe(4);
});

test("watchFile fallback re-arms when a missing directory is created without an event", () => {
  const root = mkdtempSync(join(tmpdir(), "operad-watch-file-missing-clock-"));
  directories.push(root);
  const folder = join(root, ".operad");
  const file = join(folder, "project.json");
  const clock = manualClock();
  const fires = new Map<string, (filename: string | null) => void>();
  let changes = 0;
  let opened = 0;
  let closed = 0;
  const stop = watchFile(
    file,
    () => {
      changes += 1;
    },
    {
      watch: (path, onChange) => {
        opened += 1;
        fires.set(path, onChange);
        return () => {
          closed += 1;
        };
      },
      clock,
      pollMs: 25,
    },
  );
  try {
    expect(opened).toBe(1);
    clock.advance(25);
    expect(changes).toBe(0);
    mkdirSync(folder);
    writeFileSync(file, "one");
    expect(changes).toBe(0);
    clock.advance(25);
    expect(changes).toBe(1);
    expect(closed).toBe(1);
    expect(opened).toBe(3);
    expect(fires.has(folder)).toBe(true);
    clock.advance(25);
    expect(changes).toBe(1);
  } finally {
    stop();
  }
});

test("watchFile reports an in-place edit that keeps size and mtime from the directory event", () => {
  const directory = mkdtempSync(join(tmpdir(), "operad-watch-file-edit-"));
  directories.push(directory);
  const file = join(directory, "settings.json");
  writeFileSync(file, "aaaa");
  const fixed = new Date(1_700_000_000_000);
  utimesSync(file, fixed, fixed);
  const before = statSync(file, { bigint: true });
  let fallbacks = 0;
  let changes = 0;
  let fire: ((filename: string | null) => void) | undefined;
  const stop = watchFile(
    file,
    () => {
      changes += 1;
    },
    {
      watch: (watched, onChange) => {
        if (watched === directory) fire = onChange;
        return () => undefined;
      },
      repeat: () => {
        fallbacks += 1;
        return () => undefined;
      },
    },
  );
  try {
    writeFileSync(file, "bbbb");
    utimesSync(file, fixed, fixed);
    fire?.("settings.json");
    expect(changes).toBe(1);
    const after = statSync(file, { bigint: true });
    expect(after.ino).toBe(before.ino);
    expect(after.size).toBe(before.size);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    expect(fallbacks).toBe(1);
  } finally {
    stop();
  }
});

test("watchFile re-arms after its directory is replaced", () => {
  const root = mkdtempSync(join(tmpdir(), "operad-watch-file-rearm-"));
  directories.push(root);
  const folder = join(root, ".operad");
  mkdirSync(folder);
  const file = join(folder, "project.json");
  writeFileSync(file, "one");
  const clock = manualClock();
  const fires = new Map<string, (filename: string | null) => void>();
  let changes = 0;
  let opened = 0;
  let closed = 0;
  const stop = watchFile(
    file,
    () => {
      changes += 1;
    },
    {
      watch: (path, onChange) => {
        opened += 1;
        fires.set(path, onChange);
        return () => {
          closed += 1;
        };
      },
      clock,
      pollMs: 25,
    },
  );
  try {
    expect(opened).toBe(2);
    const oldDirectoryWatch = fires.get(folder);
    expect(oldDirectoryWatch).toBeDefined();
    renameSync(folder, join(root, "old-operad"));
    mkdirSync(folder);
    writeFileSync(file, "two");
    expect(changes).toBe(0);
    clock.advance(25);
    expect(changes).toBe(1);
    expect(closed).toBe(2);
    expect(opened).toBe(4);
    expect(fires.get(folder)).not.toBe(oldDirectoryWatch);
    oldDirectoryWatch?.("project.json");
    expect(changes).toBe(1);
    clock.advance(25);
    expect(changes).toBe(1);
    fires.get(folder)?.("project.json");
    expect(changes).toBe(2);
  } finally {
    stop();
  }
});
