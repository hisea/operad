import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runTests } from "../../scripts/check.ts";
import { alive, checkedPid, cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

// Whether `runTests` calls a suite that failed "tests only": every failed step
// printed a failed-test line and nothing was left behind.
async function testsOnlyOf(
  output: string,
  exitCode: number,
  leave = false,
): Promise<boolean | undefined> {
  const root = await tempRoot();
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test", "a.test.ts"), "");
  const result = await runTests({
    cwd: root,
    env: {},
    runStep: async (_step, context) => {
      const testsRoot = context.env.RUN_TESTS_TMPDIR_ROOT;
      if (leave && testsRoot !== undefined) {
        const directory = join(testsRoot, "test__a.test.ts");
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, "left-behind-abc123"), "left\n");
      }
      return { exitCode, output };
    },
    write: () => undefined,
    writeError: () => undefined,
  });
  return result.testsOnly;
}

describe("runTests says whether the suite failed by named tests only", () => {
  test("a failed step that names a test is tests only", async () => {
    expect(await testsOnlyOf("(fail) group > one [12ms]\n", 1)).toBe(true);
  });

  test("a failed step that names no test is not", async () => {
    expect(await testsOnlyOf("Segmentation fault\n", 139)).toBe(false);
    expect(await testsOnlyOf("a test printed (fail) one [1ms] in a line\n", 1)).toBe(false);
  });

  test("a step that left files behind is not, even when it names a test", async () => {
    expect(await testsOnlyOf("(fail) one [1ms]\n", 1, true)).toBe(false);
  });

  test("a step that left a process alive is not, even when it names a test", async () => {
    const root = await tempRoot();
    mkdirSync(join(root, "test"), { recursive: true });
    writeFileSync(join(root, "test", "a.test.ts"), "");
    const marker = join(root, "child");
    let child: ReturnType<typeof Bun.spawn> | undefined;
    try {
      const result = await runTests({
        cwd: root,
        env: {},
        runStep: async (_step, context) => {
          const env: Record<string, string> = {};
          for (const [name, value] of Object.entries(context.env)) {
            if (value !== undefined) env[name] = value;
          }
          child = Bun.spawn(
            [
              process.execPath,
              "-e",
              `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"); setInterval(() => undefined, 1000);`,
            ],
            { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" },
          );
          await waitForFile(marker);
          return { exitCode: 1, output: "(fail) one [1ms]\n" };
        },
        write: () => undefined,
        writeError: () => undefined,
      });
      expect(result.testsOnly).toBe(false);
      expect(child !== undefined && alive(checkedPid(child.pid, "the child pid"))).toBe(true);
    } finally {
      if (child !== undefined && child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });
});
