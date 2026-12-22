/** The chain shapes made of agent links, the check and the review, with real git. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KINDS_BEYOND_DEFAULT } from "../../src/tasks/chain.ts";
import {
  chainWorld,
  commits,
  findsNothing,
  makeChainProject,
  openChainWorld,
  says,
} from "../fixtures/chain-world.ts";
import { git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

describe("a second changing agent link", () => {
  test("runs as a task of its own on the chain's branch, and its commits are the chain's", async () => {
    const w = await chainWorld({ chain: ["image", "code", "check", "review"] });
    try {
      const task = w.open("picture");
      expect(task.rules.queue).toBe("image");
      expect(task.brief).toBe(".operad/brief/image.md");
      const image = await w.adapter.session();
      expect(image.request.access.readOnly).not.toBe(true);
      expect(w.links(task.id)).toEqual(["1 image open"]);
      commits(image, "image.txt", "The picture is drawn.");

      const code = await w.adapter.session();
      const child = w.task(`${task.id}-2`);
      expect(child.treeOf).toBe(task.id);
      expect(child.rules.queue).toBe("code");
      expect(code.request.cwd).toBe(image.request.cwd);
      expect(code.request.access.readOnly).not.toBe(true);
      expect(code.request.prompt).toContain("do picture");
      expect(code.request.prompt).toContain("The picture is drawn.");
      expect(code.request.prompt).toContain("Brief of code.");
      expect(code.request.prompt).toContain("commit your changes before you finish");
      expect(existsSync(join(code.request.cwd, "image.txt"))).toBe(true);
      // One link at a time: the first link's agent and place are free again.
      expect(w.task(task.id).agent).toBeUndefined();
      expect(w.runner.tasks.queuePlacesUsed("image")).toBe(0);
      expect(w.runner.tasks.queuePlacesUsed("code")).toBe(1);
      expect(w.links(task.id)).toEqual(["1 image passed", "2 code open"]);
      commits(code, "code.txt", "The code uses it.");

      const review = await w.adapter.session();
      expect(git(w.path, ["branch", "--list", `work/${child.id}`])).toBe("");
      expect(git(review.request.cwd, ["log", "--format=%s", "main..HEAD"])).toBe("code.txt\nimage.txt");
      findsNothing(review);
      const done = await w.done(task.id);
      expect(w.links(task.id)).toEqual([
        "1 image passed", "2 code passed", "3 check passed", "4 review passed",
      ]);
      expect(done.result).toBe("The code uses it.");
      expect(git(w.path, ["ls-tree", "--name-only", "main"]).split("\n")).toEqual(
        expect.arrayContaining(["code.txt", "image.txt"]),
      );
    } finally {
      await w.close();
    }
  });

  test("keeps the changes of the first link when the second changes nothing", async () => {
    const w = await chainWorld({ chain: ["image", "code", "check"], settings: { doneBy: "checks" } });
    try {
      const task = w.open("only one");
      commits(await w.adapter.session(), "image.txt", "Drawn.");
      says(await w.adapter.session(), "Nothing to add.");
      const done = await w.done(task.id);
      expect(done.changed).toBe(true);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toContain("image.txt");
    } finally {
      await w.close();
    }
  });

  test("a killed server goes on with the same link, chat and commits", async () => {
    const root = await tempRoot();
    makeChainProject(root, { chain: ["image", "code", "check", "review"] });
    const marker = join(root, "reached");
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "../fixtures/chain-child.ts"), root, "working"],
      stdout: "inherit",
      stderr: "inherit",
    });
    try {
      await waitForFile(marker);
      const id = readFileSync(marker, "utf8");
      child.kill("SIGKILL");
      await child.exited;
      const w = openChainWorld(root);
      try {
        const code = await w.adapter.session();
        expect(w.links(id)).toEqual(["1 image passed", "2 code open"]);
        expect(w.task(id).links?.[1]?.taskId).toBe(`${id}-2`);
        expect(w.runner.tasks.list().filter((item) => item.treeOf === id)).toHaveLength(1);
        expect(existsSync(join(code.request.cwd, "half.txt"))).toBe(true);
        commits(code, "rest.txt", "Finished after the restart.");
        findsNothing(await w.adapter.session());
        await w.done(id);
        expect(git(w.path, ["ls-tree", "--name-only", "main"]).split("\n")).toEqual(
          expect.arrayContaining(["half.txt", "image.txt", "rest.txt"]),
        );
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
});

describe("a chain without the review or the check", () => {
  test("code and check merge by the task's own done rule, with no review", async () => {
    const w = await chainWorld({ chain: ["code", "check"], settings: { doneBy: "checks" } });
    try {
      const task = w.open("short");
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.done(task.id);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 check passed"]);
      expect(w.runner.tasks.list().some((item) => item.review !== undefined)).toBe(false);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toContain("a.txt");
    } finally {
      await w.close();
    }
  });

  test("code and check wait to be accepted when the task's done rule says so", async () => {
    const w = await chainWorld({ chain: ["code", "check"], settings: { doneBy: "accept" } });
    try {
      const task = w.open("asks");
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.reach(task.id, (item) => item.state === "pending" && item.chainRun?.position === 2);
      expect(w.task(task.id).reason).toBe("waiting for you to accept the task");
      expect(w.runner.tasks.list().some((item) => item.review !== undefined)).toBe(false);
      w.accept(task.id);
      await w.done(task.id);
    } finally {
      await w.close();
    }
  });

  test("a chain with no check still merges only when the checks pass on the merged content", async () => {
    const w = await chainWorld({ chain: ["code"], settings: { doneBy: "checks" } });
    try {
      const bad = w.open("bad");
      commits(await w.adapter.session(), "bad.txt", "Written.");
      const again = await w.adapter.session();
      expect(again.request.prompt).toContain("failed");
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).not.toContain("bad.txt");
      git(again.request.cwd, ["mv", "bad.txt", "good.txt"]);
      git(again.request.cwd, ["commit", "-qm", "rename"]);
      says(again, "Renamed.");
      const done = await w.done(bad.id);
      expect(done.checked).toBe(done.head);
      expect(w.links(bad.id)).toEqual(["1 code passed"]);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toContain("good.txt");
    } finally {
      await w.close();
    }
  });

  test("a read-only link alone ends the task with its last message", async () => {
    const w = await chainWorld({ chain: ["plan"] });
    try {
      const main = git(w.path, ["rev-parse", "main"]);
      const task = w.open("question");
      const plan = await w.adapter.session();
      expect(plan.request.access.readOnly).toBe(true);
      says(plan, "The answer is in a.ts.");
      const done = await w.done(task.id);
      expect(done.result).toBe("The answer is in a.ts.");
      expect(done.changed).toBe(false);
      expect(w.links(task.id)).toEqual(["1 plan passed"]);
      expect(git(w.path, ["rev-parse", "main"])).toBe(main);
    } finally {
      await w.close();
    }
  });

  test("a chain that changed nothing ends with its last link's message and no check", async () => {
    const w = await chainWorld({ chain: ["code", "read", "check", "review"] });
    try {
      const task = w.open("nothing");
      says(await w.adapter.session(), "No change needed.");
      says(await w.adapter.session(), "I agree: nothing to do.");
      const done = await w.done(task.id);
      expect(done.result).toBe("I agree: nothing to do.");
      expect(done.changed).toBe(false);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 read passed"]);
    } finally {
      await w.close();
    }
  });
});

describe("the kinds given for one task", () => {
  test("replace the settings' order for that task only", async () => {
    const w = await chainWorld({ chain: ["code", "check", "review"], settings: { doneBy: "checks" } });
    try {
      const open = (title: string, then?: readonly string[], kind?: string) =>
        w.project().openTask({
          owner: { type: "project", id: "p" },
          opener: { type: "session", id: "lead" },
          title,
          message: `do ${title}`,
          ...(then === undefined ? {} : { then }),
          ...(kind === undefined ? {} : { kind }),
        });
      const kindsOf = (id: string) => w.task(id).chain?.map((link) => link.kind);
      const short = open("short", ["check"]);
      expect(kindsOf(short.id)).toEqual(["code", "check"]);
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.done(short.id);
      expect(w.links(short.id)).toEqual(["1 code passed", "2 check passed"]);

      expect(kindsOf(open("usual").id)).toEqual(["code", "check", "review"]);
      expect(kindsOf(open("long", ["code", "check"], "plan").id)).toEqual(["plan", "code", "check"]);
      expect(kindsOf(open("alone", []).id)).toEqual(["code"]);

      const before = w.runner.tasks.list().length;
      expect(() => open("twice", ["check", "check"])).toThrow();
      expect(() => open("unknown", ["missing"])).toThrow("missing");
      expect(() => open("no agent first", ["code"], "check")).toThrow(KINDS_BEYOND_DEFAULT);
      expect(w.runner.tasks.list()).toHaveLength(before);
    } finally {
      await w.close();
    }
  });

  test("work in a project that has no kinds of its own", async () => {
    const w = await chainWorld({
      chain: ["code"],
      settings: { kinds: undefined, defaultKind: undefined, doneBy: "checks" },
    });
    try {
      const task = w.project().openTask({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        title: "no review",
        message: "do it",
        then: ["check"],
      });
      const work = await w.adapter.session();
      commits(work, "a.txt", "Written.");
      await w.done(task.id);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 check passed"]);
      const usual = w.open("usual");
      expect(usual.chainRun).toBeUndefined();
      expect(usual.chain?.map((link) => link.kind)).toEqual(["code", "check", "review"]);
    } finally {
      await w.close();
    }
  });
});
