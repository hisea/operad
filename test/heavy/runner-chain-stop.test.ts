/** What the person does while a link of commands runs: Close, a reply and Done, with a real process. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHECK, commits, findsMajor, makeChainProject, openChainWorld, says } from "../fixtures/chain-world.ts";
import { git } from "../fixtures/runner-world.ts";
import { alive, cleanupTempRoots, tempRoot, waitForFile, waitForGone, waitForPid, killGroupsNaming } from "../support.ts";
import { holdLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

/**
 * A chain world whose command says that it runs and does not stop when asked, so
 * it is there until the server kills its group. `checks` lists the project's checks, each
 * with whether the stopped command was still there.
 */
async function stopWorld(chain: readonly string[], options: { readonly checkHolds?: boolean } = {}) {
  const root = await tempRoot();
  const at = (name: string): string => join(root, name);
  const holds =
    `trap '' TERM; echo $$ > '${at("pid")}'; touch '${at("started")}'; ${holdLine(root)}`;
  const there = `kill -0 $(cat '${at("pid")}') 2>/dev/null && echo overlap >> '${at("runs")}'`;
  const check = `${there}; echo check >> '${at("runs")}'; ${CHECK}`;
  makeChainProject(root, {
    chain,
    check: options.checkHolds === true ? `if [ ! -f '${at("started")}' ]; then ${holds}; fi; ${check}` : check,
    exec: { package: [holds, "echo never"] },
    settings: { doneBy: "checks" },
  });
  const w = openChainWorld(root);
  return {
    w,
    /** Ends the world, and any command a failed test left running. */
    close: async (): Promise<void> => {
      await killGroupsNaming(root);
      await w.close();
    },
    /** Waits until the link's command runs, and gives its process. */
    running: async (): Promise<number> => {
      await waitForFile(at("started"));
      return waitForPid(at("pid"));
    },
    checks: (): readonly string[] =>
      existsSync(at("runs")) ? readFileSync(at("runs"), "utf8").trim().split("\n") : [],
    onMain: () => git(w.path, ["ls-tree", "--name-only", "main"]).split("\n"),
  };
}

describe("while a link of commands runs", () => {
  test("Close stops its processes and writes nothing to main", async () => {
    const s = await stopWorld(["code", "package", "check"]);
    const { w } = s;
    try {
      const task = w.open("one");
      const code = await w.adapter.session();
      commits(code, "a.txt", "Written.");
      const pid = await s.running();
      w.runner.tasks.close(task.id);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 package stoppedByPerson"]);
      // The work tree is not taken away from under a process that still runs in it.
      expect(alive(pid)).toBe(true);
      expect(existsSync(code.request.cwd)).toBe(true);
      await waitForGone(pid);
      await w.runner.sweepEnded();
      expect(w.task(task.id).state).toBe("closed");
      expect(w.links(task.id)).toEqual(["1 code passed", "2 package stoppedByPerson"]);
      expect(s.checks()).toEqual([]);
      expect(s.onMain()).toEqual([".gitignore"]);
    } finally {
      await s.close();
    }
  });

  test("a reply stops it and goes to the agent link before it, which starts once its processes are gone", async () => {
    const s = await stopWorld(["code", "read", "package", "check"]);
    const { w } = s;
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      says(await w.adapter.session(), "Read.");
      const pid = await s.running();
      await w.runner.reply(task.id, "Read b too.");
      expect(w.links(task.id).at(-1)).toBe("3 package returned");
      expect(w.task(task.id).links?.[2]).toMatchObject({ returnedTo: 2, returnedBy: "person" });
      expect(w.task(task.id).chainRun).toMatchObject({ position: 1, rounds: 0 });
      const again = await w.adapter.session();
      expect(alive(pid)).toBe(false);
      expect(again.request.prompt).toContain("Read b too.");
      expect(s.checks()).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test("Done stops it, leaves out the links after it and merges what passes the checks", async () => {
    const s = await stopWorld(["code", "package", "check", "review"]);
    const { w } = s;
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const pid = await s.running();
      expect(() => w.runner.done(task.id, { by: "opener" })).toThrow(`task "${task.id}" is working, not pending`);
      expect(alive(pid)).toBe(true);
      w.accept(task.id);
      const done = await w.done(task.id);
      expect(done).toMatchObject({ acceptedBy: "person", checked: done.head, merged: done.head });
      expect(done.unchecked).toBeUndefined();
      expect(w.links(task.id)).toEqual(["1 code passed", "2 package stoppedByPerson"]);
      // The check ran once, on the merged content, with the stopped command gone.
      expect(s.checks()).toEqual(["check"]);
      expect(s.onMain()).toEqual([".gitignore", "a.txt"]);
      expect(w.adapter.sessions).toHaveLength(1);
    } finally {
      await s.close();
    }
  });

  test("Done at the project's check does not take its place: what fails the checks is not merged", async () => {
    const s = await stopWorld(["code", "check", "review"], { checkHolds: true });
    const { w } = s;
    try {
      const task = w.open("one");
      const code = await w.adapter.session();
      commits(code, "bad.txt", "Written.");
      await s.running();
      w.accept(task.id);
      const again = await w.adapter.session();
      expect(again.id).toBe(code.id);
      expect(w.links(task.id)).toEqual(["1 code open", "2 check stoppedByPerson"]);
      expect(w.task(task.id)).toMatchObject({ accepted: false, chainRun: { position: 0, rounds: 1 } });
      expect(s.checks()).toEqual(["check"]);
      expect(s.onMain()).toEqual([".gitignore"]);
    } finally {
      await s.close();
    }
  });

  test("Done ends a chain that changed nothing with its last message", async () => {
    const s = await stopWorld(["plan", "package"]);
    const { w } = s;
    try {
      const task = w.open("one");
      says(await w.adapter.session(), "A plan.");
      const pid = await s.running();
      w.accept(task.id);
      expect(w.task(task.id)).toMatchObject({ state: "done", result: "A plan.", changed: false });
      await waitForGone(pid);
      expect(s.checks()).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test("Done is not held by the review of a commit the chain has gone past", async () => {
    const root = await tempRoot();
    const gate = join(root, "gate");
    const started = join(root, "started");
    makeChainProject(root, {
      chain: ["code", "package", "review"],
      exec: { package: [`[ ! -f '${gate}' ] || { touch '${started}'; ${holdLine(root)}; }`] },
      settings: { doneBy: "checks" },
    });
    const w = openChainWorld(root);
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const review = await w.adapter.session();
      writeFileSync(gate, "");
      findsMajor(review);
      commits(await w.adapter.session(), "b.txt", "Fixed.");
      await waitForFile(started);
      w.accept(task.id);
      await w.done(task.id);
      expect(w.links(task.id)).toEqual([
        "1 code passed", "2 package passed", "3 review returned", "4 package stoppedByPerson",
      ]);
    } finally {
      await killGroupsNaming(root);
      await w.close();
    }
  });
});
