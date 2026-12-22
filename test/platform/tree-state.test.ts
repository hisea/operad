/** The state of a work tree as one commit, moved between two repositories as between two machines. */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { moveTree, readTreeState, saveTreeState } from "../../src/platform/tree-state.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

/** A merge that ends in a conflict, which git answers as a failure. */
function mergeWithConflict(cwd: string, branch: string): void {
  Bun.spawnSync({ cmd: ["git", "-C", cwd, "merge", "--no-ff", branch], stdout: "ignore", stderr: "ignore" });
}

/** A repository on branch `work/a`, and a second one with the same first commit. */
async function pair(): Promise<{ readonly here: string; readonly there: string }> {
  const root = await tempRoot("operad-tree-state-");
  const here = join(root, "here");
  const there = join(root, "there");
  mkdirSync(here);
  git(here, ["init", "-q", "-b", "main"]);
  writeFileSync(join(here, ".gitignore"), "ignored/\n");
  git(here, ["config", "user.name", "test"]);
  git(here, ["config", "user.email", "test@example.com"]);
  git(here, ["add", ".gitignore"]);
  commitFile(here, "shared.txt", "one\ntwo\nthree\n");
  commitFile(here, "gone.txt");
  git(here, ["checkout", "-q", "-b", "work/a"]);
  git(root, ["clone", "-q", here, there]);
  git(there, ["config", "user.name", "test"]);
  git(there, ["config", "user.email", "test@example.com"]);
  return { here, there };
}

/** Gives `to` the objects of a state, as the connection does. */
function send(from: string, to: string, state: string): void {
  git(from, ["update-ref", "refs/operad/sent", state]);
  git(to, ["fetch", "-q", from, "refs/operad/sent"]);
}

/** What git says of a tree, without what it says of the branch the clone came from. */
const status = (tree: string): string =>
  git(tree, ["status", "--porcelain=v2", "--branch", "--untracked-files=all"])
    .split("\n")
    .filter((line) => !/^# branch\.(upstream|ab) /.test(line))
    .join("\n");

describe("a work tree's state", () => {
  test("holds commits, staged, unstaged and new files, and comes out the same in another repository", async () => {
    const { here, there } = await pair();
    const before = await saveTreeState(here);
    expect(await saveTreeState(there)).toBe(before);

    commitFile(here, "committed.txt");
    writeFileSync(join(here, "shared.txt"), "one\nstaged\nthree\n");
    git(here, ["add", "shared.txt"]);
    writeFileSync(join(here, "shared.txt"), "one\nstaged\nthree\nunstaged\n");
    mkdirSync(join(here, "new folder"));
    writeFileSync(join(here, "new folder", "añadido.sh"), "#!/bin/sh\n");
    chmodSync(join(here, "new folder", "añadido.sh"), 0o755);
    rmSync(join(here, "gone.txt"));
    mkdirSync(join(here, "ignored"));
    writeFileSync(join(here, "ignored", "built"), "here");
    mkdirSync(join(there, "ignored"));
    writeFileSync(join(there, "ignored", "built"), "there");
    const shown = status(here);
    const state = await saveTreeState(here);
    // Saving changes nothing in the tree.
    expect(status(here)).toBe(shown);

    send(here, there, state);
    expect(await moveTree(there, state, { from: before })).toBe("moved");
    expect(status(there)).toBe(shown);
    expect(git(there, ["symbolic-ref", "HEAD"])).toBe("refs/heads/work/a");
    expect(readFileSync(join(there, "shared.txt"), "utf8")).toBe("one\nstaged\nthree\nunstaged\n");
    expect(existsSync(join(there, "gone.txt"))).toBe(false);
    // What git ignores is each machine's own.
    expect(readFileSync(join(there, "ignored", "built"), "utf8")).toBe("there");
    expect(await saveTreeState(there)).toBe(state);
    expect(await moveTree(there, state)).toBe("same");
  });

  test("holds a merge in progress with its conflicts, which the other side can finish", async () => {
    const { here, there } = await pair();
    const before = await saveTreeState(there);
    commitFile(here, "shared.txt", "one\nmine\nthree\n");
    git(here, ["checkout", "-q", "main"]);
    commitFile(here, "shared.txt", "one\ntheirs\nthree\n");
    commitFile(here, "from-main.txt");
    git(here, ["checkout", "-q", "work/a"]);
    mergeWithConflict(here, "main");
    const main = git(here, ["rev-parse", "main"]);
    const shown = status(here);
    expect(shown).toContain("\nu UU ");
    const state = await saveTreeState(here);
    expect((await readTreeState(here, state)).merge).toBe(main);

    send(here, there, state);
    expect(await moveTree(there, state, { from: before })).toBe("moved");
    expect(status(there)).toBe(shown);
    expect(readFileSync(join(there, "shared.txt"), "utf8")).toContain("<<<<<<<");
    expect(git(there, ["rev-parse", "MERGE_HEAD"])).toBe(main);

    writeFileSync(join(there, "shared.txt"), "one\nboth\nthree\n");
    git(there, ["add", "shared.txt"]);
    git(there, ["commit", "-q", "--no-edit"]);
    expect(git(there, ["rev-list", "--parents", "-n", "1", "HEAD"]).split(" ")).toHaveLength(3);
    expect(git(there, ["ls-tree", "--name-only", "HEAD"])).toContain("from-main.txt");
    const merged = await saveTreeState(there);
    send(there, here, merged);
    // The merge that went on here is over once its result is.
    expect(await moveTree(here, merged, { from: state })).toBe("moved");
    expect(status(here)).toBe(status(there));
    expect(existsSync(git(here, ["rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD"]))).toBe(false);
  });

  test("a tree that is not in the state named stays as it is", async () => {
    const { here, there } = await pair();
    const before = await saveTreeState(there);
    commitFile(here, "a.txt");
    const state = await saveTreeState(here);
    send(here, there, state);
    writeFileSync(join(there, "mine.txt"), "mine\n");
    const shown = status(there);
    expect(await moveTree(there, state, { from: before })).toBe("other");
    expect(status(there)).toBe(shown);
    expect(existsSync(join(there, "a.txt"))).toBe(false);
  });

  test("puts a tree on the branch it is given, dropping what the tree had", async () => {
    const { here, there } = await pair();
    commitFile(here, "a.txt");
    const state = await saveTreeState(here);
    send(here, there, state);
    git(there, ["checkout", "-q", "-b", "elsewhere"]);
    writeFileSync(join(there, "stray.txt"), "stray\n");
    expect(await moveTree(there, state, { branch: "work/a" })).toBe("moved");
    expect(status(there)).toBe(status(here));
    expect(existsSync(join(there, "stray.txt"))).toBe(false);
  });
});
