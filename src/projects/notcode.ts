/**
 * Tells a failed check that is about the task's change from one that is not,
 * and waits for a quiet machine before a second check run.
 *
 * The rules live here:
 * 1. every failed test passed alone: the check passed (handled by commands);
 * 2. a failed test failed alone and its test file, or a file it can reach by
 *    relative imports, is not in the task's change against main: it is not the
 *    task's. A test file the task did not change and no changed file under
 *    `src/` at all is never the task's. For a task that changed `src/`, the
 *    test belongs to the task only when its file is changed, or a changed file
 *    is in the test file's transitive relative-import closure; when the test
 *    file cannot be found, any changed file under `src/` counts;
 * 3. the command hit its time limit, or every failure is a test timeout: wait
 *    for the load below `check.loadLimit`, run once more, and a second such
 *    result waits for a person;
 * 4. a test that times out when run alone below `check.flakyLoadLimit` is the
 *    code and goes to the agent as before.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { machineLoad, type MachineLoad } from "../platform/load.ts";
import { systemClock, type Clock } from "../platform/process-group.ts";

/** The test timeout when the command line names none. */
export const DEFAULT_TEST_TIMEOUT_MS = 30_000;

/** How far below the timeout a failure may end and still count as a timeout. */
export const TEST_TIMEOUT_MARGIN = 0.05;

/** How often the wait for a quiet machine looks at the load again. */
export const LOAD_POLL_MS = 30_000;

/** Test-only: a load reader and a wait in place of the real ones. */
export const notCodeTestHooks: {
  load?: (() => MachineLoad) | undefined;
  wait?: ((ms: number, signal: AbortSignal | undefined) => Promise<boolean>) | undefined;
} = {};

/** The one load reading checks use; tests replace it through `notCodeTestHooks`. */
export function currentLoad(): MachineLoad {
  return (notCodeTestHooks.load ?? machineLoad)();
}

/** The load limit: the setting, else the number of cores. */
export function loadLimitOf(configured: number | undefined, load: MachineLoad): number {
  return configured ?? load.cores;
}

/** The flaky load limit: the setting, else twice the number of cores. */
export function flakyLoadLimitOf(configured: number | undefined, load: MachineLoad): number {
  return configured ?? load.cores * 2;
}

/** True when the machine is too busy to trust a check: load at or above the limit. */
export function isLoaded(load: MachineLoad, configured: number | undefined): boolean {
  return load.load1 >= loadLimitOf(configured, load);
}

export interface FailedTest {
  readonly name: string;
  readonly ms: number;
}

const FAIL_LINE = /^\(fail\) (.+?) \[(\d+(?:\.\d+)?)(ms|s)\]\s*$/;

/** The failed tests a log lists as `(fail) name [time]` lines, each once, with how long it ran. */
export function failedTests(log: string): FailedTest[] {
  const seen = new Map<string, number>();
  for (const line of log.replace(/\r\n/g, "\n").split("\n")) {
    const found = FAIL_LINE.exec(line);
    if (found === null) continue;
    const name = found[1] ?? "";
    const amount = Number(found[2]);
    const ms = found[3] === "s" ? amount * 1000 : amount;
    if (!seen.has(name)) seen.set(name, ms);
  }
  return [...seen].map(([name, ms]) => ({ name, ms }));
}

/** The `--timeout` of a command line in milliseconds; the default when it names none. */
export function testTimeoutOf(line: string | undefined): number {
  const found = /--timeout(?:=|\s+)(\d+)/.exec(line ?? "");
  const ms = found === null ? NaN : Number(found[1]);
  return Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_TEST_TIMEOUT_MS;
}

/** True when the failure list holds at least one test and every one reached the timeout. */
export function allTestTimeouts(
  tests: readonly FailedTest[],
  line: string | undefined,
): boolean {
  if (tests.length === 0) return false;
  const floor = testTimeoutOf(line) * (1 - TEST_TIMEOUT_MARGIN);
  return tests.every((test) => test.ms >= floor);
}

const FILE_HEADER = /^([^\s:]+(?:\.[A-Za-z0-9]+)+):\s*$/;

/** The test file a log names before the failed test's line, when it names one. */
export function failureTestFile(
  log: string,
  name: string,
  match?: string,
): string | undefined {
  const lines = log.replace(/\r\n/g, "\n").split("\n");
  let file: string | undefined;
  let pattern: RegExp | undefined;
  if (match !== undefined) {
    try {
      pattern = new RegExp(match);
    } catch {
      pattern = undefined;
    }
  }
  for (const line of lines) {
    const header = FILE_HEADER.exec(line);
    if (header !== null) {
      const candidate = header[1] ?? "";
      if (
        candidate.includes("/") ||
        /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(candidate) ||
        /\.(?:sh|py|rb)$/.test(candidate)
      ) {
        file = candidate.replace(/^\.\//, "");
      }
    }
    if (line.includes(`(fail) ${name} [`)) return file;
    if (pattern !== undefined) {
      const found = pattern.exec(line);
      if (found !== null && found[1] === name) return file;
    }
  }
  return undefined;
}

function normalizedPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

const IMPORT_PATTERNS = [
  /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
];

const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"];

function resolveLocal(fromFile: string, specifier: string): string | undefined {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base, ...RESOLVE_EXTENSIONS.map((ext) => `${base}${ext}`)];
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && extname(candidate) !== "") return candidate;
    } catch {
      // A path that cannot be read is not a local file.
    }
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    const index = join(base, `index${ext}`);
    if (existsSync(index)) return index;
  }
  return undefined;
}

/**
 * The files a test file can reach through relative imports, or undefined when
 * the file is missing or leaves the repository root.
 */
