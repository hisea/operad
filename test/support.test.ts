import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  alive,
  checkedPid,
  cleanupTempRoots,
  pidValue,
  tempRoot,
  waitForPid,
} from "./support.ts";

afterAll(cleanupTempRoots);

describe("pids in tests are checked", () => {
  test("the checked pid parser refuses a value that is not an integer above 1", () => {
    expect(checkedPid(" 42\n", "the test output")).toBe(42);
    expect(checkedPid(42, "the test output")).toBe(42);
    expect(() => checkedPid("0", "the test output")).toThrow(
      'the test output gave "0", which is not an integer above 1',
    );
    expect(() => checkedPid("-4", "the test output")).toThrow("not an integer above 1");
    expect(() => checkedPid("1", "the test output")).toThrow("not an integer above 1");
    expect(() => checkedPid("abc", "the test output")).toThrow('the test output gave "abc"');
    expect(() => checkedPid(undefined, "the test output")).toThrow("the test output gave undefined");
  });

  test("waiting for a pid file checks again when its folder was not there to watch", async () => {
    const root = await tempRoot();
    const folder = join(root, "later");
    const pidFile = join(folder, "agent.pid");
    const waiting = waitForPid(pidFile);
    const script =
      `require("node:fs").mkdirSync(${JSON.stringify(folder)}, { recursive: true }); ` +
      `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, "4242\\n");`;
    const writer = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
    try {
      expect(await waiting).toBe(4242);
    } finally {
      writer.kill("SIGKILL");
    }
  });

  test("a pid file with an invalid pid fails and names the file and value", async () => {
    expect(pidValue("")).toBeUndefined();
    expect(() => pidValue("0", "the pid file")).toThrow('the pid file gave "0"');
    const root = await tempRoot();
    const file = join(root, "bad.pid");
    writeFileSync(file, "0\n");
    await expect(waitForPid(file)).rejects.toThrow(`the pid file ${file} gave "0"`);
  });

  test("alive refuses a pid that is not an integer above 1", () => {
    expect(alive(process.pid)).toBe(true);
    for (const bad of [0, -1, 1, 1.5, Number.NaN]) {
      expect(() => alive(bad)).toThrow(/^alive gave /);
    }
  });
});
