import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CHECK_ALL_ENV,
  FAILED_TEST_LINE,
  HEAVY_PARALLEL_ENV,
  LEFTOVER_PROCESS_EXIT,
  LIGHT_PARALLEL_ENV,
  SERIAL_TEST_FILES,
  TEST_TIMEOUT_MS,
  runTests,
  type TestStep,
  type TestStepContext,
  type TestStepName,
  type TestStepOutcome,
  type TestStepRunner,
} from "../../scripts/check.ts";
import { isRealAgentTestFile } from "../../scripts/test-real.ts";
import { holdLine } from "../fixtures/wait-line.ts";
import { alive, checkedPid, cleanupTempRoots, tempRoot, waitForFile, waitForGone } from "../support.ts";

afterAll(cleanupTempRoots);

async function makeTree(files: readonly string[]): Promise<string> {
  const root = await tempRoot();
  for (const file of files) {
    const path = join(root, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "");
  }
  return root;
}

function projectFailedMatch(): RegExp {
  // The owner's settings hold no failed-test rule while the owner changes it;
  // the check prints the form `FAILED_TEST_LINE` that the rule is to find.
  return new RegExp(FAILED_TEST_LINE.source);
}

function junit(name: string, file: string): string {
  return [
    '<testsuites name="bun test" tests="1">',
    `  <testcase name="${name}" classname="" time="1" file="${file}" />`,
    "</testsuites>",
  ].join("\n");
}

