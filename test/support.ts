/** Scratch directories, file and process waits, and a free port, for a test only. */

import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { listEnvCarriers, systemClock, watchDirectory } from "../src/platform/index.ts";

/**
 * Every root one process made, and the ones a test asked to clean itself.
 * `bun test --isolate` loads this module again for every file in one process,
 * so the record lives on `globalThis`: a root made under one module registry
 * is still removed by the cleanup a file calls at its end.
 */
interface TempRootBook {
  readonly all: Set<string>;
  readonly tracked: string[];
}

const BOOK = Symbol.for("operad.testing.tempRoots");

function isBook(value: unknown): value is TempRootBook {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "all") instanceof Set &&
    Array.isArray(Reflect.get(value, "tracked"))
  );
}

function book(): TempRootBook {
  const found: unknown = Reflect.get(globalThis, BOOK);
  if (isBook(found)) return found;
  const made: TempRootBook = { all: new Set<string>(), tracked: [] };
  Reflect.set(globalThis, BOOK, made);
  return made;
}

/** Whether a scratch directory is removed by `cleanupTempRoots`. */
export interface TempRootOptions {
  /** Register it for cleanup; true by default. A test that removes its own root sets false. */
  readonly track?: boolean | undefined;
}

/**
 * A scratch directory under the OS temporary directory, removed by
 * `cleanupTempRoots`. It is outside the repository, so a file a test leaves
 * behind is never in a tree that tools search.
 */
export async function tempRoot(
  prefix = "operad-test-",
  options: TempRootOptions = {},
): Promise<string> {
  const root = await mkdtemp(`${realpathSync(tmpdir())}/${prefix}`);
  const made = book();
  made.all.add(root);
  if (options.track !== false) made.tracked.push(root);
  return root;
}

/**
 * `tempRoot` for a test that cannot await: the directory is registered for
 * `cleanupTempRoots` too, so a file that calls it has `afterAll(cleanupTempRoots)`.
 */
export function tempRootSync(prefix = "operad-test-"): string {
  const root = mkdtempSync(`${realpathSync(tmpdir())}/${prefix}`);
  const made = book();
  made.all.add(root);
  made.tracked.push(root);
  return root;
}

/** A second name for a scratch directory under the OS temporary directory. */
export function osTempRoot(prefix = "operad-test-"): Promise<string> {
  return tempRoot(prefix);
}

/** Every scratch directory this test process made and has not cleaned. */
export function tempRoots(): readonly string[] {
  return [...book().tracked];
}

async function unlock(path: string): Promise<void> {
  try {
    await chmod(path, 0o700);
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) await unlock(`${path}/${entry.name}`);
    }
  } catch {
    // The path may already be gone, or not be a directory.
  }
}

/** Removes one root, unlocking a directory a timed-out test left read-only. */
async function removeRoot(root: string): Promise<void> {
  try {
    await rm(root, { recursive: true, force: true });
  } catch {
    // A test that timed out can leave a directory it locked; unlock and retry.
    await unlock(root);
    await rm(root, { recursive: true, force: true });
  }
}

/** How many late writes a root may survive: a child that ended may still write once. */
const LATE_WRITES = 5;

/**
 * Removes every scratch directory this process made, tracked or not: a file
 * calls this at its end, so nothing it made outlives it. A child that ended
 * with its command can still write into a root it was given, so a root it
 * recreates is removed again for a moment before this returns.
 */
export async function cleanupTempRoots(): Promise<void> {
  const made = book();
  const roots = [...new Set([...made.tracked, ...made.all])];
  made.tracked.length = 0;
  made.all.clear();
  for (const root of roots) await removeRoot(root);
  for (let attempt = 0; attempt < LATE_WRITES; attempt += 1) {
    await systemClock.sleep(100);
    const back = roots.filter((root) => existsSync(root));
    if (back.length === 0) return;
    for (const root of back) await removeRoot(root);
  }
}

/** Resolves when the file exists, woken by the armed directory watch. */
export async function waitForFile(path: string): Promise<void> {
  while (!existsSync(path)) {
    await waitForEntry(dirname(path), () => existsSync(path));
  }
}

