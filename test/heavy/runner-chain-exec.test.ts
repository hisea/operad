/** Exec links of a chain: the server runs their commands in the chain's work tree, with real git. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  chainWorld,
  commits,
  findsNothing,
  makeChainProject,
  openChainWorld,
  says,
} from "../fixtures/chain-world.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitForFile, waitForGone, waitForPid } from "../support.ts";
import { holdLine, waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

const BY_CHECKS = { doneBy: "checks" } as const;

describe("an exec link", () => {
  test("runs its commands in order in the chain's work tree, with no agent, and the chain goes on", async () => {
    const root = await tempRoot();
    const out = join(root, "out");
    makeChainProject(root, {
      chain: ["code", "package", "check"],
      exec: { package: [`test -f a.txt && pwd > '${out}'`, `echo second >> '${out}'`] },
      settings: BY_CHECKS,
    });
    const w = openChainWorld(root);
    try {
      const task = w.open("one");
      const code = await w.adapter.session();
      const tree = code.request.cwd;
      commits(code, "a.txt", "Written.");
      await w.done(task.id);
      expect(readFileSync(out, "utf8").trim().split("\n")).toEqual([tree, "second"]);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 package passed", "3 check passed"]);
      expect(w.adapter.sessions).toHaveLength(1);
    } finally {
      await w.close();
    }
  });

  test("stops at the first command that fails", async () => {
    const root = await tempRoot();
    const out = join(root, "out");
    makeChainProject(root, {
      chain: ["code", "package", "check"],
      rounds: 1,
      exec: { package: [`echo one >> '${out}'`, "exit 3", `echo three >> '${out}'`] },
    });
    const w = openChainWorld(root);
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const waiting = await w.waiting(task.id);
      expect(waiting.reason).toBe("package failed: the command exited 3");
      expect(readFileSync(out, "utf8")).toBe("one\n");
      expect(w.links(task.id)).toEqual(["1 code passed", "2 package failed"]);
      expect(waiting.checked).not.toBe(waiting.head);
    } finally {
      await w.close();
    }
  });

  test("runs after a link that changed nothing, and after the review", async () => {
    const root = await tempRoot();
    const out = join(root, "out");
    makeChainProject(root, {
      chain: ["plan", "import"],
      exec: { import: [`echo import >> '${out}'`], package: [`echo package >> '${out}'`] },
    });
    const w = openChainWorld(root);
    try {
      const planned = w.open("one");
      says(await w.adapter.session(), "A plan.");
      const done = await w.done(planned.id);
      expect(done.result).toBe("A plan.");
      expect(w.links(planned.id)).toEqual(["1 plan passed", "2 import passed"]);
      const reviewed = w.project().openTask({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        message: "do two",
        kind: "code",
        then: ["review", "package"],
      });
      commits(await w.adapter.session(), "a.txt", "Written.");
      findsNothing(await w.adapter.session());
      await w.done(reviewed.id);
      expect(w.links(reviewed.id)).toEqual(["1 code passed", "2 review passed", "3 package passed"]);
      expect(readFileSync(out, "utf8")).toBe("import\npackage\n");
    } finally {
      await w.close();
    }
  });

  test("takes a place in its own queue only while it runs, apart from the checks queue", async () => {
    const root = await tempRoot();
    const started = join(root, "started");
    const release = join(root, "release");
    makeChainProject(root, {
      chain: ["code", "package", "check"],
      exec: { package: [`(cat '${started}' 2>/dev/null || true; echo run) > '${started}.next' && mv '${started}.next' '${started}'; ${waitLine(release)}`] },
      settings: BY_CHECKS,
    });
    const w = openChainWorld(root);
    try {
      const first = w.open("first");
      commits(await w.adapter.session(), "a.txt", "Written.");
      await waitForFile(started);
      const second = w.open("second");
      commits(await w.adapter.session(), "b.txt", "Written.");
      const full = await w.reach(second.id, (task) => task.reason === 'queue "build" is full');
      expect(full).toMatchObject({ state: "working", step: "check" });
      expect(readFileSync(started, "utf8")).toBe("run\n");
      // The one place of the checks queue is free: a chain without the exec link goes past.
      const third = w.project().openTask({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        message: "do three",
        kind: "code",
        then: ["check"],
      });
      commits(await w.adapter.session(), "c.txt", "Written.");
      await w.done(third.id);
      expect(existsSync(release)).toBe(false);
      writeFileSync(release, "go\n");
      await Promise.all([w.done(first.id), w.done(second.id)]);
      expect(readFileSync(started, "utf8")).toBe("run\nrun\n");
    } finally {
      writeFileSync(release, "go\n");
      await w.close();
    }
  });

  test("that changed tracked files fails and names the first of them", async () => {
    const w = await chainWorld({
      chain: ["code", "package", "check"],
      rounds: 1,
      exec: { package: ["for f in a b c d; do echo changed > $f.txt; done; echo new > new.txt"] },
    });
    try {
      const task = w.open("one");
      const code = await w.adapter.session();
      for (const file of ["a.txt", "b.txt", "c.txt"]) commitFile(code.request.cwd, file);
      commits(code, "d.txt", "Written.");
      const waiting = await w.waiting(task.id);
      expect(waiting.reason).toBe("package changed files: a.txt, b.txt, c.txt");
      expect(w.links(task.id)).toEqual(["1 code passed", "2 package failed"]);
    } finally {
      await w.close();
    }
  });

  test("may leave untracked files, which do not stop the merge and are not merged", async () => {
    const w = await chainWorld({
      chain: ["code", "package", "check"],
      exec: { package: ["mkdir -p out && echo built > out/built.txt"] },
      settings: BY_CHECKS,
    });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.done(task.id);
      expect(git(w.path, ["ls-tree", "-r", "--name-only", "main"])).toBe(".gitignore\na.txt");
    } finally {
      await w.close();
    }
  });

  test("does not hide a file the agent did not commit", async () => {
    const w = await chainWorld({
      chain: ["code", "package", "check"],
      exec: { package: ["echo built > built.txt"] },
      settings: BY_CHECKS,
    });
    try {
      w.open("one");
      const code = await w.adapter.session();
      writeFileSync(join(code.request.cwd, "forgotten.txt"), "mine\n");
      commits(code, "a.txt", "Written.");
      const again = await w.adapter.session();
      expect(again.request.prompt).toContain("uncommitted changes");
      commits(again, "forgotten.txt", "Committed it.", "mine\n");
      const task = w.runner.tasks.list()[0];
      await w.done(task?.id ?? "");
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toContain("forgotten.txt");
    } finally {
      await w.close();
    }
  });

  test("that failed goes back to the changing link with the end of its output, and counts a round", async () => {
    const w = await chainWorld({
      chain: ["image", "code", "read", "package", "check"],
      rounds: 2,
      exec: { package: ["echo looking for bad.txt; test ! -f bad.txt || { echo found bad.txt; exit 4; }"] },
      settings: BY_CHECKS,
    });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "image.txt", "Drawn.");
      const code = await w.adapter.session();
      commits(code, "bad.txt", "Written.");
      says(await w.adapter.session(), "Read.");
      const again = await w.adapter.session();
      expect(again.id).toBe(code.id);
      expect(again.request.prompt).toContain(
        "package failed: the command exited 4. Fix it and commit.\n\nThe end of the log:\nlooking for bad.txt\nfound bad.txt",
      );
      expect(again.request.prompt).not.toContain("The checks failed");
      expect(w.links(task.id)).toEqual(["1 image passed", "2 code open", "3 read passed", "4 package returned"]);
      expect(w.task(task.id).links?.[3]).toMatchObject({ returnedTo: 2, returnedBy: "failure" });
      expect(w.task(task.id).chainRun).toMatchObject({ position: 1, rounds: 1 });
      commits(again, "still.txt", "Not fixed.");
      says(await w.adapter.session(), "Read again.");
      const waiting = await w.waiting(task.id);
      expect(waiting.reason).toBe("package failed: the command exited 4");
      expect(waiting.chainRun?.rounds).toBe(2);
      expect(w.links(task.id).at(-1)).toBe("6 package failed");
    } finally {
      await w.close();
    }
  });

  test("runs again from its first command after a killed server, with its number, once the old run is gone", async () => {
    const root = await tempRoot();
    const log = join(root, "log");
    const pidFile = join(root, "package.pid");
    const started = join(root, "started");
    const restarted = join(root, "restarted");
    makeChainProject(root, {
      chain: ["image", "code", "package"],
      exec: {
        package: [
          `if [ -f '${pidFile}' ] && kill -0 $(cat '${pidFile}') 2>/dev/null; then echo overlap >> '${log}'; fi; echo first >> '${log}'`,
          `[ -f '${restarted}' ] && exit 0; echo half > half.txt; echo $$ > '${pidFile}'; touch '${started}'; ${holdLine(root)}`,
        ],
      },
      settings: BY_CHECKS,
    });
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "../fixtures/chain-child.ts"), root, "check"],
      stdout: "inherit",
      stderr: "inherit",
    });
    try {
      await waitForFile(started);
      const command = await waitForPid(pidFile);
      const id = readFileSync(join(root, "task"), "utf8");
      child.kill("SIGKILL");
      await child.exited;
      writeFileSync(restarted, "");
      const w = openChainWorld(root);
      try {
        expect(w.links(id)).toEqual(["1 image passed", "2 code passed", "3 package open"]);
        await w.done(id);
        await waitForGone(command);
        expect(readFileSync(log, "utf8")).toBe("first\nfirst\n");
        expect(w.links(id)).toEqual(["1 image passed", "2 code passed", "3 package passed"]);
        expect(w.adapter.sessions).toHaveLength(0);
        // What the killed run left is not taken for uncommitted work.
        expect(w.task(id).merged).toBe(w.task(id).head);
      } finally {
        await w.close();
      }
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });

  test("of another kind named check is refused at opening", async () => {
    const w = await chainWorld({
      chain: ["code", "check"],
      settings: { checks: ["another check"] },
    });
    try {
      expect(() => w.open("one")).toThrow("kinds beyond the default are not run yet");
    } finally {
      await w.close();
    }
  });
});
