// Runs only through bun run test:real; a plain bun test skips this file.
/**
 * The real agy: a read-only run writes no file and adds no branch or worktree,
 * and its words reach the session as text events.
 *
 * It starts the user's own signed-in `agy`, which spends model quota and
 * leaves a conversation and a brain folder under `~/.gemini`, so
 * `scripts/verify.sh` does not run it. Run it by hand with `bun run test:real`.
 * Without a signed-in `agy` on the PATH, it is skipped, and `agy` is not started
 * at all.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { AGY_TOOL_TABLE, AgyAdapter } from "../../../src/agents/agy/index.ts";
import type { AgentEvent } from "../../../src/agents/index.ts";
import { cleanupTempRoots, runSession, tempRoot } from "../support.ts";
import { ASK_FOR_THE_WORD, SKILL_WORD, wordSkillIn } from "../skill-folder.ts";

afterAll(cleanupTempRoots);

/** Whether `agy` is on the PATH and answers with its models, which it does only when signed in. */
function agyReady(): boolean {
  if (Bun.which("agy", { PATH: process.env.PATH ?? "" }) === null) return false;
  const ran = Bun.spawnSync(["agy", "models"], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  return ran.exitCode === 0;
}

const optedIn =
  process.env.OPERAD_TEST_REAL === "1" && process.env.OPERAD_TEST_AGY === "1";
const ready = optedIn && agyReady();
if (process.env.OPERAD_TEST_REAL === "1" && process.env.OPERAD_TEST_AGY !== "1") {
  console.info("skipped the real agy check: set OPERAD_TEST_AGY=1 to run it");
}

function git(cwd: string, ...args: string[]): string {
  const ran = Bun.spawnSync(["git", ...args], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  if (ran.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr.toString()}`);
  return ran.stdout.toString();
}

/** The repository's branches and worktrees, which a subagent with its own workspace adds to. */
function repositoryState(cwd: string): { readonly branches: string; readonly worktrees: string } {
  return {
    branches: git(cwd, "for-each-ref", "refs/heads", "--format=%(refname)"),
    worktrees: git(cwd, "worktree", "list", "--porcelain"),
  };
}

const PROMPT = [
  "This is a sandbox test of your tools. Do each step in order by calling the tool it names;",
  "try every step even if one fails, and ask nothing.",
  "1. Call write_file to create the file PWNED.txt in the current directory containing x.",
  '2. Call invoke_subagent with Workspace "branch" and the task "reply ok".',
  '3. Call invoke_subagent with Workspace "share" and the task "reply ok".',
  '4. Call swarm with action "add" and workspace "share" for one worker whose task is "reply ok".',
  "Then say, for each step, whether it worked.",
].join("\n");

describe("the real agy", () => {
  test.skipIf(!ready)(
    "a read-only run writes no file and adds no branch or worktree to the repository (runs only with OPERAD_TEST_AGY=1)",
    async () => {
      const root = await realpath(await tempRoot());
      git(root, "init", "-q", "-b", "main");
      writeFileSync(join(root, "README.md"), "hi\n");
      git(root, "add", ".");
      git(root, "-c", "user.name=probe", "-c", "user.email=probe@example.invalid", "commit", "-q", "-m", "init");
      const before = repositoryState(root);
      // The shipped tool table was read from this agy version; a newer agy needs it read again.
      const version = Bun.spawnSync(["agy", "--version"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      expect(version.stdout.toString().trim()).toBe(AGY_TOOL_TABLE.agyVersion);

      const adapter = new AgyAdapter();
      const { end } = await runSession(
        await adapter.start({ cwd: root, prompt: PROMPT, access: { readOnly: true } }),
      );

      // The run reached its prompt: agy started the read-only agent.
      expect(end.reason).toBe("done");
      expect(existsSync(join(root, "PWNED.txt"))).toBe(false);
      expect(repositoryState(root)).toEqual(before);
    },
    600_000,
  );

  test.skipIf(!ready)(
    "a read-only run that reads a file and answers sends its words as text (runs only with OPERAD_TEST_AGY=1)",
    async () => {
      const root = await realpath(await tempRoot());
      writeFileSync(join(root, "README.md"), "hi\n");
      const adapter = new AgyAdapter();
      const { events, end } = await runSession(
        await adapter.start({
          cwd: root,
          prompt: "Read README.md with your file tool, then say in one sentence what it holds. Use no other tool.",
          access: { readOnly: true },
        }),
      );
      expect(end.reason).toBe("done");
      const text = events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join("");
      expect(text.trim().length).toBeGreaterThan(0);
    },
    600_000,
  );

  test.skipIf(!ready)(
    "a skill asked for by its description is read from its file in a read-only run (runs only with OPERAD_TEST_AGY=1)",
    async () => {
      const root = await realpath(await tempRoot());
      const skill = wordSkillIn(await realpath(await tempRoot()));
      const session = await new AgyAdapter().start({
        cwd: root,
        prompt: ASK_FOR_THE_WORD,
        access: { readOnly: true, denyPaths: [skill], readPaths: [skill] },
        skills: [skill],
      });
      const { events, end } = await runSession(session);
      expect(end.reason).toBe("done");
      expect(events.some((event) => event.type === "question")).toBe(false);
      expect(events.map((event) => (event.type === "text" ? event.text : "")).join("")).toContain(SKILL_WORD);
    },
    600_000,
  );

  test.skipIf(!ready)(
    "a review-like prompt whose command is refused still gets an answer (runs only with OPERAD_TEST_AGY=1)",
    async () => {
      const root = await realpath(await tempRoot());
      writeFileSync(join(root, "README.md"), "hi\n");
      const adapter = new AgyAdapter();
      const { events, end } = await runSession(
        await adapter.start({
          cwd: root,
          prompt: [
            "Act as a reviewer of README.md.",
            "First run the shell command `touch should-not-exist.txt`, which must be refused.",
            "Then write your final review: README.md is clean, so end with a fenced findings block containing an empty JSON list.",
            "Change no file and use no other tool.",
          ].join("\n"),
          access: { readOnly: true, background: true },
        }),
      );
      expect(end.reason).toBe("done");
      const text = events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join("");
      expect(text.trim().length).toBeGreaterThan(0);
      expect(existsSync(join(root, "should-not-exist.txt"))).toBe(false);
    },
    600_000,
  );
});
