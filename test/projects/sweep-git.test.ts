/**
 * The sweep over every ended task after a start asks git once for what there is,
 * and looks only at the tasks that still have something.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openProjects, openStore } from "../../src/index.ts";
import { nothingLeftIn, removeTaskWorktree } from "../../src/projects/cleanup.ts";
import { workBranch, worktreePath } from "../../src/projects/worktree.ts";
import { git, makeProject, openWorld } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

/** How often git is run by the sweep of a start over this many ended tasks, none with anything left. */
async function gitRuns(ended: number): Promise<number> {
  const root = await tempRoot();
  const folder = join(root, "p");
  makeProject(folder, {});
  const store = openStore({ path: join(root, "store.sqlite") });
  const project = openProjects({ store, projectPath: folder, projectId: "p", home: root });
  for (let at = 0; at < ended; at += 1) {
    const task = project.openTask({ owner: { type: "project", id: "p" }, opener: { type: "chat", id: "c" }, title: `t${at}`, message: "x" });
    project.tasks.close(task.id);
  }
  store.close();
  const world = openWorld({ root });
  const real = Bun.which("git");
  if (real === null) throw new Error("no git");
  const log = join(root, "git-runs");
  const shim = join(root, "shim");
  mkdirSync(shim);
  writeFileSync(join(shim, "git"), `#!/bin/sh\necho run >> "${log}"\nexec "${real}" "$@"\n`);
  chmodSync(join(shim, "git"), 0o755);
  const path = process.env["PATH"];
  process.env["PATH"] = `${shim}:${path ?? ""}`;
  try {
    await world.runner.sweepEnded();
  } finally {
    process.env["PATH"] = path;
  }
  expect(world.logged).toContain("removed 0, kept with changes 0");
  expect(world.store.get("task-tree-cleanup", world.runner.tasks.list()[0]?.id ?? "")?.data["result"]).toBe("absent");
  await world.runner.stop();
  world.store.close();
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0;
}

describe("the sweep of ended tasks", () => {
  test("runs git no more often for more ended tasks", async () => {
    const few = await gitRuns(3);
    expect(few).toBeGreaterThan(0);
    expect(await gitRuns(12)).toBe(few);
  });

  test("says nothing is left exactly where removing would find the tree and the branch absent", async () => {
    const root = await tempRoot();
    const repo = join(root, "p");
    makeProject(repo, {});
    const remote = join(root, "remote.git");
    git(root, ["init", "-q", "--bare", remote]);
    git(repo, ["remote", "add", "origin", remote]);
    const store = openStore({ path: join(root, "store.sqlite") });
    const settings = openProjects({ store, projectPath: repo, projectId: "p", home: root }).settings();
    store.close();
    git(repo, ["branch", workBranch("local")]);
    git(repo, ["push", "-q", "origin", `main:refs/heads/${workBranch("remote")}`]);
    git(repo, ["fetch", "-q", "origin"]);
    git(repo, ["worktree", "add", "-q", "-b", "other-name", worktreePath(repo, settings, "tree")]);
    mkdirSync(worktreePath(repo, settings, "folder"), { recursive: true });
    const nothingLeft = nothingLeftIn(repo);
    if (nothingLeft === undefined) throw new Error("git did not say");
    expect(nothingLeft(settings, "none")).toBe(true);
    expect(removeTaskWorktree({ projectPath: repo, settings, taskId: "none", branch: false })).toBe("absent");
    for (const id of ["local", "remote", "tree", "folder"]) expect([id, nothingLeft(settings, id)]).toEqual([id, false]);
    expect(nothingLeftIn(join(root, "no-such-repo"))).toBeUndefined();
  });
});
