import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots } from "../support.ts";

afterAll(cleanupTempRoots);

const ROOT = join(import.meta.dir, "..", "..");

// The server's pattern for a failed test's line, from the project's own settings.
function failedPattern(): RegExp {
  const text = readFileSync(join(ROOT, ".operad", "project.json"), "utf8");
  const parsed: unknown = JSON.parse(text);
  const checks = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "checks") : [];
  const first: unknown = Array.isArray(checks) ? checks[0] : undefined;
  const failed: unknown =
    typeof first === "object" && first !== null ? Reflect.get(first, "failed") : undefined;
  const match: unknown =
    typeof failed === "object" && failed !== null ? Reflect.get(failed, "match") : undefined;
  if (typeof match !== "string") throw new Error("project.json has no failed.match");
  return new RegExp(match, "m");
}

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
  const pattern = failedPattern();
  expect(text.split("\n").filter((line) => pattern.test(line))).toEqual([]);
});
