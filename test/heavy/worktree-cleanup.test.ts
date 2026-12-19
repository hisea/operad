import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectSettings } from "../../src/tasks/project-settings.ts";
import { holdFolder } from "../../src/platform/index.ts";
import { removeWorktree } from "../../src/projects/worktree.ts";
import { branchRefusedLine, removeTaskWorktree } from "../../src/projects/cleanup.ts";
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

test("retries a remote branch deletion when its work tree is already gone", async () => {
  const { root, tree } = await repo();
  const remote = join(root, "remote.git");
  const hidden = join(root, "remote-hidden.git");
  git(root, ["init", "-q", "--bare", remote]);
  git(root, ["remote", "add", "origin", remote]);
  git(root, ["push", "-q", "-u", "origin", "main", "work/task"]);
  renameSync(remote, hidden);
  expect(removeTaskWorktree(options(root, true))).toBe("branch-failed");
  expect(existsSync(tree)).toBe(false);
  expect(git(root, ["branch", "--list", "work/task"])).toBe("");
  renameSync(hidden, remote);
  expect(removeTaskWorktree(options(root, true))).toBe("absent");
  expect(git(root, ["ls-remote", "--heads", "origin", "work/task"])).toBe("");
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

type Upstream = "none" | "stale";

// A task branch merged into main with `--no-ff`, as the server merges.
async function mergedRepo(later: boolean, upstream: Upstream, headOn: "main" | "other"): Promise<{ root: string; tree: string }> {
  const { root, tree } = await repo();
  git(root, ["branch", "other"]);
  if (upstream === "stale") {
    const remote = join(root, "remote.git");
    git(root, ["init", "-q", "--bare", remote]);
    git(root, ["remote", "add", "origin", remote]);
    git(root, ["push", "-q", "origin", "main"]);
    git(root, ["fetch", "-q", "origin"]);
    git(root, ["branch", "--set-upstream-to=origin/main", "work/task"]);
  }
  writeFileSync(join(tree, "work"), "work\n");
  git(tree, ["add", "work"]);
  git(tree, ["commit", "-qm", "work"]);
  if (later) {
    writeFileSync(join(root, "later"), "later\n");
    git(root, ["add", "later"]);
    git(root, ["commit", "-qm", "later main"]);
    git(tree, ["merge", "-q", "--no-ff", "--no-edit", "main"]);
  }
  git(root, ["merge", "-q", "--no-ff", "-m", "Merge work/task", "work/task"]);
  if (headOn === "other") git(root, ["checkout", "-q", "other"]);
  return { root, tree };
}

test("a merged task's branch is deleted in every case git's own check could refuse", async () => {
  for (const later of [false, true]) {
    for (const upstream of ["none", "stale"] as const) {
      for (const headOn of ["main", "other"] as const) {
        const { root } = await mergedRepo(later, upstream, headOn);
        expect(removeTaskWorktree(options(root, true))).toBe("removed");
        expect(git(root, ["branch", "--list", "work/task"])).toBe("");
      }
    }
  }
});

test("git branch -d refuses a merged branch when the checked-out branch does not hold it", async () => {
  for (const upstream of ["none", "stale"] as const) {
    const { root, tree } = await mergedRepo(true, upstream, "other");
    git(root, ["worktree", "remove", tree]);
    expect(() => git(root, ["branch", "-d", "work/task"])).toThrow("not fully merged");
    // The tree is already gone: the next pass finishes the branch.
    expect(removeTaskWorktree(options(root, true))).toBe("absent");
    expect(git(root, ["branch", "--list", "work/task"])).toBe("");
  }
});

test("an absent tree with an unmerged branch keeps the branch", async () => {
  const { root, tree } = await repo();
  writeFileSync(join(tree, "work"), "work\n");
  git(tree, ["add", "work"]);
  git(tree, ["commit", "-qm", "unmerged"]);
  git(root, ["worktree", "remove", tree]);
  const reasons: string[] = [];
  expect(removeTaskWorktree({ ...options(root, true), refused: (reason) => reasons.push(reason) })).toBe("branch-failed");
  expect(reasons).toEqual(["not merged into main"]);
  expect(git(root, ["branch", "--list", "work/task"])).toContain("work/task");
  expect(removeTaskWorktree(options(root, false))).toBe("absent");
  expect(git(root, ["branch", "--list", "work/task"])).toContain("work/task");
});

test("a merged branch checked out elsewhere is kept with git's own message", async () => {
  const { root, tree } = await mergedRepo(false, "none", "main");
  git(root, ["worktree", "remove", tree]);
  git(root, ["worktree", "add", "-q", join(root, ".operad-worktrees", "elsewhere"), "work/task"]);
  const reasons: string[] = [];
  expect(removeTaskWorktree({ ...options(root, true), refused: (reason) => reasons.push(reason) })).toBe("branch-failed");
  expect(reasons).toHaveLength(1);
  expect(reasons[0]).toContain("work/task");
  expect(reasons[0]).not.toContain("not merged into");
  expect(git(root, ["branch", "--list", "work/task"])).toContain("work/task");
});

test("the log line says why a branch was kept", () => {
  expect(branchRefusedLine("abcd", "not merged into main")).toBe("task abcd: could not delete branch work/abcd: not merged into main");
});
