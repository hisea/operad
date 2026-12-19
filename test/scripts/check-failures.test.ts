import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CHECK_RUN_ENV,
  DESKTOP_COMMAND,
  FAILED_TEST_LINE,
  PHONE_COMMAND,
  SERVER_COMMAND,
  failureMarker,
  runCheck,
  type ServerSuiteOutcome,
} from "../../scripts/check.ts";
import { failedNames, runCheckCommands } from "../../src/projects/commands.ts";
import { alive, checkedPid, cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

const RERUN_SCRIPT = join(import.meta.dir, "..", "..", "scripts", "rerun-test.ts");

/** The failed-test rule of this project, as the server reads it. */
function projectFailed(): { readonly match: string; readonly rerun: string } {
  const text = readFileSync(join(import.meta.dir, "..", "..", ".operad", "project.json"), "utf8");
  const parsed: unknown = JSON.parse(text);
  const checks = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "checks") : [];
  const first: unknown = Array.isArray(checks) ? checks[0] : undefined;
  const failed: unknown =
    typeof first === "object" && first !== null ? Reflect.get(first, "failed") : undefined;
  const match: unknown =
    typeof failed === "object" && failed !== null ? Reflect.get(failed, "match") : undefined;
  if (typeof match !== "string") throw new Error("project.json has no failed.match");
  // The rule this task asks the owner to set; the file itself is the owner's.
  return { match, rerun: `bun ${RERUN_SCRIPT} {pattern}` };
}

interface Scenario {
  /** What the fake server suite does. */
  readonly suite: { readonly exitCode: number; readonly testsOnly: boolean; readonly lines: string[] };
  /** The exit status of each other command, by command; the rest pass. */
  readonly exits?: Readonly<Record<string, number>>;
}

interface Verdict {
  readonly passed: boolean;
  readonly reason: string;
  readonly ran: readonly string[];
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
    phoneNshExists: false,
    log: (line) => lines.push(line),
    run: (command) => scenario.exits?.[command] ?? 0,
    serverSuite: async (): Promise<ServerSuiteOutcome> => {
      lines.push(...scenario.suite.lines);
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
    expect(FAILED_TEST_LINE.source).toBe(new RegExp(failed.match).source);
    const text = `${failureMarker(DESKTOP_COMMAND)}\n`;
    expect(failedNames({ ...failed, max: 10 }, text)).toEqual([DESKTOP_COMMAND]);
  });

  test("a suite that failed by named tests prints no line of its own", async () => {
    const lines: string[] = [];
    const result = await runCheck({
      cwd: await tempRoot(),
      env: { OPERAD_CHECK_ALL: "1" },
      phoneNshExists: false,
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
        phoneNshExists: false,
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
