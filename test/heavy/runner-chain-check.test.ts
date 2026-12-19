/** The project's check as a link of a chain: what it keeps, and when the merge need not run it again. */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CHECK,
  commits,
  findsNothing,
  makeChainProject,
  openChainWorld,
  type ChainProjectOptions,
} from "../fixtures/chain-world.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

/** A chain world whose check, and whatever else a test lists, writes a line for each run. */
async function countingWorld(options: ChainProjectOptions, more: Readonly<Record<string, unknown>> = {}) {
  const root = await tempRoot();
  const log = join(root, "runs");
  const settings = JSON.parse(JSON.stringify({ doneBy: "checks", ...more }).replaceAll("RUNS", log)) as Record<string, unknown>;
  makeChainProject(root, {
    check: `echo check >> '${log}'; ${CHECK}`,
    ...options,
    settings: { ...settings, ...options.settings },
  });
  return { w: openChainWorld(root), runs: () => readFileSync(log, "utf8").trim().split("\n") };
}

describe("the check of a chain", () => {
  test("is not run again at the merge on the content it passed on", async () => {
    const { w, runs } = await countingWorld({ chain: ["code", "check"] });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.done(task.id);
      expect(runs()).toEqual(["check"]);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toContain("a.txt");
    } finally {
      await w.close();
    }
  });

  test("is run again at the merge when main moved after it passed", async () => {
    const { w, runs } = await countingWorld({ chain: ["code", "check", "review"] });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const review = await w.adapter.session();
      commitFile(w.path, "main.txt");
      findsNothing(review);
      await w.done(task.id);
      expect(runs()).toEqual(["check", "check"]);
    } finally {
      await w.close();
    }
  });

  test("does not stand for the commands only the merged branch is checked with", async () => {
    const { w, runs } = await countingWorld(
      { chain: ["code", "check"] },
      { mergedCheck: { commands: ["echo merged >> 'RUNS'"] } },
    );
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.done(task.id);
      expect(runs()).toEqual(["check", "merged"]);
    } finally {
      await w.close();
    }
  });

  test("is still run twice in a project without kinds", async () => {
    const { w, runs } = await countingWorld({
      chain: ["code", "check"],
      settings: { kinds: undefined, defaultKind: undefined, review: undefined },
    });
    try {
      const task = w.open("one");
      expect(task.chainRun).toBeUndefined();
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.done(task.id);
      expect(runs()).toEqual(["check", "check"]);
    } finally {
      await w.close();
    }
  });

  test("keeps the rerun of a failed test", async () => {
    const { w } = await countingWorld({
      chain: ["code", "check"],
      check: {
        run: "echo '(fail) the slow one'; exit 1",
        failed: { match: "^\\(fail\\) (.+)$", rerun: "echo rerun {name}", max: 3 },
      },
    });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.done(task.id);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 check passed"]);
      expect(w.adapter.sessions).toHaveLength(1);
    } finally {
      await w.close();
    }
  });
});
