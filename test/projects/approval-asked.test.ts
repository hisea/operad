/** The files an approval at a person link is asked for: real git, no runner. */

import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadProjectSettingsSync, openStore, resolveProjectSettings } from "../../src/index.ts";
import { approvalAsked } from "../../src/projects/approval.ts";
import type { ChainLink } from "../../src/tasks/chain.ts";
import type { TaskLink } from "../../src/tasks/links.ts";
import type { Tasks } from "../../src/tasks/types.ts";
import { commitFile, git, makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { taskRecord } from "../tasks/task-record-fixture.ts";

afterAll(cleanupTempRoots);

const CHAIN: readonly ChainLink[] = [
  { kind: "image", doer: "agent", changes: true, reviews: false, queue: "q", brief: "image.md" },
  { kind: "look", doer: "person", changes: false, reviews: false },
];

/** A branch `work/t` with its work tree, and what the person would be asked there. */
async function branch() {
  const root = await tempRoot();
  const main = join(root, "p");
  makeProject(main, {});
  const tree = join(root, "tree");
  git(main, ["worktree", "add", "-q", "-b", "work/t", tree]);
  const store = openStore({ path: join(root, "store.sqlite"), follow: false });
  const project = {
    projectPath: main,
    tasks: { get: () => undefined } as unknown as Tasks,
    settings: () => resolveProjectSettings(loadProjectSettingsSync(main)),
    worktreePath: () => tree,
  };
  const asked = (links: readonly TaskLink[] = []) =>
    approvalAsked(project, store, taskRecord({ state: "pending", chain: CHAIN, links }));
  return { tree, asked, head: () => git(tree, ["rev-parse", "HEAD"]), close: () => store.close() };
}

describe("the files an approval is asked for", () => {
  test("are all the branch changed at first, and after an approval only what changed since", async () => {
    const w = await branch();
    try {
      commitFile(w.tree, "a.png");
      commitFile(w.tree, "bad.txt");
      expect(w.asked()).toMatchObject({ commit: w.head(), files: ["a.png", "bad.txt"], notCommitted: [] });
      const approval: TaskLink = {
        id: "t-2", number: 2, kind: "look", state: "passed", startedAt: 1, endedAt: 2, commit: w.head(),
      };
      expect(w.asked([approval])?.files).toEqual([]);
      git(w.tree, ["rm", "-q", "bad.txt"]);
      git(w.tree, ["commit", "-qm", "fix"]);
      commitFile(w.tree, "b.png");
      expect(w.asked([approval])?.files).toEqual(["b.png", "bad.txt"]);
    } finally {
      w.close();
    }
  });

  test("say which are not committed: an image changed after its commit, and a new one", async () => {
    const w = await branch();
    try {
      commitFile(w.tree, "kept.png");
      commitFile(w.tree, "changed.png");
      writeFileSync(join(w.tree, "changed.png"), "another picture");
      writeFileSync(join(w.tree, "new.png"), "a new picture");
      expect(w.asked()).toMatchObject({
        files: ["changed.png", "kept.png", "new.png"],
        notCommitted: ["changed.png", "new.png"],
      });
    } finally {
      w.close();
    }
  });
});