/**
 * Arms the watch, then checks `ready`; every re-arm is followed by a report so
 * the check runs again. A missing folder is watched through its nearest
 * existing ancestor until it is created or renamed into place.
 */
async function waitForEntry(directory: string, ready: () => boolean): Promise<void> {
  await new Promise<void>((resolve) => {
    let stopped = false;
    let stop = (): void => undefined;
    const finish = (): void => {
      if (stopped || !ready()) return;
      stopped = true;
      stop();
      resolve();
    };
    stop = watchDirectory(
      directory,
      () => {
        // Check `ready()` on any event in the directory: on macOS FSEvents may
        // coalesce sibling writes under another entry's name and advance the
        // directory signature past our target file before the fallback runs.
        finish();
      },
      { parent: true },
    );
    finish();
  });
}

/** True for a pid a test may signal: a finite integer above 1 (never 0, 1 or a group). */
export function signalable(pid: number | undefined): pid is number {
  return pid !== undefined && Number.isInteger(pid) && pid > 1;
}

/** The one checked pid parser, naming where the value came from when it is refused. */
export function checkedPid(value: unknown, source: string): number {
  const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  const pid = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!signalable(pid)) {
    const shown = typeof value === "string" ? JSON.stringify(value) : String(value);
    throw new Error(`${source} gave ${shown}, which is not an integer above 1`);
  }
  return pid;
}

/** The pid a file holds, when it holds one a test may signal. */
export function pidValue(text: string, source = "the pid text"): number | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  return checkedPid(trimmed, source);
}

/** Reads a pid from the file, refusing content that is not an integer above 1. */
function readPidFile(path: string): number | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  return pidValue(text, `the pid file ${path}`);
}

/**
 * Resolves with the pid a process wrote to `path`, once the file holds one.
 * The file may exist empty before its write, so existence is not enough.
 */
export async function waitForPid(path: string): Promise<number> {
  for (;;) {
    const pid = readPidFile(path);
    if (pid !== undefined) return pid;
    await waitForEntry(dirname(path), () => {
      try {
        return readPidFile(path) !== undefined;
      } catch {
        return true;
      }
    });
  }
}

/** True while `kill -0` finds the pid: a zombie its parent has not reaped still counts. */
export function alive(pid: number): boolean {
  const valid = checkedPid(pid, "alive");
  try {
    process.kill(valid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves when the pid is gone. There is no pid event to wait on, so this
 * looks on a short bound. On timeout it throws with `ps -o stat,ppid`, so a
 * zombie is told from a live process.
 */
export async function waitForGone(pid: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (alive(pid)) {
    if (Date.now() >= deadline) {
      const ps = Bun.spawnSync(["ps", "-o", "stat,ppid", "-p", String(pid)], { env: process.env });
      throw new Error(
        `pid ${pid} still present after ${timeoutMs} ms; ps -o stat,ppid: ${ps.stdout.toString().trim()}`,
      );
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, 10));
  }
}

/**
 * Kills every process whose environment holds `name=value` and resolves when
 * none is left. A test calls it before it removes a folder its children write
 * in: what a child started in a group of its own, such as a kept worker, is
 * not reached by that child's group kill. A process started during one round is
 * found by the next. The value has no space; see `listEnvCarriers`.
 */
export async function endEnvCarriers(name: string, value: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pids = (await listEnvCarriers(name, value)).filter(signalable);
    if (pids.length === 0) return;
    if (Date.now() >= deadline) {
      throw new Error(`processes with ${name}=${value} still run after ${timeoutMs} ms: ${pids.join(", ")}`);
    }
    for (const pid of pids) {
      const valid = checkedPid(pid, "the marked process");
      try {
        process.kill(valid, "SIGKILL");
      } catch {
        // It ended after the listing.
      }
    }
    for (const pid of pids) await waitForGone(pid, Math.max(1, deadline - Date.now()));
  }
}

/**
 * Resolves when `predicate` holds, without waiting out a fixed sleep. The
 * timer only bounds the wait; it never decides when to look again.
 */
export async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 2000,
  stepMs = 10,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("timed out waiting for a condition");
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, stepMs));
  }
}

/** Makes a directory and every parent, for a test that writes a file next. */
export async function makeDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

export { manualClock, type ManualClock } from "./manual-clock.ts";
