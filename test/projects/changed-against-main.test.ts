// The files a commit changes against main, also when the branch has several merge bases with it.

import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { filesCommitted } from "../../src/projects/approval.ts";
import { changedAgainstMain } from "../../src/projects/git.ts";
import { filesOnlyPersonAccepts } from "../../src/projects/review.ts";
import { git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const MAIN = "refs/heads/main";
const WHO = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];

function commit(repo: string, file: string, text: string, message: string): void {
  writeFileSync(join(repo, file), text);
  git(repo, ["add", file]);
  git(repo, [...WHO, "commit", "-m", message]);
}

function merge(repo: string, ref: string): void {
  git(repo, [...WHO, "merge", "--no-ff", "-m", `merge ${ref}`, ref]);
}

// Another task changes adr.md (A1). This task (B) has its own commit B0 and
// merges A1 before A reached main. A then merged B0 and main took A: main holds
// A1 and B0, neither reachable from the other, so B's tip has two merge bases.
async function crissCross(): Promise<string> {
  const repo = await tempRoot();
  git(repo, ["init", "-b", "main"]);
  commit(repo, "adr.md", "v0\n", "first");
  commit(repo, "mine.txt", "m0\n", "second");
  git(repo, ["checkout", "-b", "a"]);
  commit(repo, "adr.md", "v1\n", "A1");
  const a1 = git(repo, ["rev-parse", "HEAD"]);
  git(repo, ["checkout", "-b", "b", "main"]);
  commit(repo, "mine.txt", "m1\n", "B0");
  const b0 = git(repo, ["rev-parse", "HEAD"]);
  merge(repo, a1);
  git(repo, ["checkout", "a"]);
  merge(repo, b0);
  git(repo, ["checkout", "main"]);
  git(repo, ["merge", "--ff-only", "a"]);
  git(repo, ["checkout", "b"]);
  return repo;
}

function tipOf(repo: string): string {
  return git(repo, ["rev-parse", "HEAD"]);
}

const ACCEPT = { acceptByPerson: ["adr.md"] };

describe("the files a commit changes against main", () => {
  test("with several merge bases, another task's change is not this task's", async () => {
    const repo = await crissCross();
    const tip = tipOf(repo);
    expect(git(repo, ["merge-base", "--all", MAIN, tip]).split("\n")).toHaveLength(2);
    // The three-dot diff takes one base and counts the other task's changes as this one's.
    expect(git(repo, ["diff", "--name-only", `${MAIN}...${tip}`])).not.toBe("");
    expect(changedAgainstMain(repo, MAIN, tip)).toEqual([]);
    expect(filesOnlyPersonAccepts(ACCEPT, changedAgainstMain(repo, MAIN, tip))).toEqual([]);
    expect(filesCommitted(repo, MAIN, tip, undefined)).toEqual([]);
  });

  test("the same case, where the branch also changes the accepted file itself, is held", async () => {
    const repo = await crissCross();
    commit(repo, "adr.md", "v2\n", "B2");
    const tip = tipOf(repo);
    const files = changedAgainstMain(repo, MAIN, tip);
    expect(files).toEqual(["adr.md"]);
    expect(filesOnlyPersonAccepts(ACCEPT, files)).toEqual(["adr.md"]);
    expect(filesCommitted(repo, MAIN, tip, undefined)).toEqual(["adr.md"]);
  });

  test("a branch that puts an accepted file back to the version of one merge base is held", async () => {
    const repo = await crissCross();
    // One merge base (B0) holds adr.md as "v0"; main and the other base hold "v1".
    commit(repo, "adr.md", "v0\n", "back");
    const tip = tipOf(repo);
    const files = changedAgainstMain(repo, MAIN, tip);
    expect(files).toContain("adr.md");
    expect(filesOnlyPersonAccepts(ACCEPT, files)).toEqual(["adr.md"]);
    expect(filesCommitted(repo, MAIN, tip, undefined)).toContain("adr.md");
  });

  test("a merge that conflicts falls back to the files that differ from any merge base", async () => {
    const repo = await crissCross();
    commit(repo, "adr.md", "from the branch\n", "B2");
    const tip = tipOf(repo);
    git(repo, ["checkout", "main"]);
    commit(repo, "adr.md", "from main\n", "M2");
    const merged = Bun.spawnSync({ cmd: ["git", "-C", repo, "merge-tree", "--write-tree", MAIN, tip] });
    expect(merged.exitCode).toBe(1);
    expect(git(repo, ["merge-base", "--all", MAIN, tip]).split("\n")).toHaveLength(2);
    expect(changedAgainstMain(repo, MAIN, tip)).toEqual(["adr.md", "mine.txt"]);
  });

  test("with one merge base it is the three-dot diff", async () => {
    const repo = await tempRoot();
    git(repo, ["init", "-b", "main"]);
    commit(repo, "adr.md", "v0\n", "first");
    git(repo, ["checkout", "-b", "work"]);
    commit(repo, "src.ts", "x\n", "work");
    git(repo, ["checkout", "main"]);
    commit(repo, "adr.md", "v1\n", "main moves on");
    const tip = git(repo, ["rev-parse", "work"]);
    expect(git(repo, ["merge-base", "--all", MAIN, tip]).split("\n")).toHaveLength(1);
    expect(changedAgainstMain(repo, MAIN, tip)).toEqual(["src.ts"]);
  });
});
