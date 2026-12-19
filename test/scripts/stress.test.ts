import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  CHECK_POLL_MS,
  DEFAULT_PARALLEL,
  DEFAULT_TIMES,
  StressUsageError,
  checkRunningForCheckout,
  formatStressReport,
  isCheckProcess,
  parseStressArgs,
  parseStressReport,
  planStressFiles,
  runStress,
  stressTestArgs,
  type StressRunResult,
} from "../../scripts/stress.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function makeTree(paths: readonly string[]): Promise<string> {
  const root = await tempRoot();
  for (const path of paths) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, "");
  }
  return root;
}

function scratchTool(root: string): {
  readonly createScratch: (prefix: string) => string;
  readonly removeScratch: (path: string) => void;
  readonly created: string[];
  readonly removed: string[];
} {
  const created: string[] = [];
  const removed: string[] = [];
  let count = 0;
  return {
    created,
    removed,
    createScratch(prefix) {
      const path = join(root, `scratch-${count}-${prefix}`);
      count += 1;
      mkdirSync(path, { recursive: true });
      created.push(path);
      return path;
    },
    removeScratch(path) {
      removed.push(path);
      rmSync(path, { recursive: true, force: true });
    },
  };
}

function passOutput(file: string, runs: number, name = "case"): string {
  const lines = ["bun test v1.4.3", ""];
  for (let run = 1; run <= runs; run += 1) {
    lines.push(`${file}: (run #${run})`, `(pass) ${name} [0.01ms]`, "");
  }
  return lines.join("\n");
}

function failingOutput(file: string): string {
  return [
    "bun test v1.4.3",
    "",
    `${file}: (run #1)`,
    "(pass) case [0.01ms]",
    "",
    `${file}: (run #2)`,
    "first boom",
    "Expected: 2",
    "(fail) case [0.20ms]",
    "(pass) other [0.01ms]",
    "",
    `${file}: (run #3)`,
    "second boom",
    "(fail) case [0.30ms]",
    "other boom",
    "(fail) other case [0.40ms]",
    "",
    " 1 pass",
    " 3 fail",
  ].join("\n");
}

describe("scripts/stress.ts arguments and files", () => {
  test("parses defaults, --times and --parallel, and refuses bad input", () => {
    expect(parseStressArgs(["test/a.test.ts"])).toEqual({
      targets: ["test/a.test.ts"],
      times: DEFAULT_TIMES,
      parallel: DEFAULT_PARALLEL,
    });
    expect(
      parseStressArgs(["test/a.test.ts", "--times", "5", "--parallel", "3", "test/b.test.ts"]),
    ).toEqual({
      targets: ["test/a.test.ts", "test/b.test.ts"],
      times: 5,
      parallel: 3,
    });
    expect(
      parseStressArgs(["--times=7", "--parallel=2", "test/a.test.ts"]),
    ).toEqual({ targets: ["test/a.test.ts"], times: 7, parallel: 2 });
    for (const args of [
      [],
      ["--times"],
      ["--times", "0", "a.test.ts"],
      ["--times", "many", "a.test.ts"],
      ["--parallel", "0", "a.test.ts"],
      ["--unknown", "a.test.ts"],
    ]) {
      expect(() => parseStressArgs(args)).toThrow(StressUsageError);
    }
  });

  test("expands folders, keeps test files once and refuses other paths", async () => {
    const root = await makeTree([
      "test/a.test.ts",
      "test/sub/b.test.ts",
      "test/notes.txt",
      "test/empty/.keep",
    ]);
    expect(planStressFiles(root, ["test", "test/a.test.ts"])).toEqual([
      "test/a.test.ts",
      "test/sub/b.test.ts",
    ]);
    expect(() => planStressFiles(root, ["missing.test.ts"])).toThrow(StressUsageError);
    expect(() => planStressFiles(root, ["test/notes.txt"])).toThrow(StressUsageError);
    mkdirSync(join(root, "nothing"), { recursive: true });
    expect(() => planStressFiles(root, ["nothing"])).toThrow(StressUsageError);
  });

  test("a file's command uses the timeout, per-file preload and rerun-each", () => {
    expect(stressTestArgs("test/a.test.ts", 5, "scripts/test/per-file-tmpdir.ts")).toEqual([
      "test",
      "--timeout",
      "30000",
      "--preload",
      "scripts/test/per-file-tmpdir.ts",
      "--rerun-each",
      "5",
      "test/a.test.ts",
    ]);
  });
});

