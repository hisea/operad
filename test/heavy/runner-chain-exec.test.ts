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
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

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
      exec: { package: [`echo run >> '${started}'; while [ ! -f '${release}' ]; do sleep 0.01; done`] },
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