export function filesReachableFrom(
  root: string,
  testFile: string,
): ReadonlySet<string> | undefined {
  const normalizedRoot = resolve(root);
  const start = resolve(normalizedRoot, testFile);
  const inside = relative(normalizedRoot, start);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) return undefined;
  if (!existsSync(start)) return undefined;
  const seen = new Set<string>([normalizedPath(inside)]);
  const queue: string[] = [start];
  while (queue.length > 0) {
    const file = queue.shift();
    if (file === undefined) break;
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const pattern of IMPORT_PATTERNS) {
      pattern.lastIndex = 0;
      for (const found of text.matchAll(pattern)) {
        const specifier = found[1];
        if (specifier === undefined || !specifier.startsWith(".")) continue;
        const target = resolveLocal(file, specifier);
        if (target === undefined) continue;
        const rel = relative(normalizedRoot, target);
        if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) continue;
        const normalized = normalizedPath(rel);
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        queue.push(target);
      }
    }
  }
  return seen;
}

/**
 * True when a failed test's file, or a file it can reach, is in the task's
 * changed files. An unknown test file is the task's only when `src/` changed.
 */
export function failureBelongsToTask(
  root: string,
  testFile: string | undefined,
  changedFiles: readonly string[],
): boolean {
  const changed = new Set(changedFiles.map(normalizedPath));
  const changedSrc = [...changed].some((file) => file.startsWith("src/"));
  if (testFile === undefined) return changedSrc;
  const path = normalizedPath(testFile);
  if (changed.has(path)) return true;
  const reachable = filesReachableFrom(root, path);
  if (reachable === undefined) return changedSrc;
  for (const file of reachable) {
    if (changed.has(file)) return true;
  }
  return false;
}

/** The failure facts a check run hands to the judge. */
export interface CheckFailureFacts {
  readonly testNames: readonly string[];
  readonly testFailures: readonly FailedTest[];
  readonly testFile?: string | undefined;
  readonly line?: string | undefined;
  readonly aloneRerun: boolean;
  readonly aloneLoad?: MachineLoad | undefined;
}

export interface JudgeOutcome {
  readonly passed: boolean;
  readonly reason: string;
  readonly outcome?: { readonly kind: string } | undefined;
  readonly failure?: CheckFailureFacts | undefined;
}

export type CheckVerdict =
  | { readonly action: "pass" }
  | { readonly action: "code" }
  | {
      readonly action: "wait-code";
      readonly failure: string;
      readonly testName?: string | undefined;
    }
  | {
      readonly action: "wait-untouched";
      readonly failure: string;
      readonly testName?: string | undefined;
    };

/** True when a check result is a command time limit or only test timeouts. */
export function isTimeoutOutcome(outcome: JudgeOutcome): boolean {
  if (outcome.outcome?.kind === "timeout") return true;
  return allTestTimeouts(
    outcome.failure?.testFailures ?? [],
    outcome.failure?.line,
  );
}

/** Judges a failed check result for a task's changed files and the load. */
export function judgeCheck(input: {
  readonly outcome: JudgeOutcome;
  readonly changedFiles: readonly string[];
  readonly root: string;
  readonly load: MachineLoad;
  readonly loadLimit?: number | undefined;
  readonly flakyLoadLimit?: number | undefined;
}): CheckVerdict {
  if (input.outcome.passed) return { action: "pass" };
  const failure = input.outcome.failure;
  const testName = failure?.testNames[0] ?? failure?.testFailures[0]?.name;
  const finalTests = failure?.testFailures ?? [];
  const timedOut = allTestTimeouts(finalTests, failure?.line);
  const commandLimit = input.outcome.outcome?.kind === "timeout";
  const alone = failure?.aloneRerun === true;

  if (alone) {
    const owned = failureBelongsToTask(
      input.root,
      failure.testFile,
      input.changedFiles,
    );
    if (!owned && testName !== undefined) {
      return {
        action: "wait-untouched",
        failure: input.outcome.reason,
        testName,
      };
    }
    if (timedOut || commandLimit) {
      if (!commandLimit) {
        const load = failure.aloneLoad ?? input.load;
        const flakyLimit = flakyLoadLimitOf(input.flakyLoadLimit, load);
        if (load.load1 < flakyLimit) return { action: "code" };
      }
      return {
        action: "wait-code",
        failure: input.outcome.reason,
        ...(testName === undefined ? {} : { testName }),
      };
    }
    return { action: "code" };
  }

  if (commandLimit || timedOut) {
    return {
      action: "wait-code",
      failure: input.outcome.reason,
      ...(testName === undefined ? {} : { testName }),
    };
  }
  return { action: "code" };
}

function delay(clock: Clock, ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  if (signal?.aborted === true) return Promise.resolve(false);
  return new Promise((resolve) => {
    let timer: unknown;
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      if (signal !== undefined) signal.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = (): void => finish(false);
    if (signal !== undefined) signal.addEventListener("abort", onAbort, { once: true });
    timer = clock.setTimeout(() => finish(true), ms);
  });
}

/** Waits until the load is below the limit; false when the signal aborts. */
export async function waitForQuiet(input: {
  readonly loadLimit?: number | undefined;
  readonly clock?: Clock | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<boolean> {
  const clock = input.clock ?? systemClock;
  for (;;) {
    if (input.signal?.aborted === true) return false;
    const load = currentLoad();
    if (!isLoaded(load, input.loadLimit)) return true;
    const hook = notCodeTestHooks.wait;
    if (hook !== undefined) {
      if (!(await hook(LOAD_POLL_MS, input.signal))) return false;
      continue;
    }
    const ok = await delay(clock, LOAD_POLL_MS, input.signal);
    if (!ok) return false;
  }
}