describe("scripts/stress.ts report", () => {
  test("reads runs, failures, failure counts and only the first error lines", () => {
    const report = parseStressReport("test/a.test.ts", failingOutput("test/a.test.ts"), 1);
    expect(report.runs).toBe(3);
    expect(report.failures).toBe(3);
    expect(report.failedTests).toEqual([
      { name: "case", failures: 2, firstError: ["first boom", "Expected: 2"] },
      { name: "other case", failures: 1, firstError: ["other boom"] },
    ]);
    const lines = formatStressReport(report);
    expect(lines).toContain("stress: test/a.test.ts: runs 3, failures 3");
    expect(lines).toContain("stress:   case: failed 2 times");
    expect(lines).toContain("stress:     first failure:");
    expect(lines).toContain("stress:       first boom");
    expect(lines.join("\n")).not.toContain("second boom");
    expect(lines).toContain("stress:   other case: failed 1 times");
  });

  test("reads a timeout failure's line after the failed line", () => {
    const file = "test/timeout.test.ts";
    const output = [
      "bun test v1.4.3 (c6da4a4d3)",
      "",
      `${file}: (run #1)`,
      "(fail) slow one [10.00ms]",
      "  ^ this test timed out after 10ms.",
      "",
      `${file}: (run #2)`,
      "(fail) slow one [10.00ms]",
      "  ^ this test timed out after 10ms.",
      "",
      " 0 pass",
      " 2 fail",
      "Ran 2 tests across 1 file. [67.00ms]",
    ].join("\n");
    const report = parseStressReport(file, output, 1);
    expect(report.runs).toBe(2);
    expect(report.failures).toBe(2);
    expect(report.failedTests).toEqual([
      {
        name: "slow one",
        failures: 2,
        firstError: ["  ^ this test timed out after 10ms."],
      },
    ]);
    expect(formatStressReport(report).join("\n")).toContain(
      "stress:         ^ this test timed out after 10ms.",
    );
  });

  test("a file that exits non-zero without a failed test line is reported as a failure", () => {
    const report = parseStressReport("test/b.test.ts", "error: cannot find module\n", 1);
    expect(report.runs).toBe(0);
    expect(report.failures).toBe(1);
    expect(report.failedTests).toEqual([]);
    expect(formatStressReport(report).join("\n")).toContain("error: cannot find module");
    expect(formatStressReport(report).join("\n")).toContain(
      "stress:   bun exited 1 with no failed test line",
    );
  });

  test("one run without a run header still counts as one run", () => {
    const output = [
      "bun test v1.4.3",
      "test/a.test.ts:",
      "(pass) one [0.01ms]",
    ].join("\n");
    expect(parseStressReport("test/a.test.ts", output, 0)).toMatchObject({
      runs: 1,
      failures: 0,
    });
  });
});

