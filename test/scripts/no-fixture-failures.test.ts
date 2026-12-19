import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { FAILED_TEST_LINE } from "../../scripts/check.ts";
import { cleanupTempRoots } from "../support.ts";

afterAll(cleanupTempRoots);

const ROOT = join(import.meta.dir, "..", "..");

// A fixture test that fails or prints a failure line on purpose keeps that
// output inside itself. If it printed into the real output, the server would
// take the line for a failed test, and its rerun by name could pass.
test("the check's own test files print no failed-test line while they pass", async () => {
  const files = ["test/scripts/check.test.ts", "test/scripts/run-tests.test.ts"];
  const child = Bun.spawn(
    [process.execPath, "test", "--timeout", "30000", ...files],
    { cwd: ROOT, env: { ...process.env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const text = `${out}${err}`;
  expect(code).toBe(0);
  const pattern = FAILED_TEST_LINE;
  expect(text.split("\n").filter((line) => pattern.test(line))).toEqual([]);
});
