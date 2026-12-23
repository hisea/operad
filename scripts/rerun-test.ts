/**
 * scripts/rerun-test.ts <pattern>: runs the server tests whose name matches
 * `pattern` (a regular expression, as `bun test -t` takes it) and passes only
 * when at least one test ran and passed and none failed. It is the rerun the
 * server runs for a test that failed in the check (`checks[].failed.rerun` in
 * `.operad/project.json`).
 *
 * `bun test -t` can end with status 0 when no test matches, and a skipped test
 * is not a pass. So the result is read from bun's junit report, not from its
 * exit status or its printed text. It runs the server tests and, when the
 * folder exists, the desktop's logic tests (`desktop/test/logic`) in `desktop/`,
 * and passes only when at least one test ran and passed and none failed. The
 * run has the check's own rules: the same time limit and a temporary folder per
 * test file, and an entry left in it fails with the leftover status.
 */

import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { CHECK_RUN_ENV, LEFTOVER_PROCESS_EXIT } from "./check-env.ts";
import {
  RunProcessGuard,
  TEST_TIMEOUT_MS,
  leftoverEntries,
  patternMatchesHeavyTest,
  removeScratch,
  reportLeftovers,
  withHeavyLock,
} from "./check.ts";

/** The status `run-tests.sh` and the check use when a test left temporary entries. */
const LEFTOVER_EXIT = 70;

export interface JunitCounts {
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
}

/** Counts the test cases of a junit report by what happened to each. */
export function countJunit(xml: string): JunitCounts {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const found of xml.matchAll(/<testcase\b[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const inner = found[1] ?? "";
    if (/<(?:failure|error)\b/.test(inner)) failed += 1;
    else if (/<skipped\b/.test(inner)) skipped += 1;
    else passed += 1;
  }
  return { passed, failed, skipped };
}

/** Why a run does not count as a pass, or undefined when it does. */
export function rerunProblem(counts: JunitCounts, exitCode: number): string | undefined {
  if (counts.failed > 0) return `${counts.failed} failed`;
  if (counts.passed === 0) {
    return `no test ran and passed (${counts.skipped} skipped or not matched)`;
  }
  if (exitCode !== 0) return `bun test exited ${exitCode}`;
  return undefined;
}

export interface RerunOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly writeError?: ((text: string) => void) | undefined;
  readonly log?: ((line: string) => void) | undefined;
  readonly lockPath?: string | undefined;
  readonly lockClock?: (() => number) | undefined;
  readonly lockWait?: ((ms: number) => Promise<void>) | undefined;
}

/** Runs the tests `pattern` matches and returns the exit status for the rerun. */
export async function rerunTest(pattern: string, options: RerunOptions): Promise<number> {
  const writeError =
    options.writeError ?? ((text: string) => void process.stderr.write(text));
  const reports = mkdtempSync(join(tmpdir(), "operad-rerun-"));
  const scratch = mkdtempSync(join(tmpdir(), "operad-rerun-run-"));
  const testsRoot = join(scratch, "files");
  mkdirSync(testsRoot, { recursive: true });
  const preload = join(import.meta.dir, "test", "per-file-tmpdir.ts");
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.env)) {
    if (value !== undefined) env[name] = value;
  }
  env["TMPDIR"] = scratch;
  env["RUN_TESTS_TMPDIR_ROOT"] = testsRoot;
  // A run id of its own, as the check has: a process the test leaves alive carries it.
  const runId = randomUUID();
  env[CHECK_RUN_ENV] = runId;
  const attempt = async (
    cwd: string,
    name: string,
  ): Promise<{ readonly exitCode: number; readonly counts: JunitCounts }> => {
    const report = join(reports, `${name}.xml`);
    const output = join(reports, `${name}.out`);
    const fd = openSync(output, "w");
    let exitCode = 1;
    try {
      const child = Bun.spawn(
        [
          "bun",
          "test",
          "--timeout",
          String(TEST_TIMEOUT_MS),
          "--preload",
          preload,
          "-t",
          pattern,
          "--reporter=junit",
          `--reporter-outfile=${report}`,
        ],
        { cwd, env, stdin: "ignore", stdout: fd, stderr: fd },
      );
      exitCode = await child.exited;
    } finally {
      closeSync(fd);
    }
    // The text is passed on for the log; the verdict never reads it.
    const text = readFileSync(output, "utf8");
    process.stdout.write(text.endsWith("\n") || text.length === 0 ? text : `${text}\n`);
    let xml = "";
    try {
      xml = readFileSync(report, "utf8");
    } catch {
      writeError("rerun-test: bun wrote no report\n");
    }
    return { exitCode, counts: countJunit(xml) };
  };
  const run = async (): Promise<number> => {
    try {
      let passed = 0;
      let failed = 0;
      let skipped = 0;
      let exitCode = 0;
      const collect = (result: { readonly exitCode: number; readonly counts: JunitCounts }): void => {
        // `bun test -t` exits 1 when nothing matches; only a run that found tests decides the exit code.
        if (result.counts.passed > 0 || result.counts.failed > 0) {
          if (result.exitCode !== 0 && exitCode === 0) exitCode = result.exitCode;
        }
        passed += result.counts.passed;
        failed += result.counts.failed;
        skipped += result.counts.skipped;
      };
      collect(await attempt(options.cwd, "rerun"));
      if (existsSync(join(options.cwd, "desktop", "test", "logic"))) {
        collect(await attempt(join(options.cwd, "desktop"), "rerun-desktop"));
      }
      const leftovers = leftoverEntries(scratch, testsRoot);
      if (leftovers.total > 0) {
        for (const line of leftovers.lines) writeError(`${line}\n`);
        return LEFTOVER_EXIT;
      }
      if (reportLeftovers(await new RunProcessGuard(runId).findLeftovers(), (line) => writeError(`${line}\n`))) {
        return LEFTOVER_PROCESS_EXIT;
      }
      const problem = rerunProblem({ passed, failed, skipped }, exitCode);
      if (problem !== undefined) {
        writeError(`rerun-test: ${pattern} did not pass: ${problem}\n`);
        return 1;
      }
      return 0;
    } finally {
      removeScratch(reports);
      removeScratch(scratch);
    }
  };
  if (!patternMatchesHeavyTest(options.cwd, pattern, options.env)) return await run();
  const log = options.log ?? ((line: string) => console.log(line));
  return await withHeavyLock(async () => {
    log(`rerun-test: running ${pattern}`);
    return await run();
  }, {
    ...(options.lockPath === undefined ? {} : { lockPath: options.lockPath }),
    ...(options.lockClock === undefined ? {} : { clock: options.lockClock }),
    ...(options.lockWait === undefined ? {} : { wait: options.lockWait }),
    log,
  });
}

if (import.meta.main) {
  const pattern = process.argv[2];
  if (pattern === undefined || pattern === "" || process.argv.length > 3) {
    process.stderr.write("usage: bun scripts/rerun-test.ts <pattern>\n");
    process.exitCode = 2;
  } else {
    process.exitCode = await rerunTest(pattern, { cwd: process.cwd(), env: process.env });
  }
}
