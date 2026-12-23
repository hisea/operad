// The packaging test is part of a release (scripts/release.ts), not of the
// check: no plan of the check names it to run, and no run of the suite starts it.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DESKTOP_PACKAGE_SKIP_REASON,
  DESKTOP_PACKAGE_TEST_FILE,
  classifyChanges,
  formatPlan,
  planForClassification,
  runTests,
  type CheckSide,
  type TestStepRunner,
} from "../../scripts/check.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const SKIP_LINE = `check: skip: ${DESKTOP_PACKAGE_TEST_FILE} (${DESKTOP_PACKAGE_SKIP_REASON})`;
const SIDES: readonly (CheckSide | undefined)[] = [undefined, "server", "apps"];

describe("the packaging test and the check", () => {
  test.each([
    "scripts/desktop-package.ts",
    "scripts/check.ts",
    "desktop/native/nsh-keychain/src/lib.rs",
    "desktop/app/nsh.json",
    DESKTOP_PACKAGE_TEST_FILE,
  ])("a change to %s plans no packaging test", (file) => {
    for (const side of SIDES) {
      const plan = planForClassification(classifyChanges([file]), { side });
      expect(plan.commands.filter((entry) => entry.command.includes(DESKTOP_PACKAGE_TEST_FILE))).toEqual([]);
      expect(formatPlan(plan).filter((line) => line.includes("desktop-package.test"))).toEqual([]);
    }
  });

  test("a check of everything leaves it out and says so", () => {
    for (const side of SIDES) {
      const plan = planForClassification(classifyChanges([]), { side, all: true, allReason: "OPERAD_CHECK_ALL is set" });
      expect(plan.commands.filter((entry) => entry.command.includes(DESKTOP_PACKAGE_TEST_FILE))).toEqual([]);
      expect(formatPlan(plan).filter((line) => line.includes("desktop-package.test"))).toEqual([SKIP_LINE]);
    }
  });

  test("no run of the suite starts it, whatever the environment says", async () => {
    const root = await tempRoot();
    for (const file of ["test/light/a.test.ts", "test/heavy/serve-launchd.test.ts", DESKTOP_PACKAGE_TEST_FILE]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    for (const side of SIDES) {
      const files: string[] = [];
      const runStep: TestStepRunner = async (step) => {
        files.push(...step.files);
        return { exitCode: 0, output: "" };
      };
      await runTests({ cwd: root, env: { OPERAD_PACKAGE_TEST: "1" }, side, runStep, write: () => undefined, writeError: () => undefined });
      expect(files.length).toBeGreaterThan(0);
      expect(files).not.toContain(DESKTOP_PACKAGE_TEST_FILE);
    }
  });
});