describe("the test runner", () => {
  test("passes on the output of the serial step while it runs, so a long one is not silent", async () => {
    const serialFile = SERIAL_TEST_FILES[0];
    if (serialFile === undefined) throw new Error("no serial test file is named");
    const root = await makeTree([serialFile]);
    const heard = join(root, "heard");
    const support = pathToFileURL(join(import.meta.dir, "../support.ts")).href;
    // The test ends only once the runner has passed on what it wrote.
    writeFileSync(
      join(root, serialFile),
      `import { test } from "bun:test";
import { waitForFile } from ${JSON.stringify(support)};
test("says where it is and waits to be heard", async () => {
  process.stderr.write("still at work\\n");
  await waitForFile(${JSON.stringify(heard)});
});
`,
    );
    const written: string[] = [];
    const outcome = await runTests({
      cwd: root,
      env: process.env,
      files: [serialFile],
      findAgents: () => [],
      write: (text) => {
        written.push(text);
        if (written.join("").includes("still at work\n")) writeFileSync(heard, "");
      },
      writeError: () => {},
    });
    expect(outcome.exitCode).toBe(0);
    expect(written.join("").split("still at work\n")).toHaveLength(2);
  });

  test("starts light and heavy together with their worker counts and runs serial alone", async () => {
    const serialFile = SERIAL_TEST_FILES[0];
    if (serialFile === undefined) throw new Error("no serial test file is named");
    const root = await makeTree([
      "test/light/a.test.ts",
      "test/heavy/b.test.ts",
      serialFile,
    ]);
    const pending = new Map<TestStepName, PromiseWithResolvers<TestStepOutcome>>();
    const serialStarted = Promise.withResolvers<void>();
    const steps: TestStep[] = [];
    let context: TestStepContext | undefined;
    const runStep: TestStepRunner = (step, given) => {
      steps.push(step);
      context = given;
      if (step.name === "serial") serialStarted.resolve();
      const deferred = Promise.withResolvers<TestStepOutcome>();
      pending.set(step.name, deferred);
      return deferred.promise;
    };
    const written: string[] = [];
    const errors: string[] = [];
    const running = runTests({
      cwd: root,
      env: {
        [LIGHT_PARALLEL_ENV]: "3",
        [HEAVY_PARALLEL_ENV]: "5",
      },
      runStep,
      write: (text) => {
        written.push(text);
      },
      writeError: (text) => {
        errors.push(text);
      },
    });

    expect(steps.map((step) => step.name)).toEqual(["light", "heavy"]);
    const light = steps[0];
    const heavy = steps[1];
    if (light === undefined || heavy === undefined) throw new Error("both steps did not start");
    expect(light.files).toEqual(["test/light/a.test.ts"]);
    expect(heavy.files).toEqual(["test/heavy/b.test.ts"]);
    expect(light.parallel).toBe(3);
    expect(heavy.parallel).toBe(5);
    expect(light.args).toContain(`--parallel=3`);
    expect(heavy.args).toContain(`--parallel=5`);
    expect(light.args[light.args.indexOf("--timeout") + 1]).toBe(String(TEST_TIMEOUT_MS));
    expect(light.args).toContain("--preload");
    expect(light.args).toContain("--reporter=junit");
    expect(light.args.some((arg) => arg.startsWith("--reporter-outfile="))).toBe(true);
    if (context === undefined) throw new Error("the runner passed no context");
    const tmp = context.env.TMPDIR;
    const rootDir = context.env.RUN_TESTS_TMPDIR_ROOT;
    if (tmp === undefined || rootDir === undefined) throw new Error("the runner passed no temporary folder");
    expect(tmp).toContain("operad-test-run-");
    expect(rootDir.startsWith(tmp)).toBe(true);

    const lightOutcome: TestStepOutcome = {
      exitCode: 0,
      output: "LIGHT START\n(fail) group > one [12ms]\nLIGHT END\n",
      junitXml: junit("one", "test/light/a.test.ts"),
    };
    const heavyOutcome: TestStepOutcome = {
      exitCode: 1,
      output: "HEAVY START\n(fail) group > two [3s]\nHEAVY END\n",
      junitXml: junit("two", "test/heavy/b.test.ts"),
    };
    pending.get("light")?.resolve(lightOutcome);
    expect(steps.map((step) => step.name)).toEqual(["light", "heavy"]);
    pending.get("heavy")?.resolve(heavyOutcome);
    await serialStarted.promise;
    expect(steps.map((step) => step.name)).toEqual(["light", "heavy", "serial"]);
    const serial = steps[2];
    if (serial === undefined) throw new Error("serial did not start");
    expect(serial.files).toEqual([serialFile]);
    expect(serial.parallel).toBe(1);
    expect(serial.args).toContain("--parallel=1");
    pending.get("serial")?.resolve({
      exitCode: 0,
      output: "SERIAL\n",
      junitXml: junit("serial", serialFile),
    });
    const result = await running;
    expect(result.exitCode).toBe(1);
    expect(result.tests.map((entry) => entry.name)).toEqual(["one", "two", "serial"]);
    expect(written.join("")).toBe(
      `${lightOutcome.output}${heavyOutcome.output}SERIAL\n`,
    );
    expect(errors).toEqual([]);
    const match = projectFailedMatch();
    for (const line of written.join("").split("\n")) {
      if (line.startsWith("(fail) ")) expect(match.test(line)).toBe(true);
    }
    expect(written.join("")).toContain("(fail) group > one [12ms]");
    expect(written.join("")).toContain("(fail) group > two [3s]");
  });

  test("a failed step fails the run and the other steps still run", async () => {
    const serialFile = SERIAL_TEST_FILES[0];
    if (serialFile === undefined) throw new Error("no serial test file is named");
    const root = await makeTree([
      "test/light/a.test.ts",
      "test/heavy/b.test.ts",
      serialFile,
    ]);
    for (const failing of ["light", "heavy", "serial"] as const) {
      const ran: TestStepName[] = [];
      const written: string[] = [];
      const runStep: TestStepRunner = async (step) => {
        ran.push(step.name);
        return {
          exitCode: step.name === failing ? 7 : 0,
          output: `(fail) ${step.name} > case [1ms]\n`,
        };
      };
      const result = await runTests({
        cwd: root,
        env: {},
        runStep,
        write: (text) => {
          written.push(text);
        },
        writeError: () => undefined,
      });
      expect(result.exitCode).toBe(7);
      expect(ran).toEqual(["light", "heavy", "serial"]);
      const match = projectFailedMatch();
      const failLine = written
        .join("")
        .split("\n")
        .find((line) => line.includes(`(fail) ${failing} > case`));
      if (failLine === undefined) throw new Error("no failure line reached the output");
      expect(match.test(failLine)).toBe(true);
      expect(failLine).toContain(`(fail) ${failing} > case [1ms]`);
    }
  });

  test("an invalid worker count fails before running any step", async () => {
    const root = await makeTree(["test/light/a.test.ts"]);
    for (const [name, value] of [
      [LIGHT_PARALLEL_ENV, "0"],
      [LIGHT_PARALLEL_ENV, "many"],
      [HEAVY_PARALLEL_ENV, "1.5"],
    ] as const) {
      let ran = false;
      const errors: string[] = [];
      const result = await runTests({
        cwd: root,
        env: { [name]: value },
        runStep: async () => {
          ran = true;
          return { exitCode: 0, output: "" };
        },
        write: () => undefined,
        writeError: (text) => {
          errors.push(text);
        },
      });
      expect(result.exitCode).toBe(2);
      expect(ran).toBe(false);
      expect(errors.join("")).toContain(`${name} must be a whole number of 1 or more`);
      expect(errors.join("")).toContain(value);
    }
  });

  test("what a test leaves in the run's temporary folder fails with the leftover status", async () => {
    const root = await makeTree(["test/a.test.ts"]);
    const errors: string[] = [];
    const runStep: TestStepRunner = async (_step, context) => {
      const testsRoot = context.env.RUN_TESTS_TMPDIR_ROOT;
      if (testsRoot === undefined) throw new Error("no temporary root");
      const directory = join(testsRoot, "test__a.test.ts");
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "left-behind-abc123"), "left\n");
      return { exitCode: 0, output: "" };
    };
    const result = await runTests({
      cwd: root,
      env: {},
      runStep,
      write: () => undefined,
      writeError: (text) => {
        errors.push(text);
      },
    });
    expect(result.exitCode).toBe(70);
    const text = errors.join("");
    expect(text).toContain(
      "run-tests: test/a.test.ts left 1 entries in its temporary directory; a test removes what it makes.",
    );
    expect(text).toContain(
      "run-tests: the tests left 1 entries in the temporary directory; a test removes what it makes.",
    );
  });

  test("a server suite lists no real-* file in any step, including when everything is forced", async () => {
    const serialFile = SERIAL_TEST_FILES[0];
    if (serialFile === undefined) throw new Error("no serial test file is named");
    expect(SERIAL_TEST_FILES.some(isRealAgentTestFile)).toBe(false);
    const realFiles = [
      "test/agents/agy/real-agy.test.ts",
      "test/agents/codex/real-codex.test.ts",
      "test/agents/grok/real-grok.test.ts",
      "test/agents/radian/real-radian.test.ts",
    ];
    for (const file of realFiles) expect(isRealAgentTestFile(file)).toBe(true);
    const root = await makeTree([
      "test/light/a.test.ts",
      "test/heavy/b.test.ts",
      serialFile,
      ...realFiles,
      "test/agents/grok/adapter.test.ts",
    ]);
    for (const env of [{}, { [CHECK_ALL_ENV]: "1" }] as const) {
      const steps: TestStep[] = [];
      const runStep: TestStepRunner = async (step) => {
        steps.push(step);
        return { exitCode: 0, output: "" };
      };
      const result = await runTests({
        cwd: root,
        env,
        runStep,
        write: () => undefined,
        writeError: () => undefined,
      });
      expect(result.exitCode).toBe(0);
      expect(steps.map((step) => step.name)).toEqual(["light", "heavy", "serial"]);
      const listed = steps.flatMap((step) => [...step.files]);
      expect(listed.filter(isRealAgentTestFile)).toEqual([]);
      expect(listed).toContain("test/light/a.test.ts");
      expect(listed).toContain("test/heavy/b.test.ts");
      expect(listed).toContain(serialFile);
      expect(listed).toContain("test/agents/grok/adapter.test.ts");
      const serial = steps.find((step) => step.name === "serial");
      expect(serial?.files).toEqual([serialFile]);
    }
  });

  test("the preload gives each test file its own temporary folder named after it", async () => {
    const root = await tempRoot();
    const testsRoot = join(root, "files");
    const scratch = join(root, "scratch");
    const folder = join(root, "test");
    mkdirSync(testsRoot, { recursive: true });
    mkdirSync(scratch, { recursive: true });
    mkdirSync(folder, { recursive: true });
    const fixture = [
      'import { test } from "bun:test";',
      'import { writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'test("records its temporary folder", () => {',
      '  writeFileSync(join(process.env.TMPDIR ?? "", "seen"), "yes");',
      "});",
      "",
    ].join("\n");
    const one = join(folder, "one.test.ts");
    const two = join(folder, "two.test.ts");
    writeFileSync(one, fixture);
    writeFileSync(two, fixture);
    const preload = join(import.meta.dir, "..", "..", "scripts", "test", "per-file-tmpdir.ts");
    const child = Bun.spawn(
      ["bun", "test", "--preload", preload, "--parallel=1", one, two],
      {
        cwd: root,
        env: {
          ...process.env,
          TMPDIR: scratch,
          RUN_TESTS_TMPDIR_ROOT: testsRoot,
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ code, out, err }).toMatchObject({ code: 0 });
    for (const name of ["test__one.test.ts", "test__two.test.ts"]) {
      const directory = join(testsRoot, name);
      expect(existsSync(directory)).toBe(true);
      expect(readdirSync(directory)).toEqual(["seen"]);
      expect(readFileSync(join(directory, "seen"), "utf8")).toBe("yes");
    }
  });
});

describe("the run's leftover processes", () => {
  test("a real test file that leaves a detached child fails naming its command and test file", async () => {
    const root = await tempRoot();
    const pidFile = join(root, "leftover.pid");
    const path = join(root, "test", "leaves.test.ts");
    const marker = pathToFileURL(join(import.meta.dir, "..", "marker.ts")).href;
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(
      path,
      [
        'import { test } from "bun:test";',
        'import { spawn } from "node:child_process";',
        `import { writeMarker } from ${JSON.stringify(marker)};`,
        'test("leaves a child", () => {',
        `  const child = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], { detached: true, stdio: "ignore", env: process.env });`,
        "  child.unref();",
        `  writeMarker(${JSON.stringify(pidFile)}, String(child.pid));`,
        "});",
        "",
      ].join("\n"),
    );
    const errors: string[] = [];
    const written: string[] = [];
    let pid: number | undefined;
    try {
      const result = await runTests({
        cwd: root,
        env: { PATH: process.env.PATH ?? "" },
        write: (text) => {
          written.push(text);
        },
        writeError: (text) => {
          errors.push(text);
        },
      });
      await waitForFile(pidFile);
      pid = checkedPid(readFileSync(pidFile, "utf8").trim(), "the leftover pid");
      expect(result.exitCode).toBe(LEFTOVER_PROCESS_EXIT);
      const text = errors.join("");
      expect(text).toContain(`${pid} `);
      expect(text).toContain("setInterval");
      expect(text).toContain("test/leaves.test.ts");
      expect(alive(pid)).toBe(true);
      expect(written.join("")).toContain("(pass) leaves a child");
    } finally {
      if (pid !== undefined && alive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      if (pid !== undefined) await waitForGone(pid);
    }
  });

  test("a shell that carries no token but names the run's test folder fails the run", async () => {
    const root = await makeTree(["test/a.test.ts"]);
    const ready = join(root, "ready");
    let child: ReturnType<typeof Bun.spawn> | undefined;
    const errors: string[] = [];
    try {
      const result = await runTests({
        cwd: root,
        env: {},
        runStep: async (_step, context) => {
          const named = join(context.env.TMPDIR ?? "", "files", "test__a.test.ts", "operad-test-left");
          child = Bun.spawn(["sh", "-c", `: '${named}/x'; : > '${ready}'; ${holdLine(root)}`], {
            env: { PATH: process.env.PATH ?? "" },
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
          });
          await waitForFile(ready);
          return { exitCode: 0, output: "" };
        },
        write: () => undefined,
        writeError: (text) => {
          errors.push(text);
        },
      });
      expect(result.exitCode).toBe(LEFTOVER_PROCESS_EXIT);
      const pid = checkedPid(child?.pid, "the leftover shell pid");
      const text = errors.join("");
      expect(text).toContain(`process still running after the run: ${pid} sh -c`);
      expect(text).toContain("operad-test-left");
      expect(text).toContain(" in test/a.test.ts");
      expect(alive(pid)).toBe(true);
    } finally {
      child?.kill("SIGKILL");
      await child?.exited;
    }
  });

  test("the desktop logic step runs test/logic in desktop beside the light tests, and only when asked", async () => {
    const root = await makeTree([
      "test/light/a.test.ts",
      "desktop/test/logic/b.test.ts",
    ]);
    const steps: TestStep[] = [];
    const contexts: TestStepContext[] = [];
    const result = await runTests({
      cwd: root,
      env: {},
      desktopLogic: true,
      runStep: async (step, context) => {
        steps.push(step);
        contexts.push(context);
        return { exitCode: 0, output: "" };
      },
      write: () => undefined,
      writeError: () => undefined,
    });
    expect(result.exitCode).toBe(0);
    expect(steps.map((step) => step.name)).toEqual(["light", "desktopLogic"]);
    const logicIndex = steps.findIndex((step) => step.name === "desktopLogic");
    const logic = steps[logicIndex];
    const logicContext = contexts[logicIndex];
    if (logic === undefined || logicContext === undefined) throw new Error("no desktop logic step");
    expect(logic.files).toEqual(["test/logic"]);
    expect(logic.cwd).toBe(join(root, "desktop"));
    expect(logicContext.cwd).toBe(join(root, "desktop"));
    expect(logic.args.at(-1)).toBe("test/logic");
    expect(logic.args.some((arg) => arg.startsWith("--parallel"))).toBe(false);

    const without: TestStep[] = [];
    await runTests({
      cwd: root,
      env: {},
      runStep: async (step) => {
        without.push(step);
        return { exitCode: 0, output: "" };
      },
      write: () => undefined,
      writeError: () => undefined,
    });
    expect(without.map((step) => step.name)).toEqual(["light"]);
  });
});

test("a missing working folder fails the test runner with one line and starts no step", async () => {
  const root = await tempRoot();
  const missing = join(root, "missing");
  let ran = false;
  const errors: string[] = [];
  const result = await runTests({
    cwd: missing,
    env: {},
    runStep: async () => {
      ran = true;
      return { exitCode: 0, output: "" };
    },
    write: () => undefined,
    writeError: (text) => {
      errors.push(text);
    },
  });
  expect(result.exitCode).toBe(2);
  expect(ran).toBe(false);
  expect(errors).toEqual([`check: the working folder does not exist: ${missing}\n`]);
});

test("a folder deleted during the last test step ends with one line and exit 2", async () => {
  const serialFile = SERIAL_TEST_FILES[0];
  if (serialFile === undefined) throw new Error("no serial test file is named");
  const root = await tempRoot();
  const path = join(root, serialFile);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "");
  const errors: string[] = [];
  const steps: string[] = [];
  const result = await runTests({
    cwd: root,
    env: {},
    runStep: async (step) => {
      steps.push(step.name);
      rmSync(root, { recursive: true, force: true });
      return { exitCode: 7, output: "" };
    },
    write: () => undefined,
    writeError: (text) => {
      errors.push(text);
    },
  });
  expect(steps).toEqual(["serial"]);
  expect(result.exitCode).toBe(2);
  expect(errors).toEqual([`check: the working folder does not exist: ${root}\n`]);
});
