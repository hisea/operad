/** Links whose work the server commits, `commit: "server"`, with real git. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CHECK,
  chainWorld,
  commits,
  findsNothing,
  makeChainProject,
  openChainWorld,
  says,
} from "../fixtures/chain-world.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

/** The messages of the commits a branch has over main, the newest first. */
const messages = (path: string, branch: string): readonly string[] =>
  git(path, ["log", "--format=%s", `main..${branch}`]).split("\n").filter((line) => line.length > 0);

const filesOf = (path: string, ref: string): readonly string[] =>
  git(path, ["ls-tree", "-r", "--name-only", ref]).split("\n");

describe("a link whose work the server commits", () => {
  test("has its changed, removed and new files committed on the chain's branch, and not what git ignores", async () => {
    const w = await chainWorld({ chain: ["image", "code"], server: ["image"] });
    try {
      commitFile(w.path, "old.txt");
      commitFile(w.path, "gone.txt");
      commitFile(w.path, ".gitignore", ".operad/\n.operad-worktrees/\n*.tmp\n");
      const task = w.open("Hero\n picture");
      const image = await w.adapter.session();
      const tree = image.request.cwd;
      expect(image.request.prompt).toContain("Work in this folder.");
      expect(image.request.prompt).not.toContain("commit your changes");
      writeFileSync(join(tree, "old.txt"), "changed\n");
      rmSync(join(tree, "gone.txt"));
      writeFileSync(join(tree, "héro [1].png"), "png");
      writeFileSync(join(tree, "draft.tmp"), "draft");
      says(image, "Drawn.");
      const code = await w.adapter.session();
      const commit = git(tree, ["rev-parse", "HEAD"]);
      expect(w.task(task.id).links?.[0]).toMatchObject({ kind: "image", state: "passed", commit });
      expect(messages(w.path, `work/${task.id}`)).toEqual([`image of Hero picture (${task.id}-1)`]);
      expect(git(tree, ["log", "-1", "--format=%an <%ae>"])).toBe("test <test@example.com>");
      expect(git(tree, ["-c", "core.quotePath=false", "diff", "--name-status", "main", "HEAD"]).split("\n")).toEqual([
        "D\tgone.txt", "A\théro [1].png", "M\told.txt",
      ]);
      expect(git(tree, ["status", "--porcelain"])).toBe("");
      // The next link has no such setting, so its agent commits as always.
      expect(code.request.prompt).toContain("commit your changes before you finish");
      writeFileSync(join(tree, "left.txt"), "left");
      commits(code, "page.txt", "Written.");
      await w.reach(task.id, (item) => item.state === "pending");
      expect(messages(w.path, `work/${task.id}`)).toEqual(["page.txt", `image of Hero picture (${task.id}-1)`]);
    } finally {
      await w.close();
    }
  });

  test("a later link with a task of its own is committed too, and the hash and the next link are one write", async () => {
    const w = await chainWorld({ chain: ["image", "code", "read"], server: ["code"] });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Drawn.");
      const code = await w.adapter.session();
      expect(code.request.prompt).not.toContain("commit your changes");
      const ends: (readonly unknown[])[] = [];
      const putMany = w.store.putMany.bind(w.store);
      w.store.putMany = (writes, cause) => {
        const result = putMany(writes, cause);
        if (writes.some((write) => write.type === "task" && write.id === task.id) && cause === "tasks:agent-link-finished") {
          ends.push((w.task(task.id).links ?? []).slice(1).map((link) => [link.kind, link.state, link.commit]));
        }
        return result;
      };
      writeFileSync(join(code.request.cwd, "b.txt"), "b");
      says(code, "Written.");
      await w.adapter.session();
      const commit = git(code.request.cwd, ["rev-parse", "HEAD"]);
      expect(ends[0]).toEqual([["code", "passed", commit], ["read", "open", undefined]]);
      expect(messages(w.path, `work/${task.id}`)).toEqual([`code of one (${task.id}-2)`, "a.txt"]);
    } finally {
      await w.close();
    }
  });

  test("that leaves nothing has no commit, and that is no failure", async () => {
    const w = await chainWorld({ chain: ["image"], server: ["image"], settings: { doneBy: "checks" } });
    try {
      const task = w.open("one");
      says(await w.adapter.session(), "Nothing to draw.");
      const done = await w.done(task.id);
      expect(done).toMatchObject({ changed: false, result: "Nothing to draw." });
      expect(w.links(task.id)).toEqual(["1 image passed"]);
    } finally {
      await w.close();
    }
  });

  test("leaves out the files a link of commands made", async () => {
    const w = await chainWorld({
      chain: ["image", "package", "code"],
      server: ["code"],
      exec: { package: ["echo built > 'built [1].txt'"] },
    });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Drawn.");
      const code = await w.adapter.session();
      writeFileSync(join(code.request.cwd, "b.txt"), "b");
      says(code, "Written.");
      await w.reach(task.id, (item) => item.state === "pending");
      expect(filesOf(w.path, `work/${task.id}`)).toEqual([".gitignore", "a.txt", "b.txt"]);
      expect(git(code.request.cwd, ["status", "--porcelain"])).toContain("built [1].txt");
    } finally {
      await w.close();
    }
  });

  test("after the check makes the checks run again at the merge", async () => {
    const root = await tempRoot();
    const log = join(root, "runs");
    makeChainProject(root, {
      chain: ["image", "check", "code"],
      server: ["code"],
      check: `echo check >> '${log}'; ${CHECK}`,
      settings: { doneBy: "checks" },
    });
    const w = openChainWorld(root);
    const runs = () => readFileSync(log, "utf8").trim().split("\n");
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Drawn.");
      const code = await w.adapter.session();
      expect(runs()).toEqual(["check"]);
      writeFileSync(join(code.request.cwd, "b.txt"), "b");
      says(code, "Written.");
      await w.done(task.id);
      expect(runs()).toEqual(["check", "check"]);
      expect(filesOf(w.path, "main")).toContain("b.txt");
    } finally {
      await w.close();
    }
  });

  test("is told to fix a failure without being told to commit, and its fix is committed", async () => {
    const w = await chainWorld({ chain: ["image", "check", "review"], server: ["image"] });
    try {
      const task = w.open("one");
      const image = await w.adapter.session();
      writeFileSync(join(image.request.cwd, "bad.txt"), "bad");
      says(image, "Drawn.");
      const fix = await w.adapter.session();
      expect(fix.request.prompt).toContain(". Fix it.");
      expect(fix.request.prompt).not.toContain("and commit");
      rmSync(join(fix.request.cwd, "bad.txt"));
      writeFileSync(join(fix.request.cwd, "good.txt"), "good");
      says(fix, "Fixed.");
      findsNothing(await w.adapter.session());
      await w.reach(task.id, (item) => item.state === "pending");
      expect(filesOf(w.path, `work/${task.id}`)).toEqual([".gitignore", "good.txt"]);
    } finally {
      await w.close();
    }
  });

  test("whose merge still has a conflict is not committed, and is once the conflict is settled", async () => {
    const w = await chainWorld({ chain: ["image", "read"], server: ["image"] });
    try {
      const task = w.open("one");
      const image = await w.adapter.session();
      const tree = image.request.cwd;
      commitFile(tree, "a.txt", "ours\n");
      commitFile(w.path, "a.txt", "theirs\n");
      expect(() => git(tree, ["merge", "--no-ff", "--no-edit", "main"])).toThrow();
      says(image, "Merged.");
      const stopped = await w.reach(task.id, (item) => item.state === "pending");
      expect(stopped.reason).toStartWith("step failed: git commit: error: Committing is not possible because you have unmerged files.");
      expect(stopped.reason).not.toContain("hint:");
      await w.runner.reply(task.id, "Settle it.");
      const again = await w.adapter.session();
      // The same content as before: only the merge itself is left to commit.
      writeFileSync(join(tree, "a.txt"), "ours\n");
      says(again, "Settled.");
      await w.adapter.session();
      expect(git(tree, ["log", "-1", "--format=%s"])).toBe(`image of one (${task.id}-1)`);
      expect(git(tree, ["log", "-1", "--format=%p"]).split(" ")).toHaveLength(2);
      expect(readFileSync(join(tree, "a.txt"), "utf8")).toBe("ours\n");
    } finally {
      await w.close();
    }
  });

  test("waits for the person with git's words when git refuses the commit, at either kind of link", async () => {
    const w = await chainWorld({ chain: ["image", "code"], server: ["image", "code"] });
    try {
      const task = w.open("one");
      const image = await w.adapter.session();
      const refuses = (words: string): void => {
        mkdirSync(join(w.root, "hooks"), { recursive: true });
        writeFileSync(join(w.root, "hooks", "pre-commit"), `#!/bin/sh\necho '${words}' >&2\nexit 1\n`, { mode: 0o755 });
        git(w.path, ["config", "core.hooksPath", join(w.root, "hooks")]);
      };
      refuses("no such commit");
      writeFileSync(join(image.request.cwd, "a.txt"), "a");
      says(image, "Drawn.");
      const stopped = await w.reach(task.id, (item) => item.state === "pending");
      expect(stopped.reason).toContain("no such commit");
      expect(w.links(task.id)).toEqual(["1 image failed"]);
      rmSync(join(w.root, "hooks"), { recursive: true });
      await w.runner.reply(task.id, "Try again.");
      says(await w.adapter.session(), "Drawn.");
      const code = await w.adapter.session();
      expect(filesOf(w.path, `work/${task.id}`)).toContain("a.txt");
      refuses("not this one");
      writeFileSync(join(code.request.cwd, "b.txt"), "b");
      says(code, "Written.");
      const again = await w.reach(task.id, (item) => item.state === "pending");
      expect(again.reason).toBe("code failed: git commit: not this one");
      expect(w.links(task.id).at(-1)).toMatch(/ code failed$/);
    } finally {
      await w.close();
    }
  });
});

