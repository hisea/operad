import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CHECK_RUN_ENV,
  DESKTOP_COMMAND,
  FAILED_TEST_LINE,
  PHONE_COMMAND,
  SERVER_COMMAND,
  failureMarker,
  logMarker,
  runCheck,
  type ServerSuiteOutcome,
} from "../../scripts/check.ts";
import { failedNames, runCheckCommands } from "../../src/projects/commands.ts";
import { alive, checkedPid, cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

const RERUN_SCRIPT = join(import.meta.dir, "..", "..", "scripts", "rerun-test.ts");

// The failed-test rule the project check is to have in the owner's settings
// file. The file holds no rule while the owner changes it, so the test states it.
function projectFailed(): { readonly match: string; readonly rerun: string } {
  return { match: FAILED_TEST_LINE.source, rerun: `bun ${RERUN_SCRIPT} {pattern}` };
}

interface Scenario {
  /** What the fake server suite does. */
  readonly suite: { readonly exitCode: number; readonly testsOnly: boolean; readonly lines: string[] };
  /** The exit status of each other command, by command; the rest pass. */
  readonly exits?: Readonly<Record<string, number>>;
  /** Commands whose runner throws. */
  readonly throws?: readonly string[];
  /** The suite runner throws, after printing its lines. */
  readonly suiteThrows?: boolean;
  /** The search for processes left alive throws. */
  readonly searchThrows?: boolean;
}

interface Verdict {
  readonly passed: boolean;
  readonly reason: string;
  readonly ran: readonly string[];
  readonly exitCode: number;
  readonly lines: readonly string[];
}

const UNSTEADY = "unsteady case";

/**
 * Runs `scripts/check.ts`'s runCheck with a fake suite and fake commands, then
 * gives its output to the server's check runner exactly as the project's check
 * does, with a rerun of the real `scripts/rerun-test.ts` in a folder whose only
 * test passes.
 */
async function verdictOf(scenario: Scenario): Promise<Verdict> {
  const root = await tempRoot();
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(
    join(root, "test", "unsteady.test.ts"),
    `import { test } from "bun:test";\ntest(${JSON.stringify(UNSTEADY)}, () => {});\n`,
  );
  const lines: string[] = [];
  // The folder is no repository, so the plan runs everything.
  const result = await runCheck({
    cwd: root,
    env: { OPERAD_CHECK_ALL: "1" },
    lockPath: join(root, "check.lock"),
    log: (line) => lines.push(line),
    run: (command) => {
      if (scenario.throws?.includes(command) === true) throw new Error(`${command} blew up`);
      return scenario.exits?.[command] ?? 0;
    },
    ...(scenario.searchThrows === true
      ? { findLeftovers: () => Promise.reject(new Error("no process table")) }
      : {}),
    serverSuite: async (): Promise<ServerSuiteOutcome> => {
      lines.push(...scenario.suite.lines);
      if (scenario.suiteThrows === true) throw new Error("the suite runner blew up");
      return { exitCode: scenario.suite.exitCode, tests: [], testsOnly: scenario.suite.testsOnly };
    },
  });
  const output = join(root, "check-output.txt");
  writeFileSync(output, `${lines.join("\n")}\n`);
  const failed = projectFailed();
  const checked = await runCheckCommands({
    cwd: root,
    commands: [
      {
        run: `cat '${output}'; exit ${result.exitCode}`,
        failed: { ...failed, max: 10 },
      },
    ],
    logDirectory: join(root, "logs"),
    logName: "check",
    timeoutSecs: 120,
  });
  return {
    passed: checked.passed,
    reason: checked.reason,
    ran: result.commandsRun,
    exitCode: result.exitCode,
    lines,
  };
}

const UNSTEADY_LINES = [`(fail) ${UNSTEADY} [1.00ms]`];

describe("a check passes only when everything it planned ran and passed", () => {
  test("the suite is green and the desktop check fails: the check fails", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 0, testsOnly: true, lines: [] },
      exits: { [DESKTOP_COMMAND]: 1 },
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.lines).toContain(failureMarker(DESKTOP_COMMAND));
  });

  test("the suite is green and the phone check fails: the check fails", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 0, testsOnly: true, lines: [] },
      exits: { [PHONE_COMMAND]: 1 },
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.lines).toContain(failureMarker(PHONE_COMMAND));
  });

  test("an unsteady test and a failing desktop check: the check fails, and the phone check ran", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 1, testsOnly: true, lines: UNSTEADY_LINES },
      exits: { [DESKTOP_COMMAND]: 1 },
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.ran).toContain(DESKTOP_COMMAND);
  });

  test("an unsteady test alone passes, and the desktop and phone checks ran", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 1, testsOnly: true, lines: UNSTEADY_LINES },
    });
    expect(verdict.passed).toBe(true);
    expect(verdict.ran).toContain(DESKTOP_COMMAND);
    expect(verdict.ran).toContain(PHONE_COMMAND);
    expect(verdict.lines.filter((line) => FAILED_TEST_LINE.test(line))).toEqual(UNSTEADY_LINES);
  });

  test("an unsteady test and a failing phone check: the check fails", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 1, testsOnly: true, lines: UNSTEADY_LINES },
      exits: { [PHONE_COMMAND]: 65 },
    });
    expect(verdict.passed).toBe(false);
  });

  test("a suite that failed without naming a test, or left files behind, fails the check", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 70, testsOnly: false, lines: UNSTEADY_LINES },
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.lines).toContain(failureMarker(SERVER_COMMAND));
  });

  test("a named failure, then a desktop command that throws: the check fails and the error stays in the log", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 1, testsOnly: true, lines: UNSTEADY_LINES },
      throws: [DESKTOP_COMMAND],
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.lines).toContain(failureMarker(DESKTOP_COMMAND));
    expect(verdict.lines.join("\n")).toContain(`${DESKTOP_COMMAND} blew up`);
    expect(verdict.exitCode).not.toBe(0);
  });

  test("a named failure, then a phone command that throws: the check fails", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 1, testsOnly: true, lines: UNSTEADY_LINES },
      throws: [PHONE_COMMAND],
    });
    expect(verdict.passed).toBe(false);
  });

  test("a suite runner that throws fails the check", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 0, testsOnly: true, lines: UNSTEADY_LINES },
      suiteThrows: true,
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.lines).toContain(failureMarker(SERVER_COMMAND));
    expect(verdict.lines.join("\n")).toContain("the suite runner blew up");
  });

  test("a named failure, then a search for leftover processes that throws: the check fails", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 1, testsOnly: true, lines: UNSTEADY_LINES },
      searchThrows: true,
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.lines).toContain(failureMarker("processes started by this run"));
    expect(verdict.lines.join("\n")).toContain("no process table");
    expect(verdict.exitCode).not.toBe(0);
  });

  test("a failed command before the suite stops the run and fails the check", async () => {
    const verdict = await verdictOf({
      suite: { exitCode: 0, testsOnly: true, lines: [] },
      exits: { "bunx tsc -b": 2 },
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.ran).not.toContain(SERVER_COMMAND);
  });
});

