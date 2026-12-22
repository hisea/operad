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
  openWaitHandleCount,
  resolveSubscriptionWatch,
  waitForChange,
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

/** A new folder of this test, removed when the file ends. */
function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), "operad-watch-"));
  directories.push(directory);
  return directory;
}

/** A watch in place of the real one: it counts what is opened and closed, and the test fires it by hand. */
function recordedWatch() {
  const fires = new Map<string, (filename: string | null) => void>();
  const counts = { opened: 0, closed: 0 };
  const watch = (path: string, onChange: (filename: string | null) => void): (() => void) => {
    counts.opened += 1;
    fires.set(path, onChange);
    return () => {
      counts.closed += 1;
    };
  };
  return { fires, counts, watch };
}

/** A watch that delivers no event, so only the timer can find a change. */
const deaf = () => () => undefined;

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
  const directory = temporary();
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
  const root = temporary();
  const stop = watchDirectory(join(root, "no-such-directory"), () => {
    throw new Error("unexpected change");
  });
  expect(() => stop()).not.toThrow();
});

test("watchDirectory in parent mode waits for a missing directory and re-arms on its replacement", () => {
  const root = temporary();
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

test.each([
  {
    missed: "a missed directory event",
    folder: (root: string) => root,
    change: (folder: string) => writeFileSync(join(folder, "entry.txt"), "one"),
  },
  {
    missed: "a missing directory that appears without an event",
    folder: (root: string) => join(root, "later"),
    change: (folder: string) => mkdirSync(folder),
  },
])("watchDirectory parent mode uses the injected clock for $missed", ({ folder, change }) => {
  const directory = folder(temporary());
  const clock = manualClock();
  let changes = 0;
  const stop = watchDirectory(
    directory,
    () => {
      changes += 1;
    },
    { parent: true, watch: deaf, clock, pollMs: 25 },
  );
  clock.advance(25);
  expect(changes).toBe(0);
  change(directory);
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
  const root = temporary();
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

test("watchFile uses the injected clock when no directory event arrives, and is quiet otherwise", () => {
  const directory = temporary();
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
    { watch: deaf, clock, pollMs: 25 },
  );
  expect(openFileWatchCount()).toBe(before + 1);
  clock.advance(25);
  clock.advance(25);
  expect(changes).toBe(0);
  writeFileSync(file, "two changed");
  expect(changes).toBe(0);
  clock.advance(25);
  expect(changes).toBe(1);
  clock.advance(25);
  expect(changes).toBe(1);
  stop();
  expect(openFileWatchCount()).toBe(before);
  clock.advance(25);
  expect(changes).toBe(1);
});

test("watchFile fallback re-arms when a missing directory is created without an event", () => {
  const root = temporary();
  const folder = join(root, ".operad");
  const file = join(folder, "project.json");
  const clock = manualClock();
  const { fires, counts, watch } = recordedWatch();
  let changes = 0;
  const stop = watchFile(
    file,
    () => {
      changes += 1;
    },
    { watch, clock, pollMs: 25 },
  );
  try {
    expect(counts.opened).toBe(1);
    clock.advance(25);
    expect(changes).toBe(0);
    mkdirSync(folder);
    writeFileSync(file, "one");
    expect(changes).toBe(0);
    clock.advance(25);
    expect(changes).toBe(1);
    expect(counts.closed).toBe(1);
    expect(counts.opened).toBe(3);
    expect(fires.has(folder)).toBe(true);
    clock.advance(25);
    expect(changes).toBe(1);
  } finally {
    stop();
  }
});

test("watchFile reports an in-place edit that keeps size and mtime from the directory event", () => {
  const directory = temporary();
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

test("waitForChange ends with the abort error and closes its handles when its signal aborts", async () => {
  const directory = temporary();
  const { counts, watch } = recordedWatch();
  const clock = manualClock();
  const controller = new AbortController();
  const reason = new Error("stop waiting");
  const waiting = waitForChange(directory, "entry.txt", 500, { watch, clock, signal: controller.signal });
  expect(openWaitHandleCount()).toBe(2);
  controller.abort(reason);
  const failed = await waiting.catch((error: unknown) => error);
  expect(failed).toBe(reason);
  expect(openWaitHandleCount()).toBe(0);
  expect(counts).toEqual({ opened: 1, closed: 1 });
});

test("watchFile re-arms after its directory is replaced", () => {
  const root = temporary();
  const folder = join(root, ".operad");
  mkdirSync(folder);
  const file = join(folder, "project.json");
  writeFileSync(file, "one");
  const clock = manualClock();
  const { fires, counts, watch } = recordedWatch();
  let changes = 0;
  const stop = watchFile(
    file,
    () => {
      changes += 1;
    },
    { watch, clock, pollMs: 25 },
  );
  try {
    expect(counts.opened).toBe(2);
    const oldDirectoryWatch = fires.get(folder);
    expect(oldDirectoryWatch).toBeDefined();
    renameSync(folder, join(root, "old-operad"));
    mkdirSync(folder);
    writeFileSync(file, "two");
    expect(changes).toBe(0);
    clock.advance(25);
    expect(changes).toBe(1);
    expect(counts.closed).toBe(2);
    expect(counts.opened).toBe(4);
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
  expect(counts.closed).toBe(4);
});
