/** The project's check as a link of a chain: what it keeps, and when the merge need not run it again. */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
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
import { loadProjectSettingsSync, resolveProjectSettings } from "../../src/index.ts";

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
  const w = openChainWorld(root);
  const file = join(w.path, ".operad", "project.json");
  return {
    w,
    log,
    runs: () => readFileSync(log, "utf8").trim().split("\n"),
    /** Changes the project's settings and takes them into force. */
    change: (edit: (now: { readonly checks: readonly unknown[] }) => Readonly<Record<string, unknown>>): void => {
      const now = JSON.parse(readFileSync(file, "utf8")) as { readonly checks: readonly unknown[] };
      writeFileSync(file, JSON.stringify({ ...now, ...edit(now) }));
      w.project().applySettings(resolveProjectSettings(loadProjectSettingsSync(w.path)));
    },
  };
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

  test("runs the checks its task was opened with, not the project's", async () => {
    const { w, log, runs } = await countingWorld({ chain: ["code", "check"] });
    try {
      const task = w.open("one", { checks: [`echo own >> '${log}'`] });
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.done(task.id);
      expect(runs()).toEqual(["own"]);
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

  test("does not stand for a check command added after it passed, which runs at every merge from then on", async () => {
    const { w, log, runs, change } = await countingWorld({ chain: ["code", "check", "review"] });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const review = await w.adapter.session();
      change((now) => ({ checks: [...now.checks, `echo added >> '${log}'; test -f b.txt`] }));
      findsNothing(review);
      const again = await w.adapter.session();
      expect(runs()).toEqual(["check", "check", "added"]);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).not.toContain("a.txt");
      commits(again, "b.txt", "Fixed.");
      findsNothing(await w.adapter.session());
      await w.done(task.id);
      // The check link ran only its own command, so the merge runs the added one again.
      expect(runs()).toEqual(["check", "check", "added", "check", "check", "added"]);
    } finally {
      await w.close();
    }
  });

  test("is run again at the merge when the prepare commands changed or its record does not say what it ran", async () => {
    const { w, runs, change } = await countingWorld({ chain: ["code", "check", "review"] });
    try {
      const first = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const review = await w.adapter.session();
      change(() => ({ prepare: ["true"] }));
      findsNothing(review);
      await w.done(first.id);
      expect(runs()).toEqual(["check", "check"]);
      const second = w.open("two");
      commits(await w.adapter.session(), "b.txt", "Written.");
      const other = await w.adapter.session();
      const key = `${w.path}/${second.id}`;
      const { plan, ...older } = w.store.get("project-check", key)?.data ?? {};
      expect(plan).toBeDefined();
      w.store.put("project-check", key, older, "test:older-record");
      findsNothing(other);
      await w.done(second.id);
      expect(runs()).toEqual(["check", "check", "check", "check"]);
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
