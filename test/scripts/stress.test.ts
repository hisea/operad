import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { cleanupTempRoots, tempRoot, waitForFile, waitForGone } from "../support.ts";

afterAll(cleanupTempRoots);

// Real bun 1.4.3 output, captured from three small temporary test files with
// --rerun-each 2 and once without. The failing files carry 21 small passing
// tests beside the failed one so Bun also prints its trailing failed section.
const FIXTURES = join(import.meta.dir, "fixtures");

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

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
  test("reads the exact counts of a real expect failure with rerun-each 2", () => {
    const report = parseStressReport("test/a.test.ts", fixture("expect-fail.rerun.txt"), 1);
    expect(report.runs).toBe(2);
    expect(report.failures).toBe(2);
    expect(report.failedTests).toHaveLength(1);
    expect(report.failedTests.map((test) => ({ name: test.name, failures: test.failures }))).toEqual([
      { name: "adds two numbers", failures: 2 },
    ]);
    const firstError = report.failedTests[0]?.firstError.join("\n") ?? "";
    expect(firstError).toContain("error: expect(received).toBe(expected)");
    expect(firstError).toContain("Expected: 3");
    expect(firstError).toContain("Received: 2");
    const lines = formatStressReport(report);
    expect(lines).toContain("stress: test/a.test.ts: runs 2, failures 2");
    expect(lines).toContain("stress:   adds two numbers: failed 2 times");
    expect(lines).toContain("stress:       Expected: 3");
  });

  test("reads the exact counts of a real expect failure once", () => {
    const report = parseStressReport("test/a.test.ts", fixture("expect-fail.once.txt"), 1);
    expect(report.runs).toBe(1);
    expect(report.failures).toBe(1);
    expect(report.failedTests.map((test) => ({ name: test.name, failures: test.failures }))).toEqual([
      { name: "adds two numbers", failures: 1 },
    ]);
  });

  test("reads two failed tests and keeps only the first error of each", () => {
    const report = parseStressReport("test/two-fail.test.ts", fixture("two-fail.rerun.txt"), 1);
    expect(report.runs).toBe(2);
    expect(report.failures).toBe(4);
    expect(report.failedTests.map((test) => ({ name: test.name, failures: test.failures }))).toEqual([
      { name: "first failure changes each rerun", failures: 2 },
      { name: "second failure stays the same", failures: 2 },
    ]);
    const first = report.failedTests[0]?.firstError.join("\n") ?? "";
    expect(first).toContain("Expected: 5");
    expect(first).toContain("Received: 0");
    expect(first).not.toContain("Received: 1");
    const second = report.failedTests[1]?.firstError.join("\n") ?? "";
    expect(second).toContain('Expected: "expected"');
    expect(second).toContain('Received: "received"');
    const formatted = formatStressReport(report).join("\n");
    expect(formatted).toContain("first failure changes each rerun: failed 2 times");
    expect(formatted).toContain("second failure stays the same: failed 2 times");
    expect(formatted).toContain("Received: 0");
    expect(formatted).not.toContain("Received: 1");
  });

  test("reads a real timeout failure's line with rerun-each 2 and once", () => {
    for (const [name, runs, failures] of [
      ["timeout.rerun.txt", 2, 2],
      ["timeout.once.txt", 1, 1],
    ] as const) {
      const report = parseStressReport("test/timeout.test.ts", fixture(name), 1);
      expect(report.runs).toBe(runs);
      expect(report.failures).toBe(failures);
      expect(report.failedTests).toEqual([
        {
          name: "never resolves",
          failures,
          firstError: ["  ^ this test timed out after 200ms."],
        },
      ]);
      expect(formatStressReport(report).join("\n")).toContain(
        "stress:         ^ this test timed out after 200ms.",
      );
    }
  });

  test("reads a real passing run once and with rerun-each 2", () => {
    const once = parseStressReport("test/pass.test.ts", fixture("pass.once.txt"), 0);
    expect(once.runs).toBe(1);
    expect(once.failures).toBe(0);
    expect(once.failedTests).toEqual([]);
    const rerun = parseStressReport("test/pass.test.ts", fixture("pass.rerun.txt"), 0);
    expect(rerun.runs).toBe(2);
    expect(rerun.failures).toBe(0);
    expect(rerun.failedTests).toEqual([]);
  });

  test("a file that exits non-zero without a failed test line is reported as a failure", () => {
    // No real bun fixture exists for this path: the three captured files all
    // have a failed test line; this models a file that cannot load.
    const report = parseStressReport("test/b.test.ts", "error: cannot find module\n", 1);
    expect(report.runs).toBe(0);
    expect(report.failures).toBe(1);
    expect(report.failedTests).toEqual([]);
    expect(formatStressReport(report).join("\n")).toContain("error: cannot find module");
    expect(formatStressReport(report).join("\n")).toContain(
      "stress:   bun exited 1 with no failed test line",
    );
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
      times: 2,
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
        return { exitCode: 0, output: fixture("pass.rerun.txt") };
      },
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.reports).toHaveLength(1);
    expect(outcome.reports[0]).toMatchObject({ file: "test/a.test.ts", runs: 2, failures: 0 });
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
    expect(command.args.slice(5)).toEqual(["--rerun-each", "2", "test/a.test.ts"]);
    const created = scratch.created[0];
    if (created === undefined) throw new Error("no scratch was made");
    expect(command.env.TMPDIR).toBe(created);
    expect(command.env.RUN_TESTS_TMPDIR_ROOT).toBe(join(created, "files"));
    expect(scratch.removed).toEqual([created]);
    expect(existsSync(created)).toBe(false);
    expect(existsSync(lockPath)).toBe(false);
    expect(written.join("")).toContain("stress: test/a.test.ts: runs 2, failures 0");
  });

  test("prints failed tests and their first error and exits 1 when anything failed", async () => {
    const root = await makeTree(["test/a.test.ts", "test/b.test.ts"]);
    const scratch = scratchTool(root);
    const written: string[] = [];
    const outcome = await runStress({
      cwd: root,
      targets: ["test/a.test.ts", "test/b.test.ts"],
      times: 2,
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
          ? { exitCode: 1, output: fixture("expect-fail.rerun.txt") }
          : { exitCode: 0, output: fixture("pass.rerun.txt") },
    });
    expect(outcome.exitCode).toBe(1);
    const text = written.join("");
    expect(text).toContain("stress: test/a.test.ts: runs 2, failures 2");
    expect(text).toContain("stress:   adds two numbers: failed 2 times");
    expect(text).toContain("stress:       Expected: 3");
    expect(text).toContain("stress: test/b.test.ts: runs 2, failures 0");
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
    firstPending.resolve({ exitCode: 0, output: fixture("pass.rerun.txt") });
    await threeStarted.promise;
    expect(started).toHaveLength(3);
    for (const _file of started) {
      const deferred = pending.get(_file);
      if (deferred === undefined) continue;
      deferred.resolve({ exitCode: 0, output: fixture("pass.rerun.txt") });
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
      return { exitCode: 0, output: fixture("pass.once.txt") };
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
    firstResult.resolve({ exitCode: 0, output: fixture("pass.once.txt") });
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
        return { exitCode: 0, output: fixture("pass.once.txt") };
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
    expect(isCheckProcess("/bin/sh scripts/verify.sh")).toBe(true);
    expect(isCheckProcess("node scripts/check.ts")).toBe(true);
    expect(isCheckProcess("/usr/local/bin/bun /repo/scripts/check.ts")).toBe(true);
    expect(isCheckProcess("bun test test/scripts/check.test.ts")).toBe(false);
    expect(isCheckProcess("vim scripts/check.ts")).toBe(false);
    expect(isCheckProcess("grep -n scripts/check.ts test/foo.test.ts")).toBe(false);
    expect(isCheckProcess("code /repo/scripts/verify.sh")).toBe(false);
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
              resolveResult({ exitCode: 1, output: fixture("expect-fail.once.txt") });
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

  test("a real child process stops on SIGINT and SIGTERM and removes its lock and temporary folder", async () => {
    const repoRoot = join(import.meta.dir, "..", "..");
    const script = join(repoRoot, "scripts", "stress.ts");
    for (const [signal, expected] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const) {
      const root = await tempRoot();
      const marker = join(root, "started");
      writeFileSync(
        join(root, "child.test.ts"),
        [
          'import { test } from "bun:test";',
          'import { writeFileSync } from "node:fs";',
          'test("waits for a signal", async () => {',
          `  writeFileSync(${JSON.stringify(marker)}, "started\\n");`,
          "  await new Promise(() => {});",
          "});",
          "",
        ].join("\n"),
      );
      const lockPath = join(root, "operad-stress.lock");
      const child = Bun.spawn({
        cmd: [process.execPath, script, "child.test.ts", "--times", "50"],
        cwd: root,
        env: { ...process.env, TMPDIR: root },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      try {
        await waitForFile(marker);
        expect(existsSync(lockPath)).toBe(true);
        expect(readdirSync(root).some((name) => name.startsWith("operad-stress-"))).toBe(true);
        child.kill(signal);
        const code = await child.exited;
        await waitForGone(child.pid);
        expect(code).toBe(expected);
        expect(existsSync(lockPath)).toBe(false);
        expect(readdirSync(root).filter((name) => name.startsWith("operad-stress"))).toEqual([]);
      } finally {
        if (child.exitCode === null) {
          child.kill("SIGKILL");
          await child.exited;
        }
      }
    }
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
