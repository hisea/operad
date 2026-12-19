import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectSettings } from "../../src/tasks/project-settings.ts";
import { holdFolder } from "../../src/platform/index.ts";
import { removeWorktree } from "../../src/projects/worktree.ts";
import { removeTaskWorktree } from "../../src/projects/cleanup.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync({ cmd: ["git", "-C", cwd, ...args], stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

async function repo(): Promise<{ root: string; tree: string }> {
  const root = await tempRoot();
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.name", "test"]);
  git(root, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(root, ".gitignore"), ".operad-worktrees/\nignored\n");
  writeFileSync(join(root, "tracked"), "original\n");
  git(root, ["add", ".gitignore", "tracked"]);
  git(root, ["commit", "-qm", "initial"]);
  const tree = join(root, ".operad-worktrees", "task");
  git(root, ["worktree", "add", "-qb", "work/task", tree]);
  return { root, tree };
}

const options = (root: string, branch: boolean) => ({ projectPath: root, settings: defaultProjectSettings(), taskId: "task", branch });

test("keeps tracked and untracked changes", async () => {
  const { root, tree } = await repo();
  writeFileSync(join(tree, "tracked"), "changed\n");
  expect(removeTaskWorktree(options(root, true))).toBe("changes");
  git(tree, ["restore", "tracked"]);
  writeFileSync(join(tree, "new"), "new\n");
  expect(removeTaskWorktree(options(root, true))).toBe("changes");
  expect(existsSync(join(tree, "new"))).toBe(true);
  expect(git(root, ["branch", "--list", "work/task"])).toContain("work/task");
});

test("removes a clean tree and its merged branch even with ignored files", async () => {
  const { root, tree } = await repo();
  writeFileSync(join(tree, "ignored"), "ignored\n");
  expect(removeTaskWorktree(options(root, true))).toBe("removed");
  expect(existsSync(tree)).toBe(false);
  expect(git(root, ["branch", "--list", "work/task"])).toBe("");
});

test("keeps the branch when removal is requested without branch deletion", async () => {
  const { root, tree } = await repo();
  expect(removeTaskWorktree(options(root, false))).toBe("removed");
  expect(existsSync(tree)).toBe(false);
  expect(git(root, ["branch", "--list", "work/task"])).toContain("work/task");
});

test("does not remove an unregistered folder", async () => {
  const root = await tempRoot();
  git(root, ["init", "-q", "-b", "main"]);
  const tree = join(root, ".operad-worktrees", "task");
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(tree, "work"), "keep\n");
  expect(removeTaskWorktree(options(root, true))).toBe("failed");
  expect(existsSync(join(tree, "work"))).toBe(true);
});


test("reports when a branch cannot be deleted", async () => {
  const { root, tree } = await repo();
  writeFileSync(join(tree, "tracked"), "new commit\n");
  git(tree, ["add", "tracked"]);
  git(tree, ["commit", "-qm", "unmerged"]);
  expect(removeTaskWorktree(options(root, true))).toBe("branch-failed");
  expect(existsSync(tree)).toBe(false);
  expect(git(root, ["branch", "--list", "work/task"])).toContain("work/task");
});

test("removes a merged branch from the remote but keeps a closed branch", async () => {
  const first = await repo();
  const remote = join(first.root, "remote.git");
  git(first.root, ["init", "-q", "--bare", remote]);
  git(first.root, ["remote", "add", "origin", remote]);
  git(first.root, ["push", "-q", "-u", "origin", "main", "work/task"]);
  expect(removeTaskWorktree(options(first.root, true))).toBe("removed");
  expect(git(first.root, ["ls-remote", "--heads", "origin", "work/task"])).toBe("");

  const second = await repo();
  const otherRemote = join(second.root, "remote.git");
  git(second.root, ["init", "-q", "--bare", otherRemote]);
  git(second.root, ["remote", "add", "origin", otherRemote]);
  git(second.root, ["push", "-q", "-u", "origin", "main", "work/task"]);
  expect(removeTaskWorktree(options(second.root, false))).toBe("removed");
  expect(git(second.root, ["ls-remote", "--heads", "origin", "work/task"])).toContain("refs/heads/work/task");
});


test("an explicit removal releases a held folder when given a home", async () => {
  const { root, tree } = await repo();
  const home = join(root, "home");
  const child = Bun.spawn({ cmd: ["sh", "-c", "printf ready; exec cat"], cwd: tree, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const reader = child.stdout.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("ready");
  const hold = holdFolder({ home, folder: tree, pid: child.pid });
  try {
    await removeWorktree({ ...options(root, false), home });
    expect(hold.released()).toBe(true);
    await child.exited;
    expect(existsSync(tree)).toBe(false);
  } finally {
    child.kill();
    await child.exited;
    hold.drop();
  }
});

test("explicit removal discards a dirty tree and unmerged branch", async () => {
  const { root, tree } = await repo();
  writeFileSync(join(tree, "tracked"), "committed\n");
  git(tree, ["add", "tracked"]);
  git(tree, ["commit", "-qm", "unmerged"]);
  writeFileSync(join(tree, "untracked"), "discard\n");
  await removeWorktree(options(root, true));
  expect(existsSync(tree)).toBe(false);
  expect(git(root, ["branch", "--list", "work/task"])).toBe("");
});

test("explicit removal discards an unregistered folder", async () => {
  const root = await tempRoot();
  git(root, ["init", "-q", "-b", "main"]);
  const tree = join(root, ".operad-worktrees", "task");
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(tree, "work"), "discard\n");
  await removeWorktree(options(root, false));
  expect(existsSync(tree)).toBe(false);
});

test("explicit removal deletes the remote branch", async () => {
  const { root } = await repo();
  const remote = join(root, "remote.git");
  git(root, ["init", "-q", "--bare", remote]);
  git(root, ["remote", "add", "origin", remote]);
  git(root, ["push", "-q", "-u", "origin", "main", "work/task"]);
  await removeWorktree(options(root, true));
  expect(git(root, ["ls-remote", "--heads", "origin", "work/task"])).toBe("");
});

test("explicit removal falls back when Git refuses a locked tree", async () => {
  const { root, tree } = await repo();
  git(root, ["worktree", "lock", tree]);
  await removeWorktree(options(root, false));
  expect(existsSync(tree)).toBe(false);
});