describe("a server killed between its commit and the end of the link", () => {
  for (const [stage, files, kind] of [
    ["own", ["image.txt"], "image"],
    ["link", ["code.txt", "image.txt"], "code"],
  ] as const) {
    test(`finds the commit there and makes no second one: ${stage}`, async () => {
      const root = await tempRoot();
      makeChainProject(root, { chain: ["image", "code", "look"], person: ["look"], server: ["image", "code"] });
      const child = Bun.spawn({
        cmd: [process.execPath, join(import.meta.dir, "..", "fixtures", "chain-commit-child.ts"), root, stage],
        stdout: "ignore",
        stderr: "inherit",
      });
      try {
        await waitForFile(join(root, "reached"));
      } finally {
        child.kill("SIGKILL");
        await child.exited;
      }
      const id = readFileSync(join(root, "reached"), "utf8");
      const path = join(root, "p");
      const before = git(path, ["rev-parse", `work/${id}`]);
      const made = messages(path, `work/${id}`);
      expect(made).toHaveLength(files.length);
      const w = openChainWorld(root);
      try {
        const passed = await w.reach(id, (item) =>
          item.links?.some((link) => link.kind === kind && link.state === "passed") === true);
        expect(passed.links?.findLast((link) => link.kind === kind)?.commit).toBe(before);
        expect(messages(path, `work/${id}`)).toEqual(made);
        expect(filesOf(path, `work/${id}`)).toEqual([".gitignore", ...files]);
      } finally {
        await w.close();
      }
    });
  }
});
