/** The MCP tools over a real git repository, and the bridge as its own process. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { saveCheckRecord } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, ok, open, refused } from "../connection/support.ts";

afterAll(cleanupTempRoots);

function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync({ cmd: ["git", "-C", cwd, ...args], stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

function repository(folder: string): void {
  git(folder, ["init", "-q", "-b", "main"]);
  git(folder, ["config", "user.name", "test"]);
  git(folder, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(folder, ".gitignore"), ".operad/\n.operad-worktrees/\n");
  git(folder, ["add", ".gitignore"]);
  git(folder, ["commit", "-qm", "start"]);
}

function commit(worktree: string, file: string): void {
  writeFileSync(join(worktree, file), "work\n");
  git(worktree, ["add", file]);
  git(worktree, ["commit", "-qm", file]);
}

describe("MCP over a git project", () => {
  test("a task reads back its check log and diff, and a stale review blocks accepting", async () => {
    const f = await fixture({
      alpha: {
        openerMayAccept: true,
        checks: [
          "echo checked-here; head -c 12000 /dev/zero | tr '\\0' 'x'; printf '\\nchecked-tail-end\\n'",
        ],
      },
      prepareFolder: repository,
    });
    const task = await open(f, "one");
    expect(await refused(f, "open_review", { task, text: "look" })).toContain("no commit to review");
    const worktree = f.alpha.ensureWorktree(task);
    if (worktree.kind !== "ready") throw new Error("no worktree");
    commit(worktree.path, "feature.txt");
    f.alpha.tasks.finishWork(task);
    await f.alpha.tasks.runChecks(task);

    const read = await ok(f, "read_task", { task });
    expect(read.diff).toContain("feature.txt");
    expect(read.check).toMatchObject({ passed: true, current: true });
    const tail = (read.check as { log_tail: string }).log_tail;
    expect(tail.trimEnd().endsWith("checked-tail-end")).toBe(true);
    expect(existsSync(join(f.root, "home", "logs", "alpha"))).toBe(true);
    expect(existsSync(join(f.alpha.projectPath, ".operad", "logs"))).toBe(false);

    const head = git(worktree.path, ["rev-parse", "HEAD"]);
    const review = await ok(f, "open_review", { task, text: "look for races" });
    expect(review).toMatchObject({ state: "working", reviews: task, commit: head });
    const reviewTask = f.alpha.tasks.get(String(review.task));
    expect(reviewTask?.review).toEqual({ of: task, commit: head });
    expect(reviewTask?.rules).toMatchObject({ checks: [], doneBy: "checks" });

    commit(worktree.path, "later.txt");
    expect(await refused(f, "accept_task", { task })).toContain("latest review");
    await ok(f, "close_task", { task: String(review.task) });
    // A closed review read nothing, so it blocks nothing.
    expect(await ok(f, "accept_task", { task })).toMatchObject({ state: "working", step: "merge" });
    await f.stop();
  });

  test("a review that changed no file is done without saying so, even after main moved", async () => {
    const f = await fixture({ prepareFolder: repository });
    const folder = f.alpha.projectPath;
    const task = await open(f, "one");
    const worktree = f.alpha.ensureWorktree(task);
    if (worktree.kind !== "ready") throw new Error("no worktree");
    commit(worktree.path, "feature.txt");
    f.alpha.tasks.finishWork(task);
    await f.alpha.tasks.runChecks(task);

    const review = String((await ok(f, "open_review", { task, text: "look" })).task);
    if (f.alpha.ensureWorktree(review).kind !== "ready") throw new Error("no worktree");
    commit(folder, "elsewhere.txt");
    f.alpha.tasks.finishWork(review);
    expect(await f.alpha.tasks.runChecks(review)).toMatchObject({ state: "done", fails: 0, changed: false });
    await f.stop();
  });

  test("a review that changed a file still fails its check", async () => {
    const f = await fixture({ prepareFolder: repository });
    const task = await open(f, "one");
    const worktree = f.alpha.ensureWorktree(task);
    if (worktree.kind !== "ready") throw new Error("no worktree");
    commit(worktree.path, "feature.txt");
    f.alpha.tasks.finishWork(task);
    await f.alpha.tasks.runChecks(task);

    for (const committed of [true, false]) {
      const review = String((await ok(f, "open_review", { task, text: "look" })).task);
      const own = f.alpha.ensureWorktree(review);
      if (own.kind !== "ready") throw new Error("no worktree");
      if (committed) commit(own.path, "edited.txt");
      else writeFileSync(join(own.path, "left.txt"), "edit\n");
      f.alpha.tasks.finishWork(review);
      expect(await f.alpha.tasks.runChecks(review)).toMatchObject({ fails: 1 });
      await ok(f, "close_task", { task: review });
    }
    await f.stop();
  });

  test("a missing check log gives a one-line reason in read_task", async () => {
    const f = await fixture();
    const task = await open(f, "old-log");
    const oldPath = join(f.alpha.projectPath, ".operad", "logs", "gone.log");
    saveCheckRecord(f.store, f.alpha.projectPath, {
      taskId: task,
      repository: f.alpha.projectPath,
      revision: 0,
      commit: "",
      passed: true,
      work: [],
      changedTree: false,
      log: oldPath,
      at: 1,
    });
    const read = await ok(f, "read_task", { task });
    expect(read.check).toMatchObject({
      passed: true,
      log_tail: "the check log is no longer there",
    });
    await f.stop();
  });

  test("operad mcp forwards stdio to the server with a token from the environment", async () => {
    const f = await fixture();
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "../../bin/operad.ts"), "mcp", "--url", f.server.url],
      env: { ...process.env, OPERAD_TOKEN: f.token },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    void child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
    void child.stdin.end();
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(code).toBe(0);
    expect(out).toContain('"name":"open_task"');
    expect(`${out}${err}`).not.toContain(f.token);
    await f.stop();
  });
});
