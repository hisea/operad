/**
 * scripts/stress.ts: run named test files many times to catch a flaky test.
 *
 * Usage: bun scripts/stress.ts <test files or folders...> [--times N] [--parallel P]
 *
 * Installed bun 1.4.3 `bun test --help` offers `--rerun-each=<val>` ("Re-run
 * each test file <NUMBER> times") and `--parallel=<val>` ("Run test files in
 * parallel using N worker processes"). This script uses `--rerun-each` for
 * each file, so every file gets its own report and its own TMPDIR through
 * `scripts/test/per-file-tmpdir.ts`; it runs up to P files at once itself.
 *
 * One lock in the system temporary folder keeps two stress runs apart, and a
 * stress run waits while a check of this checkout is running (the check takes
 * no lock; it is found by its process command and its working directory). It
 * leaves no process or temporary folder behind, also on SIGINT or SIGTERM.
 */

import { existsSync, mkdirSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  readProcessTable,
  runLine,
  withLockFile,
  type ProcessRow,
} from "../src/platform/index.ts";
import { makeTempRoot, removePath } from "./measure/lib.ts";

export const DEFAULT_TIMES = 20;
export const DEFAULT_PARALLEL = 1;
export const STRESS_TEST_TIMEOUT_MS = 30_000;
export const STRESS_LOCK_NAME = "operad-stress.lock";
export const CHECK_POLL_MS = 1_000;
export const STRESS_USAGE =
  "usage: bun scripts/stress.ts <test files or folders...> [--times N] [--parallel P]";

export class StressUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StressUsageError";
  }
}

export class StressAbortError extends Error {
  constructor() {
    super("stress stopped by a signal");
    this.name = "StressAbortError";
  }
}

export interface StressArgs {
  readonly targets: readonly string[];
  readonly times: number;
  readonly parallel: number;
}

function positiveCount(raw: string, option: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new StressUsageError(`${option} wants a whole number of 1 or more, not '${raw}'`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new StressUsageError(`${option} wants a whole number of 1 or more, not '${raw}'`);
  }
  return value;
}

/** Parses the command line: targets, --times N and --parallel P. */
export function parseStressArgs(args: readonly string[]): StressArgs {
  const targets: string[] = [];
  let times = DEFAULT_TIMES;
  let parallel = DEFAULT_PARALLEL;
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? "";
    if (arg === "--times" || arg === "--parallel") {
      const value = args[index + 1];
      if (value === undefined) throw new StressUsageError(`${arg} wants a number`);
      if (arg === "--times") times = positiveCount(value, arg);
      else parallel = positiveCount(value, arg);
      index += 2;
      continue;
    }
    if (arg.startsWith("--times=")) {
      times = positiveCount(arg.slice("--times=".length), "--times");
      index += 1;
      continue;
    }
    if (arg.startsWith("--parallel=")) {
      parallel = positiveCount(arg.slice("--parallel=".length), "--parallel");
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) throw new StressUsageError(`unknown option: ${arg}`);
    targets.push(arg);
    index += 1;
  }
  if (targets.length === 0) throw new StressUsageError("name a test file or folder");
  return { targets, times, parallel };
}

function normalizedDisplay(cwd: string, path: string): string {
  const rel = relative(cwd, path).replaceAll("\\", "/");
  if (rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
  return path.replaceAll("\\", "/");
}

function testFilesIn(directory: string, found: string[]): void {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    throw new StressUsageError(`cannot read folder: ${directory}`);
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      testFilesIn(path, found);
    } else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".test.ts")) {
      found.push(path);
    }
  }
}

/** The test files named by targets, folders expanded and duplicates removed. */
export function planStressFiles(cwd: string, targets: readonly string[]): string[] {
  const root = resolve(cwd);
  const found: string[] = [];
  for (const target of targets) {
    const full = resolve(root, target);
    if (!existsSync(full)) throw new StressUsageError(`no such test file or folder: ${target}`);
    if (statSync(full).isDirectory()) {
      testFilesIn(full, found);
      continue;
    }
    if (!full.endsWith(".test.ts")) {
      throw new StressUsageError(`not a test file: ${target}`);
    }
    found.push(full);
  }
  const unique = [...new Set(found.map((path) => normalizedDisplay(root, path)))];
  unique.sort((left, right) => left.localeCompare(right));
  if (unique.length === 0) throw new StressUsageError("no test files found");
  return unique;
}

