import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  REAL_TEST_FILE_ENV,
  REAL_TEST_OPT_IN_ENV,
  agentNameOfRealTestFile,
  classifyRealTestOutput,
  isRealAgentTestFile,
  listRealAgentTestFiles,
  runRealTests,
  type RealTestFileRunner,
} from "../../scripts/test-real.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const REPO_ROOT = join(import.meta.dir, "..", "..");

async function makeTree(files: readonly string[]): Promise<string> {
  const root = await tempRoot();
  for (const file of files) {
    const path = join(root, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "");
  }
  return root;
}

describe("the real agent test command", () => {
  test("the real command's file list is exactly the real-* files", async () => {
    const listed = listRealAgentTestFiles(REPO_ROOT);
    expect(listed.length).toBeGreaterThan(0);
    expect(listed).toEqual([...listed].sort((left, right) => left.localeCompare(right)));
    for (const file of listed) {
      expect(isRealAgentTestFile(file)).toBe(true);
    }
    const onDisk: string[] = [];
    for (const agent of readdirSync(join(REPO_ROOT, "test", "agents"), { withFileTypes: true })) {
      if (!agent.isDirectory()) continue;
      for (const entry of readdirSync(join(REPO_ROOT, "test", "agents", agent.name), {
        withFileTypes: true,
      })) {
        if (!entry.isFile()) continue;
        if (entry.name.startsWith("real-") && entry.name.endsWith(".test.ts")) {
          onDisk.push(`test/agents/${agent.name}/${entry.name}`);
        }
      }
    }
    onDisk.sort((left, right) => left.localeCompare(right));
    expect(listed).toEqual(onDisk);

    const root = await makeTree([
      "test/agents/agy/real-agy.test.ts",
      "test/agents/codex/real-codex.test.ts",
      "test/agents/grok/real-grok.test.ts",
      "test/agents/radian/real-radian.test.ts",
      "test/agents/grok/adapter.test.ts",
      "test/agents/real-orphan.test.ts",
      "test/heavy/serve-launchd.test.ts",
      "test/agents/pi/other.test.ts",
    ]);
    expect(listRealAgentTestFiles(root)).toEqual([
      "test/agents/agy/real-agy.test.ts",
      "test/agents/codex/real-codex.test.ts",
      "test/agents/grok/real-grok.test.ts",
      "test/agents/radian/real-radian.test.ts",
    ]);
  });

  test("runs each real-* file one after another and prints ran or skipped", async () => {
    const root = await makeTree([
      "test/agents/agy/real-agy.test.ts",
      "test/agents/grok/real-grok.test.ts",
    ]);
    const seen: string[] = [];
    const envs: Array<Readonly<Record<string, string | undefined>>> = [];
    const order: string[] = [];
    const runFile: RealTestFileRunner = async (file, env) => {
      seen.push(file);
      envs.push(env);
      order.push(`start ${file}`);
      await Promise.resolve();
      order.push(`end ${file}`);
      if (file.includes("agy")) {
        return { exitCode: 0, output: "(skip) the real agy > case\n" };
      }
      return { exitCode: 0, output: "(pass) the real grok > case\n" };
    };
    const written: string[] = [];
    const result = await runRealTests({
      cwd: root,
      env: {},
      runFile,
      write: (text) => {
        written.push(text);
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.files).toEqual([
      "test/agents/agy/real-agy.test.ts",
      "test/agents/grok/real-grok.test.ts",
    ]);
    expect(seen).toEqual([...result.files]);
    expect(order).toEqual([
      "start test/agents/agy/real-agy.test.ts",
      "end test/agents/agy/real-agy.test.ts",
      "start test/agents/grok/real-grok.test.ts",
      "end test/agents/grok/real-grok.test.ts",
    ]);
    expect(result.skipped).toEqual(["agy"]);
    expect(result.ran).toEqual(["grok"]);
    expect(written.join("")).toContain(
      "test:real: skipped agy: the program is not installed or not signed in",
    );
    expect(written.join("")).toContain("test:real: ran grok");
    const env = envs[0];
    if (env === undefined) throw new Error("no file ran");
    for (const [name, value] of Object.entries(REAL_TEST_FILE_ENV)) {
      expect(env[name]).toBe(value);
    }
    expect(env[REAL_TEST_OPT_IN_ENV]).toBe("1");
  });

  test("fails when a real test fails and does not run the next file", async () => {
    const root = await makeTree([
      "test/agents/agy/real-agy.test.ts",
      "test/agents/grok/real-grok.test.ts",
    ]);
    const seen: string[] = [];
    const runFile: RealTestFileRunner = async (file) => {
      seen.push(file);
      return { exitCode: 1, output: "(fail) the real agy > case [1ms]\n" };
    };
    const written: string[] = [];
    const result = await runRealTests({
      cwd: root,
      env: {},
      runFile,
      write: (text) => {
        written.push(text);
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.failed).toBe("agy");
    expect(seen).toEqual(["test/agents/agy/real-agy.test.ts"]);
    expect(written.join("")).toContain("test:real: failed agy");
  });

  test("classifies bun output as ran, skipped or failed", () => {
    expect(classifyRealTestOutput("(skip) the real grok > case\n", 0)).toBe("skipped");
    expect(classifyRealTestOutput("(pass) the real grok > case\n", 0)).toBe("ran");
    expect(classifyRealTestOutput("(fail) the real grok > case\n", 1)).toBe("failed");
    expect(classifyRealTestOutput("(pass) one\n", 1)).toBe("failed");
    expect(agentNameOfRealTestFile("test/agents/grok/real-grok.test.ts")).toBe("grok");
  });
});