describe("scripts/stress.ts running files", () => {
  test("runs each file through the preload in its own temporary folder and removes it", async () => {
    const root = await makeTree(["test/a.test.ts"]);
    const scratch = scratchTool(root);
    const lockPath = join(root, "stress.lock");
    const commands: {
      readonly file: string;
      readonly args: readonly string[];
      readonly env: Readonly<Record<string, string>>;
    }[] = [];
    const written: string[] = [];
    const outcome = await runStress({
      cwd: root,
      targets: ["test/a.test.ts"],
      times: 3,
      lockPath,
      checkRunning: () => false,
      createScratch: scratch.createScratch,
      removeScratch: scratch.removeScratch,
      write: (text) => {
        written.push(text);
      },
      writeError: () => undefined,
      runFile: async (command) => {
        commands.push({ file: command.file, args: command.args, env: command.env });
        return { exitCode: 0, output: passOutput(command.file, 3) };
      },
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.reports).toHaveLength(1);
    expect(outcome.reports[0]).toMatchObject({ file: "test/a.test.ts", runs: 3, failures: 0 });
    expect(commands).toHaveLength(1);
    const command = commands[0];
    if (command === undefined) throw new Error("no command ran");
    expect(command.args.slice(0, 4)).toEqual([
      "test",
      "--timeout",
      "30000",
      "--preload",
    ]);
    expect(command.args[4]).toEndWith(join("scripts", "test", "per-file-tmpdir.ts"));
    expect(command.args.slice(5)).toEqual(["--rerun-each", "3", "test/a.test.ts"]);
    const created = scratch.created[0];
    if (created === undefined) throw new Error("no scratch was made");
    expect(command.env.TMPDIR).toBe(created);
    expect(command.env.RUN_TESTS_TMPDIR_ROOT).toBe(join(created, "files"));
    expect(scratch.removed).toEqual([created]);
    expect(existsSync(created)).toBe(false);
    expect(existsSync(lockPath)).toBe(false);
    expect(written.join("")).toContain("stress: test/a.test.ts: runs 3, failures 0");
  });

  test("prints failed tests and their first error and exits 1 when anything failed", async () => {
    const root = await makeTree(["test/a.test.ts", "test/b.test.ts"]);
    const scratch = scratchTool(root);
    const written: string[] = [];
    const outcome = await runStress({
      cwd: root,
      targets: ["test/a.test.ts", "test/b.test.ts"],
      times: 3,
      lockPath: join(root, "stress.lock"),
      checkRunning: () => false,
      createScratch: scratch.createScratch,
      removeScratch: scratch.removeScratch,
      write: (text) => {
        written.push(text);
      },
      writeError: () => undefined,
      runFile: async (command) =>
        command.file.endsWith("a.test.ts")
          ? { exitCode: 1, output: failingOutput(command.file) }
          : { exitCode: 0, output: passOutput(command.file, 3) },
    });
    expect(outcome.exitCode).toBe(1);
    const text = written.join("");
    expect(text).toContain("stress: test/a.test.ts: runs 3, failures 3");
    expect(text).toContain("stress:   case: failed 2 times");
    expect(text).toContain("stress:       first boom");
    expect(text).not.toContain("second boom");
    expect(text).toContain("stress: test/b.test.ts: runs 3, failures 0");
  });

  test("runs up to --parallel files at once and no more", async () => {
    const root = await makeTree([
      "test/a.test.ts",
      "test/b.test.ts",
      "test/c.test.ts",
    ]);
    const scratch = scratchTool(root);
    const pending = new Map<string, PromiseWithResolvers<StressRunResult>>();
    const started: string[] = [];
    const twoStarted = Promise.withResolvers<void>();
    const threeStarted = Promise.withResolvers<void>();
    const running = runStress({
      cwd: root,
      targets: ["test"],
      times: 2,
      parallel: 2,
      lockPath: join(root, "stress.lock"),
      checkRunning: () => false,
      createScratch: scratch.createScratch,
      removeScratch: scratch.removeScratch,
      write: () => undefined,
      writeError: () => undefined,
      runFile: async (command) => {
        started.push(command.file);
        if (started.length === 2) twoStarted.resolve();
        if (started.length === 3) threeStarted.resolve();
        const deferred = Promise.withResolvers<StressRunResult>();
        pending.set(command.file, deferred);
        return deferred.promise;
      },
    });
    await twoStarted.promise;
    expect(started).toHaveLength(2);
    const first = started[0];
    if (first === undefined) throw new Error("no file started");
    const firstPending = pending.get(first);
    if (firstPending === undefined) throw new Error("first file has no deferred result");
    firstPending.resolve({ exitCode: 0, output: passOutput(first, 2) });
    await threeStarted.promise;
    expect(started).toHaveLength(3);
    for (const file of started) {
      const deferred = pending.get(file);
      if (deferred === undefined) continue;
      deferred.resolve({ exitCode: 0, output: passOutput(file, 2) });
    }
    const outcome = await running;
    expect(outcome.exitCode).toBe(0);
    expect(outcome.reports).toHaveLength(3);
  });

  test("two stress runs do not overlap: the second waits for the lock", async () => {
    const root = await makeTree(["test/a.test.ts", "test/b.test.ts"]);
    const scratch = scratchTool(root);
    const lockPath = join(root, "stress.lock");
    const firstStarted = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const firstResult = Promise.withResolvers<StressRunResult>();
    const waitCalled = Promise.withResolvers<void>();
    const releaseWait = Promise.withResolvers<void>();
    const errors: string[] = [];
    const calls: string[] = [];
    const runFile = async (command: { readonly file: string }): Promise<StressRunResult> => {
      calls.push(command.file);
      if (command.file.endsWith("a.test.ts")) {
        firstStarted.resolve();
        return firstResult.promise;
      }
      secondStarted.resolve();
      return { exitCode: 0, output: passOutput(command.file, 1) };
    };
    const wait = async (): Promise<void> => {
      waitCalled.resolve();
      await releaseWait.promise;
    };
    const common = {
      cwd: root,
      times: 1,
      lockPath,
      checkRunning: () => false,
      wait,
      createScratch: scratch.createScratch,
      removeScratch: scratch.removeScratch,
      write: () => undefined,
      writeError: (text: string) => {
        errors.push(text);
      },
      runFile,
    };
    const first = runStress({ ...common, targets: ["test/a.test.ts"] });
    await firstStarted.promise;
    const second = runStress({ ...common, targets: ["test/b.test.ts"] });
    const raced = await Promise.race([
      waitCalled.promise.then(() => "wait" as const),
      secondStarted.promise.then(() => "second" as const),
    ]);
    expect(raced).toBe("wait");
    expect(calls).toEqual(["test/a.test.ts"]);
    firstResult.resolve({ exitCode: 0, output: passOutput("test/a.test.ts", 1) });
    expect((await first).exitCode).toBe(0);
    releaseWait.resolve();
    expect((await second).exitCode).toBe(0);
    expect(calls).toEqual(["test/a.test.ts", "test/b.test.ts"]);
    expect(errors.join("")).toContain("waiting for another stress run");
  });

  test("waits while a check of this checkout runs before starting files", async () => {
    const root = await makeTree(["test/a.test.ts"]);
    const scratch = scratchTool(root);
    const answers = [true, true, false];
    let checks = 0;
    const events: string[] = [];
    const waits: number[] = [];
    const errors: string[] = [];
    const outcome = await runStress({
      cwd: root,
      targets: ["test/a.test.ts"],
      times: 1,
      lockPath: join(root, "stress.lock"),
      checkRunning: () => {
        events.push("check");
        const answer = answers[checks] ?? false;
        checks += 1;
        return answer;
      },
      wait: async (ms) => {
        events.push("wait");
        waits.push(ms);
      },
      createScratch: scratch.createScratch,
      removeScratch: scratch.removeScratch,
      write: () => undefined,
      writeError: (text) => {
        errors.push(text);
      },
      runFile: async (command) => {
        events.push("run");
        return { exitCode: 0, output: passOutput(command.file, 1) };
      },
    });
    expect(outcome.exitCode).toBe(0);
    expect(checks).toBe(3);
    expect(waits).toEqual([CHECK_POLL_MS, CHECK_POLL_MS]);
    expect(events).toEqual(["check", "wait", "check", "wait", "check", "run"]);
    const text = errors.join("");
    expect(text.split("waiting for a check of this checkout to end")).toHaveLength(2);
  });

  test("finds a check of this checkout by its process command and working folder", async () => {
    const root = await makeTree([]);
    const other = await makeTree([]);
    const row = (pid: number, command: string) => ({
      pid,
      ppid: 1,
      pgid: pid,
      startSec: 1,
      command,
    });
    const rows = [
      row(100, "bun scripts/check.ts"),
      row(101, "bash scripts/verify.sh"),
      row(102, "bun test test/scripts/check.test.ts"),
      row(103, "bun scripts/check.ts"),
    ];
    const cwds = new Map<number, string | undefined>([
      [100, other],
      [101, root],
      [102, root],
      [103, undefined],
    ]);
    const deps = {
      readTable: async () => rows,
      processCwd: (pid: number) => cwds.get(pid),
    };
    expect(isCheckProcess("bun scripts/check.ts")).toBe(true);
    expect(isCheckProcess("bash scripts/verify.sh")).toBe(true);
    expect(isCheckProcess("/usr/local/bin/bun /repo/scripts/check.ts")).toBe(true);
    expect(isCheckProcess("bun test test/scripts/check.test.ts")).toBe(false);
    expect(await checkRunningForCheckout(root, deps)).toBe(true);
    expect(await checkRunningForCheckout(other, deps)).toBe(true);
    expect(await checkRunningForCheckout(join(root, "not-a-checkout"), deps)).toBe(false);
    expect(
      await checkRunningForCheckout(root, {
        readTable: async () => [row(200, "bun scripts/check.ts")],
        processCwd: () => undefined,
      }),
    ).toBe(false);
  });

  test("an interrupted run removes its scratch folder and releases the lock", async () => {
    const root = await makeTree(["test/a.test.ts"]);
    const scratch = scratchTool(root);
    const lockPath = join(root, "stress.lock");
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    let scratchPath = "";
    const createScratch = (prefix: string): string => {
      const path = scratch.createScratch(prefix);
      scratchPath = path;
      return path;
    };
    const running = runStress({
      cwd: root,
      targets: ["test/a.test.ts"],
      times: 2,
      lockPath,
      signal: controller.signal,
      checkRunning: () => false,
      createScratch,
      removeScratch: scratch.removeScratch,
      write: () => undefined,
      writeError: () => undefined,
      runFile: (command) => {
        started.resolve();
        return new Promise<StressRunResult>((resolveResult) => {
          command.signal.addEventListener(
            "abort",
            () => {
              resolveResult({ exitCode: 1, output: "(fail) case [0.1ms]\n" });
            },
            { once: true },
          );
        });
      },
    });
    await started.promise;
    expect(existsSync(scratchPath)).toBe(true);
    expect(existsSync(lockPath)).toBe(true);
    controller.abort();
    const outcome = await running;
    expect(outcome.exitCode).toBe(1);
    expect(scratch.removed).toEqual([scratchPath]);
    expect(existsSync(scratchPath)).toBe(false);
    expect(existsSync(lockPath)).toBe(false);
  });

  test("a runner that throws is reported as a failed file and still removes scratch", async () => {
    const root = await makeTree(["test/a.test.ts"]);
    const scratch = scratchTool(root);
    const written: string[] = [];
    const outcome = await runStress({
      cwd: root,
      targets: ["test/a.test.ts"],
      times: 1,
      lockPath: join(root, "stress.lock"),
      checkRunning: () => false,
      createScratch: scratch.createScratch,
      removeScratch: scratch.removeScratch,
      write: (text) => {
        written.push(text);
      },
      writeError: () => undefined,
      runFile: async () => {
        throw new Error("runner broke");
      },
    });
    expect(outcome.exitCode).toBe(1);
    expect(written.join("")).toContain("runner broke");
    expect(scratch.removed).toEqual(scratch.created);
    expect(existsSync(scratch.created[0] ?? "")).toBe(false);
  });
});