/** The arguments passed to one `bun test` invocation for a file. */
export function stressTestArgs(
  file: string,
  times: number,
  preloadPath: string,
): string[] {
  return [
    "test",
    "--timeout",
    String(STRESS_TEST_TIMEOUT_MS),
    "--preload",
    preloadPath,
    "--rerun-each",
    String(times),
    file,
  ];
}

export interface StressFailedTest {
  readonly name: string;
  readonly failures: number;
  readonly firstError: readonly string[];
}

export interface StressFileReport {
  readonly file: string;
  readonly runs: number;
  readonly failures: number;
  readonly failedTests: readonly StressFailedTest[];
  readonly crashLines: readonly string[];
  readonly exitCode: number;
}

const ANSI = /\u001b\[[0-9;]*m/g;
const RUN_HEADER = /\(run #(\d+)\)\s*$/;
const RESULT_LINE = /^\((pass|fail|skip|todo)\) /;
const FAIL_LINE = /^\(fail\) (.+?)(?: \[\d+(?:\.\d+)?m?s\])?\s*$/;
const FAILED_SECTION = /^\d+ tests failed:\s*$/;
const CHECK_RUNNERS = new Set(["bun", "bash", "sh", "node"]);

function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

function outputBoundary(line: string): boolean {
  const trimmed = line.trimStart();
  if (RESULT_LINE.test(trimmed)) return true;
  if (RUN_HEADER.test(trimmed)) return true;
  if (/^bun test v/.test(trimmed)) return true;
  if (/\.(?:test|spec)\.[cm]?[jt]sx?:\s*$/.test(trimmed)) return true;
  return false;
}

function errorLinesBefore(lines: readonly string[], index: number): string[] {
  let start = index;
  for (let at = index - 1; at >= 0; at -= 1) {
    const line = lines[at] ?? "";
    if (outputBoundary(line)) break;
    start = at;
  }
  const block = lines.slice(start, index);
  while (block.length > 0 && (block[0] ?? "").trim() === "") block.shift();
  while (block.length > 0 && (block[block.length - 1] ?? "").trim() === "") block.pop();
  return block;
}

function errorLinesAfter(lines: readonly string[], index: number): string[] {
  const block: string[] = [];
  for (let at = index + 1; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    if (line.trim() === "" || outputBoundary(line)) break;
    if (!/^\s/.test(line)) break;
    block.push(line);
  }
  while (block.length > 0 && (block[block.length - 1] ?? "").trim() === "") block.pop();
  return block;
}

/** Reads one file's bun output: runs, failures and each failed test's first error. */
export function parseStressReport(
  file: string,
  output: string,
  exitCode: number,
): StressFileReport {
  const lines = stripAnsi(output).replace(/\r\n/g, "\n").split("\n");
  let bodyEnd = lines.length;
  for (let index = 0; index < lines.length; index += 1) {
    if (FAILED_SECTION.test((lines[index] ?? "").trim())) {
      bodyEnd = index;
      break;
    }
  }
  let maxRun = 0;
  let sawResult = false;
  let failureCount = 0;
  const failed = new Map<string, { failures: number; firstError: readonly string[] }>();
  for (let index = 0; index < bodyEnd; index += 1) {
    const line = lines[index] ?? "";
    const run = RUN_HEADER.exec(line);
    if (run !== null) {
      const number = Number(run[1]);
      if (Number.isFinite(number) && number > maxRun) maxRun = number;
      continue;
    }
    if (RESULT_LINE.test(line)) sawResult = true;
    if (!line.startsWith("(fail) ")) continue;
    const match = FAIL_LINE.exec(line);
    if (match === null) continue;
    const name = (match[1] ?? "").trim();
    if (name.length === 0) continue;
    failureCount += 1;
    const existing = failed.get(name);
    if (existing === undefined) {
      failed.set(name, {
        failures: 1,
        firstError: [
          ...errorLinesBefore(lines, index),
          ...errorLinesAfter(lines, index),
        ],
      });
    } else {
      existing.failures += 1;
    }
  }
  const failedTests: StressFailedTest[] = [...failed.entries()].map(([name, entry]) => ({
    name,
    failures: entry.failures,
    firstError: entry.firstError,
  }));
  const runs = maxRun > 0 ? maxRun : sawResult ? 1 : 0;
  const failures = failureCount > 0 ? failureCount : exitCode === 0 ? 0 : 1;
  let crashLines: string[] = [];
  if (exitCode !== 0 && failureCount === 0) {
    crashLines = lines.slice();
    while (crashLines.length > 0 && (crashLines[0] ?? "").trim() === "") crashLines.shift();
    while (crashLines.length > 0 && (crashLines[crashLines.length - 1] ?? "").trim() === "") {
      crashLines.pop();
    }
    if (crashLines.length > 20) crashLines = crashLines.slice(-20);
  }
  return { file, runs, failures, failedTests, crashLines, exitCode };
}

/** The lines printed for one file's report. */
export function formatStressReport(report: StressFileReport): string[] {
  const lines = [`stress: ${report.file}: runs ${report.runs}, failures ${report.failures}`];
  for (const test of report.failedTests) {
    lines.push(`stress:   ${test.name}: failed ${test.failures} times`);
    if (test.firstError.length > 0) {
      lines.push("stress:     first failure:");
      for (const line of test.firstError) {
        lines.push(line.length === 0 ? "stress:" : `stress:       ${line}`);
      }
    }
  }
  if (report.exitCode !== 0 && report.failedTests.length === 0) {
    lines.push(`stress:   bun exited ${report.exitCode} with no failed test line`);
    for (const line of report.crashLines) lines.push(`stress:     ${line}`);
  }
  return lines;
}

export interface StressRunCommand {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}

export interface StressRunResult {
  readonly exitCode: number;
  readonly output: string;
}

export type StressFileRunner = (command: StressRunCommand) => Promise<StressRunResult>;

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

async function spawnStressFile(command: StressRunCommand): Promise<StressRunResult> {
  let output = "";
  const logger = {
    path: command.file,
    async write(text: string): Promise<string> {
      output += text;
      return "";
    },
  };
  const line = ["bun", ...command.args].map(shellQuote).join(" ");
  const outcome = await runLine({
    line,
    cwd: command.cwd,
    env: command.env,
    signal: command.signal,
    logger,
  });
  return {
    exitCode: outcome.exitCode ?? 1,
    output,
  };
}

function stringEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** True when a shell or runtime is running check.ts or verify.sh. */
export function isCheckProcess(command: string): boolean {
  const tokens = command.trim().split(/\s+/).filter((token) => token.length > 0);
  const executable = tokens[0];
  if (executable === undefined) return false;
  const name = (executable.split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "");
  if (!CHECK_RUNNERS.has(name)) return false;
  let script: string | undefined;
  for (const token of tokens.slice(1)) {
    if (token.startsWith("-")) continue;
    script = token;
    break;
  }
  return script !== undefined && /(?:^|\/)scripts\/(?:check\.ts|verify\.sh)$/.test(script);
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function defaultProcessCwd(pid: number): string | undefined {
  try {
    const link = `/proc/${pid}/cwd`;
    if (existsSync(link)) return readlinkSync(link);
  } catch {
    // Not Linux, or the process ended.
  }
  try {
    const result = Bun.spawnSync({
      cmd: ["lsof", "-a", "-d", "cwd", "-p", String(pid), "-Fn"],
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    if (result.exitCode !== 0) return undefined;
    for (const line of result.stdout.toString().split("\n")) {
      if (line.startsWith("n")) return line.slice(1).trim();
    }
  } catch {
    // No lsof, or the process ended.
  }
  return undefined;
}

export interface CheckRunningDeps {
  readonly readTable?: (() => Promise<readonly ProcessRow[]>) | undefined;
  readonly processCwd?:
    | ((pid: number) => Promise<string | undefined> | string | undefined)
    | undefined;
}

/** True when a check process is running with this checkout as its working folder. */
export async function checkRunningForCheckout(
  cwd: string,
  deps: CheckRunningDeps = {},
): Promise<boolean> {
  const target = canonicalPath(cwd);
  const rows = await (deps.readTable ?? readProcessTable)();
  const cwdOf = deps.processCwd ?? defaultProcessCwd;
  for (const row of rows) {
    if (row.pid === process.pid) continue;
    if (!isCheckProcess(row.command)) continue;
    const directory = await cwdOf(row.pid);
    if (directory === undefined || directory === "") continue;
    if (canonicalPath(directory) === target) return true;
  }
  return false;
}

/** Waits a real time, waking at once when the signal aborts. */
function abortableDelay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) return Promise.reject(new StressAbortError());
  return new Promise((resolveDelay, rejectDelay) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolveDelay();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      rejectDelay(new StressAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface WaitForCheckOptions {
  readonly checkRunning: () => boolean | Promise<boolean>;
  readonly wait: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
  readonly writeError: (text: string) => void;
  readonly signal?: AbortSignal | undefined;
  readonly pollMs?: number | undefined;
}

/** Waits while a check of this checkout runs, saying once that it waits. */
export async function waitForCheckToEnd(options: WaitForCheckOptions): Promise<void> {
  let told = false;
  for (;;) {
    if (options.signal?.aborted === true) throw new StressAbortError();
    let running: boolean;
    try {
      running = await options.checkRunning();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.writeError(`stress: cannot tell whether a check is running: ${message}\n`);
      return;
    }
    if (!running) return;
    if (!told) {
      told = true;
      options.writeError("stress: waiting for a check of this checkout to end\n");
    }
    await options.wait(options.pollMs ?? CHECK_POLL_MS, options.signal);
  }
}

export interface RunStressOptions {
  readonly cwd: string;
  readonly targets: readonly string[];
  readonly times?: number | undefined;
  readonly parallel?: number | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly runFile?: StressFileRunner | undefined;
  readonly write?: ((text: string) => void) | undefined;
  readonly writeError?: ((text: string) => void) | undefined;
  readonly lockPath?: string | undefined;
  readonly checkRunning?: ((cwd: string) => boolean | Promise<boolean>) | undefined;
  readonly wait?:
    | ((ms: number, signal: AbortSignal | undefined) => Promise<void>)
    | undefined;
  readonly createScratch?: ((prefix: string) => string) | undefined;
  readonly removeScratch?: ((path: string) => void) | undefined;
  readonly preloadPath?: string | undefined;
}

export interface StressOutcome {
  readonly exitCode: number;
  readonly reports: readonly StressFileReport[];
}

/** Runs the stress plan under the one machine-wide lock and returns its reports. */
export async function runStress(options: RunStressOptions): Promise<StressOutcome> {
  const cwd = options.cwd;
  const times = options.times ?? DEFAULT_TIMES;
  const parallel = options.parallel ?? DEFAULT_PARALLEL;
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const writeError =
    options.writeError ?? ((text: string) => void process.stderr.write(text));
  const signal = options.signal;
  const wait = options.wait ?? abortableDelay;
  const checkRunning =
    options.checkRunning ?? ((directory: string) => checkRunningForCheckout(directory));
  const createScratch = options.createScratch ?? ((prefix: string) => makeTempRoot(prefix));
  const removeScratch = options.removeScratch ?? ((path: string) => removePath(path));
  const files = planStressFiles(cwd, options.targets);
  const lockPath = options.lockPath ?? join(realpathSync(tmpdir()), STRESS_LOCK_NAME);
  const preloadPath =
    options.preloadPath ?? join(import.meta.dir, "test", "per-file-tmpdir.ts");
  const runFile = options.runFile ?? spawnStressFile;
  const fallbackSignal = new AbortController().signal;
  let toldLock = false;
  return await withLockFile(
    lockPath,
    async () => {
      await waitForCheckToEnd({
        checkRunning: () => checkRunning(cwd),
        wait,
        writeError,
        signal,
      });
      if (signal?.aborted === true) throw new StressAbortError();
      const scratch = createScratch("operad-stress-");
      const testsRoot = join(scratch, "files");
      const env: Record<string, string> = {
        ...stringEnv(options.env ?? process.env),
        TMPDIR: scratch,
        RUN_TESTS_TMPDIR_ROOT: testsRoot,
      };
      try {
        mkdirSync(testsRoot, { recursive: true });
        const reports: Array<StressFileReport | undefined> = new Array(files.length);
        let next = 0;
        const takeNext = (): number | undefined => {
          while (next < files.length) {
            const index = next;
            next += 1;
            const file = files[index];
            if (file === undefined) continue;
            return index;
          }
          return undefined;
        };
        const worker = async (): Promise<void> => {
          for (;;) {
            if (signal?.aborted === true) return;
            const index = takeNext();
            if (index === undefined) return;
            const file = files[index];
            if (file === undefined) return;
            const command: StressRunCommand = {
              file,
              args: stressTestArgs(file, times, preloadPath),
              cwd,
              env,
              signal: signal ?? fallbackSignal,
            };
            let result: StressRunResult;
            try {
              result = await runFile(command);
            } catch (error) {
              const message = error instanceof Error ? error.stack ?? error.message : String(error);
              result = { exitCode: 1, output: `${message}\n` };
            }
            reports[index] = parseStressReport(file, result.output, result.exitCode);
          }
        };
        const workers: Promise<void>[] = [];
        const count = Math.min(Math.max(1, parallel), files.length);
        for (let index = 0; index < count; index += 1) workers.push(worker());
        await Promise.all(workers);
        const finished: StressFileReport[] = [];
        for (let index = 0; index < files.length; index += 1) {
          const file = files[index] ?? "";
          finished.push(
            reports[index] ?? {
              file,
              runs: 0,
              failures: 0,
              failedTests: [],
              crashLines: [],
              exitCode: 0,
            },
          );
        }
        for (const report of finished) {
          const lines = formatStressReport(report);
          write(`${lines.join("\n")}\n`);
        }
        const failed = finished.some(
          (report) => report.failures > 0 || report.exitCode !== 0,
        );
        return { exitCode: failed ? 1 : 0, reports: finished };
      } finally {
        removeScratch(scratch);
      }
    },
    {
      timeoutMs: Number.POSITIVE_INFINITY,
      label: "stress",
      onLog: (message) => writeError(`${message}\n`),
      wait: async (ms) => {
        if (!toldLock) {
          toldLock = true;
          writeError(`stress: waiting for another stress run to release ${lockPath}\n`);
        }
        await wait(ms, signal);
      },
    },
  );
}

function exitForSignal(signal: NodeJS.Signals): number {
  return signal === "SIGINT" ? 130 : 143;
}

async function main(): Promise<void> {
  let args: StressArgs;
  try {
    args = parseStressArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`stress: ${message}\n${STRESS_USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const controller = new AbortController();
  let stoppedBy: NodeJS.Signals | undefined;
  const stop = (signal: NodeJS.Signals): void => {
    if (stoppedBy !== undefined) return;
    stoppedBy = signal;
    controller.abort();
  };
  const onInt = (): void => stop("SIGINT");
  const onTerm = (): void => stop("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  try {
    const outcome = await runStress({
      cwd: process.cwd(),
      targets: args.targets,
      times: args.times,
      parallel: args.parallel,
      signal: controller.signal,
    });
    process.exitCode = stoppedBy === undefined ? outcome.exitCode : exitForSignal(stoppedBy);
  } catch (error) {
    if (error instanceof StressAbortError || stoppedBy !== undefined) {
      process.exitCode = stoppedBy === undefined ? 130 : exitForSignal(stoppedBy);
    } else if (error instanceof StressUsageError) {
      process.stderr.write(`stress: ${error.message}\n`);
      process.exitCode = 2;
    } else {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      process.stderr.write(`stress: ${message}\n`);
      process.exitCode = 1;
    }
  } finally {
    process.removeListener("SIGINT", onInt);
    process.removeListener("SIGTERM", onTerm);
  }
}

if (import.meta.main) await main();
