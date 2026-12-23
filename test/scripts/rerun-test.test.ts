import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LEFTOVER_PROCESS_EXIT } from "../../scripts/check-env.ts";
import { HEAVY_LOCK_WAIT_LINE } from "../../scripts/check.ts";
import { countJunit, rerunProblem, rerunTest } from "../../scripts/rerun-test.ts";
import { withLockFile } from "../../src/platform/index.ts";
import { CHECK_MACHINE_WAIT_PREFIX } from "../../src/platform/support.ts";
import { cleanupTempRoots, tempRoot, waitForFile, waitForGone } from "../support.ts";

afterAll(cleanupTempRoots);

const SCRIPT = join(import.meta.dir, "..", "..", "scripts", "rerun-test.ts");
const MARKER = join(import.meta.dir, "..", "marker.ts");

// Runs scripts/rerun-test.ts in a folder holding one fake test file.
async function rerun(
  source: string,
  pattern: string,
): Promise<{ readonly code: number; readonly out: string }> {
  const root = await tempRoot();
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test", "fake.test.ts"), source);
  const child = Bun.spawn([process.execPath, SCRIPT, pattern], {
    cwd: root,
    env: { ...process.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, out: `${out}${err}` };
}

const FAKE = [
  'import { describe, expect, test } from "bun:test";',
  'test("steady case", () => {});',
  'test("broken case", () => { expect(1).toBe(2); });',
  'test.skip("skipped case", () => {});',
  'test.todo("planned case");',
  'describe("group", () => { test("inner case", () => {}); });',
  "",
].join("\n");

describe("scripts/rerun-test.ts", () => {
  test("a test that ran and passed passes", async () => {
    const result = await rerun(FAKE, "^steady case$");
    expect(result.code).toBe(0);
  });

  test("a test in a group passes by its joined name", async () => {
    expect((await rerun(FAKE, "^group inner case$")).code).toBe(0);
  });

  test("a test that fails fails", async () => {
    const result = await rerun(FAKE, "^broken case$");
    expect(result.code).toBe(1);
  });

  test("a desktop logic test is found and rerun in desktop", async () => {
    for (const [pattern, expected] of [
      ["^steady case$", 0],
      ["^broken case$", 1],
    ] as const) {
      const root = await tempRoot();
      // As in the repository, the root's test discovery sees only test/.
      writeFileSync(join(root, "bunfig.toml"), "[test]\nroot = \"test\"\n");
      const rootTest = join(root, "test", "other.test.ts");
      mkdirSync(dirname(rootTest), { recursive: true });
      writeFileSync(rootTest, 'import { test } from "bun:test";\ntest("other case", () => {});\n');
      const file = join(root, "desktop", "test", "logic", "fake.test.ts");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, FAKE);
      // Through the script as a child, so a failed test's line stays out of this run's log.
      const child = Bun.spawn([process.execPath, SCRIPT, pattern], {
        cwd: root,
        env: { ...process.env },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, , code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect({ pattern, code }).toEqual({ pattern, code: expected });
      if (expected === 0) expect(out).not.toContain("desktop/test/logic/fake.test.ts");
    }
  });

  test("a pattern that matches no test fails", async () => {
    const result = await rerun(FAKE, "^no such case$");
    expect(result.code).toBe(1);
    expect(result.out).toContain("no test ran and passed");
  });

  test("a test that is only skipped, or only planned, fails", async () => {
    expect((await rerun(FAKE, "^skipped case$")).code).toBe(1);
    expect((await rerun(FAKE, "^planned case$")).code).toBe(1);
  });

  test("a failed test among passed ones fails", async () => {
    expect((await rerun(FAKE, "case$")).code).toBe(1);
  });

  test("a test that leaves a file in its temporary folder fails with the leftover status", async () => {
    const source = [
      'import { test } from "bun:test";',
      'import { writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'import { tmpdir } from "node:os";',
      'test("messy case", () => { writeFileSync(join(tmpdir(), "left-behind.txt"), "x"); });',
      "",
    ].join("\n");
    const result = await rerun(source, "^messy case$");
    expect(result.code).toBe(70);
    expect(result.out).toContain("left 1 entries in its temporary directory");
  });

  test("a test that leaves a process alive fails with the leftover-process status", async () => {
    const pidFile = join(await tempRoot(), "pid");
    const source = [
      'import { test } from "bun:test";',
      `test("lingering case", () => {`,
      `  Bun.spawn([process.execPath, "-e", ${JSON.stringify(
        `const { writeMarker } = require(${JSON.stringify(MARKER)}); writeMarker(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => undefined, 1000);`,
      )}], { env: { ...process.env }, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();`,
      "});",
      "",
    ].join("\n");
    const result = await rerun(source, "^lingering case$");
    await waitForFile(pidFile);
    try {
      expect(result.code).toBe(LEFTOVER_PROCESS_EXIT);
      expect(result.out).toContain("process still running after the run");
    } finally {
      const pid = Number(readFileSync(pidFile, "utf8"));
      process.kill(pid, "SIGKILL");
      await waitForGone(pid);
    }
  });

  test("a rerun of an ordinary test does not wait for the heavy machine lock", async () => {
    const root = await tempRoot();
    const lockPath = join(root, "check.lock");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = withLockFile(lockPath, async () => {
      entered.resolve();
      await release.promise;
    }, { timeoutMs: Number.POSITIVE_INFINITY });
    try {
      await entered.promise;
      mkdirSync(join(root, "test"), { recursive: true });
      writeFileSync(join(root, "test", "fake.test.ts"), FAKE);
      let touched = false;
      const code = await rerunTest("^steady case$", {
        cwd: root,
        env: { ...process.env },
        lockPath,
        log: () => undefined,
        lockWait: async () => {
          touched = true;
          throw new Error("the lock was touched");
        },
      });
      expect(code).toBe(0);
      expect(touched).toBe(false);
    } finally {
      release.resolve();
      await holder;
    }
  });

  test("a rerun of a heavy Mac test waits for the heavy machine lock", async () => {
    const root = await tempRoot();
    const lockPath = join(root, "check.lock");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = withLockFile(lockPath, async () => {
      entered.resolve();
      await release.promise;
    }, { timeoutMs: Number.POSITIVE_INFINITY });
    const waitCalled = Promise.withResolvers<void>();
    const releaseWait = Promise.withResolvers<void>();
    try {
      await entered.promise;
      const file = join(root, "test", "heavy", "desktop-package.test.ts");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        'import { expect, test } from "bun:test";\ntest("packages the real desktop app", () => { expect(1).toBe(1); });\n',
      );
      const lines: string[] = [];
      const running = rerunTest("^packages the real desktop app$", {
        cwd: root,
        env: { ...process.env, OPERAD_PACKAGE_TEST: "1" },
        lockPath,
        writeError: () => undefined,
        log: (line) => {
          lines.push(line);
          if (line === HEAVY_LOCK_WAIT_LINE) waitCalled.resolve();
        },
        lockWait: async () => {
          await releaseWait.promise;
        },
      });
      await Promise.race([
        waitCalled.promise.then(() => "waiting" as const),
        running.then(() => "finished" as const),
      ]).then((next) => {
        expect(next).toBe("waiting");
      });
      expect(lines).toContain(HEAVY_LOCK_WAIT_LINE);
      release.resolve();
      await holder;
      releaseWait.resolve();
      expect(await running).toBe(0);
    } finally {
      release.resolve();
      releaseWait.resolve();
      await holder.catch(() => undefined);
    }
  });

  test("a rerun that took the heavy lock prints a line that ends the timeout hold before its test starts", async () => {
    const root = await tempRoot();
    const lockPath = join(root, "check.lock");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = withLockFile(lockPath, async () => {
      entered.resolve();
      await release.promise;
    }, { timeoutMs: Number.POSITIVE_INFINITY });
    const started = join(root, "started");
    const go = join(root, "go");
    const releaseWait = Promise.withResolvers<void>();
    let running: Promise<number> | undefined;
    try {
      await entered.promise;
      const file = join(root, "test", "heavy", "desktop-package.test.ts");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        [
          'import { expect, test } from "bun:test";',
          'import { existsSync, watch, writeFileSync } from "node:fs";',
          `const started = ${JSON.stringify(started)};`,
          `const go = ${JSON.stringify(go)};`,
          `const folder = ${JSON.stringify(root)};`,
          'test("packages the real desktop app", async () => {',
          '  writeFileSync(started, "started\\n");',
          '  await new Promise<void>((resolve) => {',
          '    let watcher: { close(): void } | undefined;',
          '    const done = (): void => {',
          '      if (!existsSync(go)) return;',
          '      watcher?.close();',
          '      resolve();',
          '    };',
          '    watcher = watch(folder, done);',
          '    done();',
          '  });',
          '  expect(1).toBe(1);',
          '});',
          "",
        ].join("\n"),
      );
      const lines: string[] = [];
      const waitCalled = Promise.withResolvers<void>();
      running = rerunTest("^packages the real desktop app$", {
        cwd: root,
        env: { ...process.env, OPERAD_PACKAGE_TEST: "1" },
        lockPath,
        writeError: () => undefined,
        log: (line) => lines.push(line),
        lockWait: async () => {
          waitCalled.resolve();
          await releaseWait.promise;
        },
      });
      await waitCalled.promise;
      expect(lines).toContain(HEAVY_LOCK_WAIT_LINE);
      release.resolve();
      await holder;
      releaseWait.resolve();
      await waitForFile(started);
      const last = lines.at(-1);
      expect(last?.startsWith(CHECK_MACHINE_WAIT_PREFIX)).toBe(false);
      writeFileSync(go, "go\n");
      expect(await running).toBe(0);
    } finally {
      writeFileSync(go, "go\n");
      release.resolve();
      releaseWait.resolve();
      await holder.catch(() => undefined);
      await running?.catch(() => undefined);
    }
  });

  test("a rerun of a packaging test with the variable unset does not take the heavy lock", async () => {
    const root = await tempRoot();
    const lockPath = join(root, "check.lock");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = withLockFile(lockPath, async () => {
      entered.resolve();
      await release.promise;
    }, { timeoutMs: Number.POSITIVE_INFINITY });
    try {
      await entered.promise;
      const file = join(root, "test", "heavy", "desktop-package.test.ts");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        'import { expect, test } from "bun:test";\ntest("packages the real desktop app", () => { expect(1).toBe(1); });\n',
      );
      let touched = false;
      const code = await rerunTest("^packages the real desktop app$", {
        cwd: root,
        env: { ...process.env, OPERAD_PACKAGE_TEST: "0" },
        lockPath,
        log: () => undefined,
        lockWait: async () => {
          touched = true;
          throw new Error("the lock was touched");
        },
      });
      expect(code).toBe(0);
      expect(touched).toBe(false);
    } finally {
      release.resolve();
      await holder;
    }
  });

  test("it needs exactly one pattern", async () => {
    const child = Bun.spawn([process.execPath, SCRIPT], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await child.exited).toBe(2);
  });

  test("the verdict reads the report, not the text or the exit status", () => {
    const passed = '<testcase name="a" classname="" time="0" />';
    const failed =
      '<testcase name="b" classname=""><failure type="x" message="m">m</failure></testcase>';
    const skipped = '<testcase name="c" classname=""><skipped /></testcase>';
    expect(countJunit(`${passed}${failed}${skipped}`)).toEqual({
      passed: 1,
      failed: 1,
      skipped: 1,
    });
    expect(rerunProblem({ passed: 0, failed: 0, skipped: 3 }, 0)).toContain("no test ran");
    expect(rerunProblem({ passed: 1, failed: 0, skipped: 0 }, 0)).toBeUndefined();
    expect(rerunProblem({ passed: 1, failed: 1, skipped: 0 }, 0)).toContain("failed");
    expect(rerunProblem({ passed: 1, failed: 0, skipped: 0 }, 1)).toContain("exited 1");
  });
});
