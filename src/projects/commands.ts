/**
 * Running prepare and check commands. A check command is a shell line, or a
 * line with how a failed test is found in its log and run again alone (kept
 * from the old repository). Output goes to a capped log.
 */

import { closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import type { MachineLoad } from "../platform/load.ts";
import { runLine, type Clock, type LineOutcome } from "../platform/index.ts";
import { messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import {
  createProjectLogger,
  LOG_HEAD_BYTES,
  LOG_TAIL_BYTES,
  type CapLogOptions,
  type ProjectLogger,
} from "./log.ts";
import {
  recordRerunPasses,
  trackFlakyTests,
} from "./flaky.ts";
import type { Task } from "../tasks/types.ts";
import type { CheckCommand, FailedRerun } from "./settings.ts";
import {
  currentLoad,
  failedTests,
  failureTestFile,
  type CheckFailureFacts,
} from "./notcode.ts";

/** The exit status a prepare command uses to say there is nothing to do. */
export const PREPARE_NOTHING_EXIT = 10;

/** Markers a prepare command may print to say there is nothing to do. */
export const PREPARE_NOTHING_MARKERS: readonly string[] = [
  "NOTHING_TO_DO",
  "NOTHING_TO_REPORT",
];

/** The exit status `run-tests.sh` uses when a test left temporary entries. */
export const LEFTOVER_EXIT = 70;

/** The line drawn in a check log before a rerun. */
export const RERUN_SEPARATOR = "===== check failed; running it once more =====";

/** The default note when a leftover exit status has no readable line. */
const LEFTOVER_MESSAGE = "the test run left entries in its temporary directory";

const LEFTOVER_LINE =
  /^run-tests: (?:.+ left \d+ entries? in its temporary directory|entries outside a test file's temporary directory|the tests left \d+ entries? in the temporary directory); a test removes what it makes[.:]/;

/** The first line of `text` that reports a test run's leftover, or undefined. */
export function leftoverFailure(text: string): string | undefined {
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (LEFTOVER_LINE.test(line)) return line;
  }
  return undefined;
}

function lastNonEmptyLine(text: string): string {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  return lines[lines.length - 1]?.trim() ?? "";
}

/** `text` inside single quotes, safe for `sh -c`. */
export function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * A regex that matches exactly one test. A failure line joins describe blocks
 * with " > ", while bun's `-t` matches names joined with a space.
 */
export function anchoredPattern(name: string): string {
  const joined = name.replace(/ > /g, " ");
  return `^${joined.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`;
}

/** The rerun command for one failed test. */
export function rerunCommand(template: string, name: string): string {
  return template.replace(/\{(name|pattern)\}/g, (_, kind: string) =>
    shellQuote(kind === "name" ? name : anchoredPattern(name)),
  );
}

/** The failed test names `failed.match` finds in `text`, each once, in order. */
export function failedNames(failed: FailedRerun, text: string): string[] {
  const names = new Set<string>();
  for (const found of text.matchAll(new RegExp(failed.match, "gm"))) {
    const name = found[1];
    if (name !== undefined && name.length > 0) names.add(name);
  }
  return [...names];
}

/** Reads the log from `offset` on; a log that was capped is read whole. */
export function readSince(path: string | undefined, offset: number): string {
  if (path === undefined) return "";
  try {
    const fd = openSync(path, "r");
    try {
      const size = fstatSync(fd).size;
      const start = offset > 0 && offset <= size ? offset : 0;
      if (size <= start) return "";
      const buffer = Buffer.allocUnsafe(size - start);
      let read = 0;
      while (read < buffer.length) {
        const count = readSync(fd, buffer, read, buffer.length - read, start + read);
        if (count === 0) break;
        read += count;
      }
      return buffer.subarray(0, read).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

async function logMark(logger: ProjectLogger): Promise<number> {
  if (logger.writtenBytes !== undefined) return logger.writtenBytes();
  try {
    return statSync(logger.path).size;
  } catch {
    return 0;
  }
}

async function logSince(logger: ProjectLogger, mark: number): Promise<string> {
  if (logger.readFrom !== undefined) return logger.readFrom(mark);
  return readSince(logger.path, mark);
}

function readLog(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

export interface CommandOutcome {
  readonly passed: boolean;
  /** Why the command failed, when it did. */
  readonly reason: string;
  readonly log: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly stalled: boolean;
  readonly cancelled: boolean;
  readonly tail: readonly string[];
  /** The reason kind: exit, timeout, stall, signal, spawn, cancelled. */
  readonly kind: "exit" | "timeout" | "stall" | "signal" | "spawn" | "cancelled" | "pass";
}

export interface RunLinePayload {
  readonly line: string;
  readonly cwd: string;
  readonly logger: ProjectLogger;
  readonly timeoutSecs?: number | undefined;
  readonly stallSecs?: number | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly signal: AbortSignal;
  readonly timerClock?: Clock | undefined;
  /** Replaces the local line, so a worker node runs the same command. */
  readonly runner?: ((payload: RunLinePayload) => Promise<CommandOutcome>) | undefined;
}

function stringEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string> | undefined {
  if (env === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** Runs one shell line and classifies its outcome. */
export async function runCommandLine(payload: RunLinePayload): Promise<CommandOutcome> {
  let outcome: LineOutcome;
  try {
    const env = stringEnv(payload.env);
    outcome = await runLine({
      line: payload.line,
      cwd: payload.cwd,
      ...(env === undefined ? {} : { env }),
      ...(payload.timeoutSecs === undefined
        ? {}
        : { timeoutMs: payload.timeoutSecs * 1000 }),
      ...(payload.stallSecs === undefined ? {} : { stallMs: payload.stallSecs * 1000 }),
      signal: payload.signal,
      logger: payload.logger,
      ...(payload.timerClock === undefined ? {} : { clock: payload.timerClock }),
    });
  } catch (error) {
    const reason = messageOf(error);
    await payload.logger.write(`${reason}\n`);
    return {
      passed: false,
      reason,
      log: payload.logger.path,
      exitCode: null,
      signal: null,
      timedOut: false,
      stalled: false,
      cancelled: false,
      tail: [reason],
      kind: "spawn",
    };
  }
  const log = payload.logger.path;
  if (outcome.cancelled) {
    return {
      passed: false,
      reason: "cancelled",
      log,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      timedOut: false,
      stalled: false,
      cancelled: true,
      tail: outcome.tail,
      kind: "cancelled",
    };
  }
  if (outcome.spawnError !== undefined) {
    return {
      passed: false,
      reason: outcome.spawnError,
      log,
      exitCode: null,
      signal: null,
      timedOut: false,
      stalled: false,
      cancelled: false,
      tail: outcome.tail,
      kind: "spawn",
    };
  }
  if (outcome.stalled) {
    const reason = `check wrote nothing${
      payload.stallSecs === undefined ? "" : ` for ${payload.stallSecs}s`
    }${outcome.tail.length === 0 ? "" : `; last lines: ${outcome.tail.slice(-8).join("\n")}`}`;
    return {
      passed: false,
      reason,
      log,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      timedOut: false,
      stalled: true,
      cancelled: false,
      tail: outcome.tail,
      kind: "stall",
    };
  }
  if (outcome.timedOut) {
    return {
      passed: false,
      reason: `the command was stopped${
        payload.timeoutSecs === undefined ? "" : ` after ${payload.timeoutSecs}s`
      }`,
      log,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      timedOut: true,
      stalled: false,
      cancelled: false,
      tail: outcome.tail,
      kind: "timeout",
    };
  }
  if (outcome.exitCode === 0) {
    return {
      passed: true,
      reason: "",
      log,
      exitCode: 0,
      signal: null,
      timedOut: false,
      stalled: false,
      cancelled: false,
      tail: outcome.tail,
      kind: "pass",
    };
  }
  const reason =
    outcome.exitCode === null
      ? `the command was killed by ${outcome.signal ?? "a signal"}`
      : `the command exited ${outcome.exitCode}`;
  return {
    passed: false,
    reason,
    log,
    exitCode: outcome.exitCode,
    signal: outcome.signal,
    timedOut: false,
    stalled: false,
    cancelled: false,
    tail: outcome.tail,
    kind: outcome.exitCode === null ? "signal" : "exit",
  };
}

export interface PrepareResult {
  readonly kind: "ready" | "nothing" | "failed";
  readonly answer?: string | undefined;
  readonly reason?: string | undefined;
  readonly log?: string | undefined;
  readonly line?: string | undefined;
}

/** Recognizes a prepare command's answer that there is nothing to do. */
export function prepareNothingAnswer(
  text: string,
  exitCode: number | null,
): { readonly nothing: true; readonly answer: string } | { readonly nothing: false } {
  if (exitCode !== null && exitCode !== 0 && exitCode !== PREPARE_NOTHING_EXIT) {
    return { nothing: false };
  }
  const last = lastNonEmptyLine(text);
  if (exitCode === PREPARE_NOTHING_EXIT) {
    return { nothing: true, answer: last.length > 0 ? last : "nothing to do" };
  }
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (const marker of PREPARE_NOTHING_MARKERS) {
    const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`^${escaped}(?:\\s*[:|-]\\s*(.*))?$`, "i");
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index] ?? "";
      const found = pattern.exec(line);
      if (found === null) continue;
      const given = found[1]?.trim();
      if (given !== undefined && given.length > 0) {
        return { nothing: true, answer: given };
      }
      const after = lines[index + 1]?.trim();
      if (after !== undefined && after.length > 0) {
        return { nothing: true, answer: after };
      }
      const before = index > 0 ? lines[index - 1]?.trim() : undefined;
      return {
        nothing: true,
        answer: before !== undefined && before.length > 0 ? before : "nothing to do",
      };
    }
  }
  return { nothing: false };
}

export interface RunPrepareOptions {
  readonly cwd: string;
  readonly commands: readonly string[];
  readonly logDirectory: string;
  readonly logName: string;
  readonly timeoutSecs: number;
  readonly stallSecs?: number | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly logCap?: CapLogOptions | undefined;
  /** The clock a command's timeout and stall timers read; defaults to the system clock. */
  readonly timerClock?: Clock | undefined;
  /** Whether a prepare command may answer that there is nothing to do. */
  readonly readNothingAnswer?: boolean | undefined;
  /** Writes here instead of to a log of its own. */
  readonly logger?: ProjectLogger | undefined;
  /** Replaces the local line, so a worker node runs the same command. */
  readonly runner?: ((payload: RunLinePayload) => Promise<CommandOutcome>) | undefined;
}

/** Runs prepare commands in order; the first failure or nothing-to-do answer stops them. */
export async function runPrepareCommands(options: RunPrepareOptions): Promise<PrepareResult> {
  const logger =
    options.logger ?? (await createProjectLogger(options.logDirectory, options.logName, options.logCap));
  const signal = options.signal ?? new AbortController().signal;
  const readNothing = options.readNothingAnswer ?? true;
  for (const line of options.commands) {
    if (signal.aborted) {
      await logger.cap();
      return { kind: "failed", reason: "cancelled", log: logger.path, line };
    }
    const start = await logMark(logger);
    const run = options.runner ?? runCommandLine;
    const outcome = await run({
      line,
      cwd: options.cwd,
      logger,
      timeoutSecs: options.timeoutSecs,
      ...(options.stallSecs === undefined ? {} : { stallSecs: options.stallSecs }),
      ...(options.env === undefined ? {} : { env: options.env }),
      signal,
      ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
    });
    const output = await logSince(logger, start);
    const maySayNothing =
      outcome.kind === "pass" ||
      (outcome.kind === "exit" && outcome.exitCode === PREPARE_NOTHING_EXIT);
    if (maySayNothing) {
      const nothing = prepareNothingAnswer(output, outcome.exitCode);
      if (nothing.nothing) {
        if (readNothing) {
          await logger.cap();
          return { kind: "nothing", answer: nothing.answer, log: logger.path, line };
        }
        // A gate or a later prepare round runs every prepare command; a
        // command that says there is nothing to do is just done.
        continue;
      }
    }
    if (outcome.passed) continue;
    await logger.cap();
    return {
      kind: "failed",
      reason: `prepare failed: ${outcome.reason}`,
      log: logger.path,
      line,
    };
  }
  await logger.cap();
  return { kind: "ready", log: logger.path };
}

export interface CheckRunOutcome {
  /** Whether every check passed (or every failed test passed alone). */
  readonly passed: boolean;
  /** Why the checks failed, when they did, in one line. */
  readonly reason: string;
  readonly log: string;
  readonly rerun: boolean;
  readonly note: string | undefined;
  readonly passedOnRerun: readonly string[];
  readonly failedBy: ReadonlyMap<string, FailedRerun>;
  readonly outcome: CommandOutcome | undefined;
  readonly reruns: number;
  /** False when passing checks found that the task changed nothing. */
  readonly changed?: boolean | undefined;
  /** What the failing run's tests, file and command line were. */
  readonly failure?: CheckFailureFacts | undefined;
  /** Set when the failure waits for a person instead of going to the agent. */
  readonly waitForPerson?: boolean | undefined;
}

export interface RunChecksOptions {
  readonly cwd: string;
  readonly commands: readonly CheckCommand[];
  readonly logDirectory: string;
  readonly logName: string;
  readonly timeoutSecs: number;
  readonly stallSecs?: number | undefined;
  readonly rerun?: number | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly logCap?: CapLogOptions | undefined;
  readonly timerClock?: Clock | undefined;
  readonly store?: Store | undefined;
  readonly repository?: string | undefined;
  readonly projectPath?: string | undefined;
  readonly taskId?: string | undefined;
  readonly flakyTask?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly secrets?: readonly string[] | undefined;
  /** Writes here instead of to a log of its own. */
  readonly logger?: ProjectLogger | undefined;
  /** Called with the position of each command just before it runs. */
  readonly onCommand?: ((index: number) => void) | undefined;
  /** Replaces the local line, so a worker node runs the same command. */
  readonly runner?: ((payload: RunLinePayload) => Promise<CommandOutcome>) | undefined;
}

/** The check definitions a task gets: its command strings matched to the project's rerun settings. */
export function taskCheckDefinitions(
  task: Pick<Task, "rules">,
  settings: { readonly checks: readonly CheckCommand[] },
): readonly CheckCommand[] {
  // A command the task names twice takes the settings entries of that command in
  // order, so each keeps its own queue and rerun; one more than the settings
  // have, or one the settings do not have, stays as the task wrote it.
  const entries = new Map<string, CheckCommand[]>();
  for (const candidate of settings.checks) {
    const run = typeof candidate === "string" ? candidate : candidate.run;
    entries.set(run, [...(entries.get(run) ?? []), candidate]);
  }
  const taken = new Map<string, number>();
  return task.rules.checks.map((command) => {
    const seen = taken.get(command) ?? 0;
    taken.set(command, seen + 1);
    return entries.get(command)?.[seen] ?? command;
  });
}

function runOf(command: CheckCommand): string {
  return typeof command === "string" ? command : command.run;
}

function failedOf(command: CheckCommand): FailedRerun | undefined {
  return typeof command === "string" ? undefined : command.failed;
}

async function heading(logger: ProjectLogger, text: string): Promise<void> {
  const before = readLog(logger.path);
  const gap = before.length === 0 || before.endsWith("\n") ? "" : "\n";
  await logger.write(`${gap}${text}\n`);
}

async function leftoverOf(
  outcome: CommandOutcome,
  logger: ProjectLogger,
  start: number,
): Promise<string | undefined> {
  if (outcome.exitCode !== LEFTOVER_EXIT) return undefined;
  const text = await logSince(logger, start);
  return leftoverFailure(text) ?? LEFTOVER_MESSAGE;
}

async function once(
  line: string,
  base: RunChecksOptions,
  logger: ProjectLogger,
  signal: AbortSignal,
): Promise<{ readonly outcome: CommandOutcome; readonly start: number }> {
  const start = await logMark(logger);
  const run = base.runner ?? runCommandLine;
  const outcome = await run({
    line,
    cwd: base.cwd,
    logger,
    timeoutSecs: base.timeoutSecs,
    ...(base.stallSecs === undefined ? {} : { stallSecs: base.stallSecs }),
    ...(base.env === undefined ? {} : { env: base.env }),
    signal,
    ...(base.timerClock === undefined ? {} : { timerClock: base.timerClock }),
  });
  return { outcome, start };
}

function failureFacts(
  text: string,
  line: string | undefined,
  names: readonly string[],
  match: string | undefined,
  aloneRerun: boolean,
  aloneLoad?: MachineLoad,
): CheckFailureFacts {
  const tests = failedTests(text);
  const allNames = names.length > 0 ? [...names] : tests.map((test) => test.name);
  const first = allNames[0] ?? tests[0]?.name;
  const testFile =
    first === undefined ? undefined : failureTestFile(text, first, match);
  return {
    testNames: allNames,
    testFailures: tests,
    ...(testFile === undefined ? {} : { testFile }),
    ...(line === undefined ? {} : { line }),
    aloneRerun,
    ...(aloneLoad === undefined ? {} : { aloneLoad }),
  };
}

/**
 * Runs the check commands in order. A command with `failed` runs once; when
 * it fails in an ordinary exit and its log names failed tests, each is run
 * alone; the check passes when every alone rerun passes. A plain command is
 * run again `rerun` times on a plain failure; a timeout or stall is not rerun.
 */
export async function runCheckCommands(options: RunChecksOptions): Promise<CheckRunOutcome> {
  const logger =
    options.logger ?? (await createProjectLogger(options.logDirectory, options.logName, options.logCap));
  const signal = options.signal ?? new AbortController().signal;
  const rerunLimit = options.rerun ?? 0;
  const passed: string[] = [];
  const passedLoads = new Map<string, MachineLoad>();
  const failedBy = new Map<string, FailedRerun>();
  const notes: string[] = [];
  let reran = false;
  let reruns = 0;
  let last: CommandOutcome | undefined;
  const finish = async (
    outcome: CommandOutcome | undefined,
    reason: string,
    passedResult: boolean,
    failure?: CheckFailureFacts,
  ): Promise<CheckRunOutcome> => {
    await logger.cap();
    return {
      passed: passedResult,
      reason,
      log: logger.path,
      rerun: reran,
      note: notes.length === 0 ? undefined : notes.join("; "),
      passedOnRerun: passed,
      failedBy,
      outcome,
      reruns,
      ...(failure === undefined ? {} : { failure }),
    };
  };

  for (const [position, command] of options.commands.entries()) {
    if (signal.aborted) {
      return finish(last, "cancelled", false);
    }
    options.onCommand?.(position);
    const line = runOf(command);
    const failed = failedOf(command);
    if (failed === undefined) {
      const first = await once(line, options, logger, signal);
      last = first.outcome;
      const firstText = await logSince(logger, first.start);
      const leftover = await leftoverOf(first.outcome, logger, first.start);
      if (leftover !== undefined) {
        return finish(
          first.outcome,
          `leftover: ${leftover}`,
          false,
          failureFacts(firstText, line, [], undefined, false),
        );
      }
      if (first.outcome.passed) continue;
      if (rerunLimit > 0 && first.outcome.kind === "exit") {
        let passedAgain = false;
        let rerunText = firstText;
        for (let round = 0; round < rerunLimit; round += 1) {
          await heading(logger, RERUN_SEPARATOR);
          const before = await logMark(logger);
          const next = await once(line, options, logger, signal);
          reran = true;
          reruns += 1;
          last = next.outcome;
          rerunText = await logSince(logger, before);
          const rerunLeftover =
            next.outcome.exitCode === LEFTOVER_EXIT
              ? leftoverFailure(rerunText) ?? LEFTOVER_MESSAGE
              : undefined;
          if (rerunLeftover !== undefined) {
            return finish(
              next.outcome,
              `leftover: ${rerunLeftover}`,
              false,
              failureFacts(rerunText, line, [], undefined, false),
            );
          }
          if (next.outcome.passed) {
            passedAgain = true;
            notes.push(`the check failed, passed on rerun${round > 0 ? ` ${round + 1}` : ""}`);
            break;
          }
          if (next.outcome.kind !== "exit") break;
        }
        if (passedAgain) continue;
        return finish(
          last,
          last?.reason ?? "checks failed",
          false,
          failureFacts(rerunText, line, [], undefined, false),
        );
      }
      return finish(
        first.outcome,
        first.outcome.reason || "checks failed",
        false,
        failureFacts(firstText, line, [], undefined, false),
      );
    }

    const first = await once(line, options, logger, signal);
    last = first.outcome;
    if (first.outcome.passed) continue;
    const text = await logSince(logger, first.start);
    if (first.outcome.kind !== "exit") {
      return finish(
        first.outcome,
        first.outcome.reason,
        false,
        failureFacts(text, line, [], failed.match, false),
      );
    }
    const leftover = await leftoverOf(first.outcome, logger, first.start);
    const leftoverResult = leftover === undefined ? undefined : `leftover: ${leftover}`;
    const names = failedNames(failed, text);
    if (names.length === 0 || names.length > failed.max) {
      return finish(
        first.outcome,
        leftoverResult ?? first.outcome.reason,
        false,
        failureFacts(text, line, names, failed.match, false),
      );
    }
    reran = true;
    for (const name of names) {
      const againLine = rerunCommand(failed.rerun, name);
      await heading(logger, `===== rerun of failed test: ${name} =====`);
      const again = await once(againLine, options, logger, signal);
      reruns += 1;
      last = again.outcome;
      if (again.outcome.passed) {
        passed.push(name);
        passedLoads.set(name, currentLoad());
        failedBy.set(name, failed);
        continue;
      }
      const againText = await logSince(logger, again.start);
      return finish(
        again.outcome,
        `the failed test "${name}" failed again when run alone: ${again.outcome.reason}`,
        false,
        failureFacts(againText, againLine, [name], failed.match, true, currentLoad()),
      );
    }
    if (leftoverResult !== undefined) {
      return finish(
        first.outcome,
        leftoverResult,
        false,
        failureFacts(text, line, names, failed.match, false),
      );
    }
    notes.push(`passed on rerun: ${passed.join("; ")}`);
  }

  const summary = notes.join("; ");
  const outcome = await finish(last, "", true);
  if (options.store !== undefined && outcome.passed && passed.length > 0) {
    recordRerunPasses(options.store, passed);
    const threshold = options.flakyTask ?? 0;
    if (
      threshold > 0 &&
      options.projectPath !== undefined &&
      options.repository !== undefined &&
      options.taskId !== undefined
    ) {
      const logText = readLog(logger.path);
      trackFlakyTests({
        store: options.store,
        repository: options.repository,
        projectPath: options.projectPath,
        taskId: options.taskId,
        names: passed,
        failedBy,
        loads: passedLoads,
        logText,
        now: (options.now ?? Date.now)(),
        ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
      });
    }
  }
  return { ...outcome, note: summary.length === 0 ? undefined : summary };
}

/** Runs a single check command with the failed-test rerun, as a small wrapper. */
export async function runCheckCommand(
  options: RunChecksOptions & { readonly command: CheckCommand },
): Promise<CheckRunOutcome> {
  return runCheckCommands({ ...options, commands: [options.command] });
}

export { LOG_HEAD_BYTES, LOG_TAIL_BYTES };

/** Older names for the command runners. */
export const runPrepare = runPrepareCommands;
export const runChecks = runCheckCommands;
