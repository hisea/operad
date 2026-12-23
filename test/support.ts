/** Scratch directories, file and process waits, and a free port, for a test only. */

import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import {
  listEnvCarriers,
  systemClock,
  waitForChange,
  type WaitForChangeOptions,
} from "../src/platform/index.ts";
import { readProcessTable } from "../src/platform/step-reap.ts";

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

/**
 * Resolves when the file exists, woken by the directory watch or looked again
 * every 100 ms so a missed event does not leave the wait hanging.
 */
export async function waitForFile(
  path: string,
  options: WaitForChangeOptions = {},
): Promise<void> {
  while (!existsSync(path)) {
    await waitForChange(dirname(path), basename(path), 100, options);
  }
}

/** Reads a file's text, or undefined while it is missing or empty. */
function readContent(path: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  return text.trim().length === 0 ? undefined : text;
}

/**
 * Resolves with the file's text once it holds content, not when it was only
 * created empty. Looks again every 100 ms as well as on the watch.
 */
export async function waitForContent(
  path: string,
  options: WaitForChangeOptions = {},
): Promise<string> {
  for (;;) {
    const text = readContent(path);
    if (text !== undefined) return text;
    await waitForChange(dirname(path), basename(path), 100, options);
  }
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
export async function waitForPid(
  path: string,
  options: WaitForChangeOptions = {},
): Promise<number> {
  for (;;) {
    const pid = readPidFile(path);
    if (pid !== undefined) return pid;
    await waitForChange(dirname(path), basename(path), 100, options);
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

/** The process group of a live pid, from `ps`; undefined when the pid is gone. */
export function groupOf(pid: number): number | undefined {
  const ps = Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(checkedPid(pid, "groupOf"))], {
    env: process.env,
  });
  const found = Number(ps.stdout.toString().trim());
  return ps.exitCode === 0 && Number.isInteger(found) && found > 0 ? found : undefined;
}

/**
 * Resolves when no process is left in the group, a zombie not yet reaped
 * included. A run's sentinel and the helper beside it end a moment after the
 * line they ran, so a test that leaves them for the check to find waits here.
 * There is no event to wait on for the end of a group that is not this process's
 * child (as for a pid, see `waitForGone`), so this looks on a short bound and
 * throws when the group is still there.
 */
export async function waitForGroupGone(pgid: number, timeoutMs = 5000): Promise<void> {
  const valid = checkedPid(pgid, "waitForGroupGone");
  const present = (): boolean => {
    try {
      process.kill(-valid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + timeoutMs;
  while (present()) {
    if (Date.now() >= deadline) {
      throw new Error(`process group ${valid} still present after ${timeoutMs} ms`);
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, 10));
  }
}

/**
 * Kills every process whose environment holds `name=value` and resolves when
 * none is left. A test calls it before it removes a folder its children write
 * in: what a child started in a group of its own, such as a detached process, is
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
 * Kills, by group and with KILL, every process whose command names `folder`,
 * with all that shares its group: a shell that traps TERM leaves no child. For
 * a test's cleanup, so it works when the test failed before reading a pid.
 */
/**
 * Settings for the home of a real `operad serve`: its one agent has no way to
 * say its models, so the server asks no program of this computer at its start.
 */
export const NO_QUESTION_AGENTS = JSON.stringify({ agents: { radian: {} } });

export async function killGroupsNaming(folder: string): Promise<void> {
  const rows = await readProcessTable();
  const own = rows.find((row) => row.pid === process.pid)?.pgid;
  const groups = new Set(
    rows.filter((row) => row.command.includes(folder) && row.pgid > 1 && row.pgid !== own).map((row) => row.pgid),
  );
  for (const group of groups) {
    try {
      process.kill(-group, "SIGKILL");
    } catch {
      // It ended after the listing.
    }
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