describe("the line a failure that is not a test prints", () => {
  test("is found by the server's pattern with the command as its name", () => {
    const failed = projectFailed();
    const text = `${failureMarker(DESKTOP_COMMAND)}\n`;
    expect(failedNames({ ...failed, max: 10 }, text)).toEqual([DESKTOP_COMMAND]);
  });

  test("a suite that failed by named tests prints no line of its own", async () => {
    const lines: string[] = [];
    const result = await runCheck({
      cwd: await tempRoot(),
      env: { OPERAD_CHECK_ALL: "1" },
      lockPath: join(await tempRoot(), "check.lock"),
      log: (line) => lines.push(line),
      run: () => 0,
      serverSuite: async () => ({ exitCode: 1, tests: [], testsOnly: true }),
    });
    expect(result.exitCode).toBe(1);
    expect(result.failedCommand).toBe(SERVER_COMMAND);
    expect(lines.filter((line) => line.startsWith("(fail) "))).toEqual([]);
    expect(result.commandsRun).toContain(DESKTOP_COMMAND);
    expect(result.commandsRun).toContain(PHONE_COMMAND);
  });

  test("a process left alive by the run prints one", async () => {
    const root = await tempRoot();
    const marker = join(root, "child");
    const lines: string[] = [];
    let child: ReturnType<typeof Bun.spawn> | undefined;
    try {
      const result = await runCheck({
        cwd: root,
        env: {},
        lockPath: join(root, "check.lock"),
        log: (line) => lines.push(line),
        run: async (_command, _cwd, env) => {
          if (child === undefined) {
            child = Bun.spawn(
              [
                process.execPath,
                "-e",
                `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"); setInterval(() => undefined, 1000);`,
              ],
              {
                env: { ...process.env, [CHECK_RUN_ENV]: env[CHECK_RUN_ENV] ?? "" },
                stdin: "ignore",
                stdout: "ignore",
                stderr: "ignore",
              },
            );
            await waitForFile(marker);
          }
          return 0;
        },
        serverSuite: async () => ({ exitCode: 0, tests: [], testsOnly: true }),
      });
      expect(result.exitCode).not.toBe(0);
      expect(lines).toContain(failureMarker("processes started by this run"));
      expect(child !== undefined && alive(checkedPid(child.pid, "the child pid"))).toBe(true);
    } finally {
      if (child !== undefined && child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });
});

describe("the marker line is on a line of its own", () => {
  test("a failed command that ends mid-line: the server still finds its failure line by the command's name", async () => {
    const root = await tempRoot();
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "bun"), "#!/bin/sh\nprintf 'half a line'\nexit 1\n");
    chmodSync(join(bin, "bun"), 0o755);
    const script = join(import.meta.dir, "..", "..", "scripts", "check.ts");
    const child = Bun.spawn([process.execPath, script], {
      cwd: root,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(code).toBe(1);
    const lines = `${out}${err}`.split("\n");
    expect(lines).toContain(failureMarker("bun install --frozen-lockfile"));
    expect(
      failedNames({ ...projectFailed(), max: 10 }, `${out}${err}`),
    ).toEqual(["bun install --frozen-lockfile"]);
  });

  test("after output that ends in the middle of a line, the marker still starts a line", () => {
    // The stream a person or the server reads: raw text, and each logged line plus a newline.
    let stream = "half a line";
    logMarker((line) => {
      stream += `${line}\n`;
    }, "bash scripts/verify-desktop.sh");
    expect(stream.split("\n")).toContain(failureMarker("bash scripts/verify-desktop.sh"));
    expect(failedNames({ ...projectFailed(), max: 10 }, stream)).toEqual([
      "bash scripts/verify-desktop.sh",
    ]);
  });
});
