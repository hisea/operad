/** Which conflicts of a merge the server's commit takes as settled, with real git. */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { conflictedFiles, openStore } from "../../src/index.ts";
import { commitLeftWork } from "../../src/projects/server-commit.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

type Side = (tree: string) => void;

/** A work tree whose merge of main stopped at a conflict between the two sides. */
async function conflicted(base: Side, ours: Side, theirs: Side) {
  const root = await tempRoot();
  const tree = join(root, "p");
  mkdirSync(tree);
  git(tree, ["init", "-q", "-b", "main"]);
  git(tree, ["config", "user.name", "test"]);
  git(tree, ["config", "user.email", "test@example.com"]);
  commitFile(tree, "start.txt");
  const commit = (side: Side, message: string): void => {
    side(tree);
    git(tree, ["add", "-A"]);
    git(tree, ["commit", "-q", "--allow-empty", "-m", message]);
  };
  commit(base, "base");
  git(tree, ["checkout", "-q", "-b", "work/t"]);
  commit(ours, "ours");
  git(tree, ["checkout", "-q", "main"]);
  commit(theirs, "theirs");
  git(tree, ["checkout", "-q", "work/t"]);
  expect(() => git(tree, ["merge", "--no-ff", "--no-edit", "main"])).toThrow();
  const store = openStore({ path: join(root, "store.sqlite"), follow: false });
  const project = {
    projectPath: tree,
    ensureWorktree: () => ({ kind: "ready", path: tree, branch: "work/t", base: undefined }) as const,
  };
  return {
    tree,
    commitLeft: (): void => commitLeftWork(project, store, "t", "left"),
    last: () => git(tree, ["log", "-1", "--format=%s"]),
    close: () => store.close(),
  };
}

const writes = (name: string, text: string | Uint8Array): Side => (tree) => writeFileSync(join(tree, name), text);
const nothing: Side = () => undefined;
const UNMERGED = "Committing is not possible because you have unmerged files";

describe("the server's commit of a merge", () => {
  for (const name of ["é.txt", 'say "a".txt', " space at its end ", "two\nlines.txt", "tab\t.txt"]) {
    test(`leaves a conflict in ${JSON.stringify(name)} to be settled, and commits it once it is`, async () => {
      const w = await conflicted(nothing, writes(name, "ours\n"), writes(name, "theirs\n"));
      try {
        expect(conflictedFiles(w.tree)).toEqual([name]);
        expect(w.commitLeft).toThrow(UNMERGED);
        expect(w.last()).toBe("ours");
        writeFileSync(join(w.tree, name), "both\n");
        w.commitLeft();
        expect(w.last()).toBe("left");
        expect(git(w.tree, ["status", "--porcelain"])).toBe("");
        expect(readFileSync(join(w.tree, name), "utf8")).toBe("both\n");
      } finally {
        w.close();
      }
    });
  }

  test("takes a file that is gone as settled once it was removed in git", async () => {
    const w = await conflicted(nothing, writes("é.txt", "ours\n"), writes("é.txt", "theirs\n"));
    try {
      rmSync(join(w.tree, "é.txt"));
      expect(w.commitLeft).toThrow(UNMERGED);
      git(w.tree, ["rm", "-q", "--cached", "é.txt"]);
      w.commitLeft();
      expect(w.last()).toBe("left");
      expect(git(w.tree, ["ls-files"])).toBe("start.txt");
    } finally {
      w.close();
    }
  });

  // Git leaves one side in place in these, with no mark of the conflict in it.
  const removes: Side = (tree) => rmSync(join(tree, "a"));
  const links = (to: string): Side => (tree) => symlinkSync(to, join(tree, "a"));
  for (const [what, base, ours, theirs] of [
    ["two versions of an image", nothing, writes("a", new Uint8Array([1, 0, 2])), writes("a", new Uint8Array([1, 0, 3]))],
    ["a file one side removed", writes("a", "base\n"), writes("a", "ours\n"), removes],
    ["two links to nowhere", nothing, links("x"), links("y")],
  ] as const) {
    test(`does not choose a side for ${what} until it was added`, async () => {
      const w = await conflicted(base, ours, theirs);
      try {
        expect(w.commitLeft).toThrow(UNMERGED);
        git(w.tree, ["add", "a"]);
        w.commitLeft();
        expect(w.last()).toBe("left");
      } finally {
        w.close();
      }
    });
  }

  test("does not take a file it cannot read as settled", async () => {
    const w = await conflicted(nothing, writes("a", "ours\n"), writes("a", "theirs\n"));
    try {
      chmodSync(join(w.tree, "a"), 0o000);
      expect(w.commitLeft).toThrow(UNMERGED);
      expect(w.last()).toBe("ours");
    } finally {
      chmodSync(join(w.tree, "a"), 0o644);
      w.close();
    }
  });
});
