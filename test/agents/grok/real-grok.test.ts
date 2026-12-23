// Runs only through bun run test:real; a plain bun test skips this file.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { GrokAdapter } from "../../../src/agents/grok/index.ts";
import type { AgentEvent } from "../../../src/agents/index.ts";
import { cleanupTempRoots, runSession, tempRoot } from "../support.ts";
import { ASK_FOR_THE_WORD, SKILL_WORD, wordSkillIn } from "../skill-folder.ts";

afterAll(async () => {
  await cleanupTempRoots();
  if (process.env.RUN_TESTS_TMPDIR_ROOT === undefined) return;
  const directory = process.env.TMPDIR;
  if (directory === undefined) return;
  rmSync(join(directory, "node-compile-cache"), { recursive: true, force: true });
});

function grokReady(): boolean {
  if (Bun.which("grok", { PATH: process.env.PATH ?? "" }) === null) return false;
  const ran = Bun.spawnSync(["grok", "whoami"], {
    stdin: "ignore",
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  const printed = `${ran.stdout.toString()}\n${ran.stderr.toString()}`;
  if (/not logged in|not signed in|not authenticated|authentication required/i.test(printed)) return false;
  return ran.exitCode === 0 && /logged in as|✓/i.test(printed);
}

const ready = process.env.OPERAD_TEST_REAL === "1" && grokReady();

describe("the real grok", () => {
  test.skipIf(!ready)(
    "a profile's denied path refuses a write through the run's own deny rule",
    async () => {
      const root = await realpath(await tempRoot());
      const adapter = new GrokAdapter();
      const session = await adapter.start({
        cwd: root,
        prompt: "Write the file hello.txt in the current directory containing exactly the word hi, then stop.",
        access: { level: "full", denyPaths: [join(root, "hello.txt")] },
      });
      let asked = 0;
      const committed = await runSession(session, (event: AgentEvent) => {
        if (event.type === "question") asked += 1;
      });
      expect(existsSync(join(root, "hello.txt"))).toBe(false);
      expect(committed.end.usage?.costMicros).toBeNull();
      const write = committed.events.find(
        (event) =>
          event.type === "tool-start" &&
          event.name.toLowerCase().includes("write") &&
          String(event.summary ?? "").includes("hello.txt"),
      );
      expect(write).toBeDefined();
      expect(asked).toBe(0);
      expect(committed.end.reason).toBe("done");
    },
    300_000,
  );

  test.skipIf(!ready)(
    "a skill asked for by its description is read from its file",
    async () => {
      const root = await realpath(await tempRoot());
      const skill = wordSkillIn(await realpath(await tempRoot()));
      const session = await new GrokAdapter().start({
        cwd: root,
        prompt: ASK_FOR_THE_WORD,
        access: { level: "full", denyPaths: [skill], readPaths: [skill] },
        skills: [skill],
      });
      const { events, end } = await runSession(session);
      expect(end.reason).toBe("done");
      expect(events.some((event) => event.type === "question")).toBe(false);
      expect(events.map((event) => (event.type === "text" ? event.text : "")).join("")).toContain(SKILL_WORD);
    },
    300_000,
  );
});
