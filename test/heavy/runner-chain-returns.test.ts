/** Where a chain goes after a failure or a reply, with real git. */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore } from "../../src/index.ts";
import { readTask, saveTask } from "../../src/tasks/persistence.ts";
import {
  chainWorld,
  commits,
  findsMajor,
  findsNothing,
  makeChainProject,
  openChainWorld,
  says,
} from "../fixtures/chain-world.ts";
import { holdMessages } from "../fixtures/held-session.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitForFile, waitForGone, waitForPid } from "../support.ts";
import { waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

/** Removes the file the check refuses, as the agent that was told would. */
function removesBad(cwd: string): void {
  git(cwd, ["rm", "-q", "bad.txt"]);
  git(cwd, ["commit", "-qm", "remove bad.txt"]);
}

describe("returns", () => {
  test("a failed check goes back to the nearest changing link, in its own chat, with its number", async () => {
    const w = await chainWorld({ chain: ["image", "code", "check", "review"] });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "image.txt", "Drawn.");
      const first = await w.adapter.session();
      commits(first, "bad.txt", "Written.");
      const second = await w.adapter.session();
      expect(second.id).toBe(first.id);
      expect(second.request.prompt).toContain("failed");
      expect(second.request.prompt).not.toContain("do one");
      expect(w.links(task.id)).toEqual(["1 image passed", "2 code open", "3 check returned"]);
      expect(w.task(task.id).links?.[1]?.reenteredAt).toHaveLength(1);
      expect(w.task(task.id).links?.[2]).toMatchObject({ returnedTo: 2, returnedBy: "failure" });
      expect(w.task(task.id).chainRun).toMatchObject({ position: 1, rounds: 1 });
      removesBad(second.request.cwd);
      says(second, "Fixed.");
      findsNothing(await w.adapter.session());
      await w.done(task.id);
      expect(w.links(task.id)).toEqual([
        "1 image passed", "2 code passed", "3 check returned", "4 check passed", "5 review passed",
      ]);
      expect(w.runner.tasks.list().filter((item) => item.treeOf === task.id)).toHaveLength(1);
    } finally {
      await w.close();
    }
  });

  test("a major finding goes back to the changing link, and the links after it run as new ones", async () => {
    const w = await chainWorld({ chain: ["code", "read", "check", "review"] });
    try {
      const task = w.open("one");
      const work = await w.adapter.session();
      commits(work, "a.txt", "Written.");
      says(await w.adapter.session(), "Read it.");
      findsMajor(await w.adapter.session(), "It loses the second row.");
      const again = await w.adapter.session();
      expect(again.id).toBe(work.id);
      expect(again.request.prompt).toContain("It loses the second row.");
      commits(again, "b.txt", "Kept the row.");
      const read = await w.adapter.session();
      expect(read.request.access.readOnly).toBe(true);
      expect(w.task(`${task.id}-5`).treeOf).toBe(task.id);
      says(read, "Read it again.");
      findsNothing(await w.adapter.session());
      await w.done(task.id);
      expect(w.links(task.id)).toEqual([
        "1 code passed", "2 read passed", "3 check passed", "4 review returned",
        "5 read passed", "6 check passed", "7 review passed",
      ]);
    } finally {
      await w.close();
    }
  });

  test("a merge conflict goes back, clears the acceptance and needs a new review", async () => {
    const w = await chainWorld({ chain: ["code", "check", "review"] });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.", "ours\n");
      const review = await w.adapter.session();
      commitFile(w.path, "a.txt", "theirs\n");
      findsNothing(review);
      const again = await w.adapter.session();
      const returned = w.task(task.id);
      expect(returned.accepted).toBe(false);
      expect(returned.acceptedBy).toBeUndefined();
      expect(returned.chainRun).toMatchObject({ position: 0, rounds: 1 });
      expect(w.links(task.id)).toEqual(["1 code open", "2 check passed", "3 review passed"]);
      git(again.request.cwd, ["reset", "-q", "--hard", "main"]);
      commits(again, "b.txt", "Moved to another file.");
      // The clean review of the older commit does not count: a new one runs.
      findsNothing(await w.adapter.session());
      await w.done(task.id);
      expect(w.links(task.id)).toEqual([
        "1 code passed", "2 check passed", "3 review passed", "4 check passed", "5 review passed",
      ]);
    } finally {
      await w.close();
    }
  });

  test("a failed check of the merged content goes back to the changing link", async () => {
    const w = await chainWorld({
      chain: ["code", "check", "review"],
      check: "test ! -f a.txt || test ! -f b.txt",
    });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const review = await w.adapter.session();
      commitFile(w.path, "b.txt");
      findsNothing(review);
      const again = await w.adapter.session();
      expect(w.task(task.id)).toMatchObject({ accepted: false, chainRun: { position: 0, rounds: 1 } });
      git(again.request.cwd, ["reset", "-q", "--hard", "main"]);
      commits(again, "c.txt", "Another file.");
      findsNothing(await w.adapter.session());
      await w.done(task.id);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).not.toContain("a.txt");
    } finally {
      await w.close();
    }
  });

  test("a failure with no changing link before it waits for the person, whose reply goes to the read-only link", async () => {
    const root = await tempRoot();
    makeChainProject(root, { chain: ["plan", "check", "code"] });
    commitFile(join(root, "p"), "bad.txt");
    const w = openChainWorld(root);
    try {
      const task = w.open("one");
      const plan = await w.adapter.session();
      says(plan, "A plan.");
      const waiting = await w.waiting(task.id);
      expect(waiting.reason).toStartWith("check failed 1 times: ");
      expect(w.links(task.id)).toEqual(["1 plan passed", "2 check failed"]);
      expect(w.adapter.sessions).toHaveLength(1);
      await w.runner.reply(task.id, "plan around it");
      const again = await w.adapter.session();
      expect(again.id).toBe(plan.id);
      expect(again.request.access.readOnly).toBe(true);
      expect(w.links(task.id)).toEqual(["1 plan open", "2 check failed"]);
    } finally {
      await w.close();
    }
  });

  for (const recorded of [true, false]) test(`a killed server goes on in the link the chain returned to, its task ${recorded ? "recorded" : "given its message but not yet recorded"}`, async () => {
    const root = await tempRoot();
    makeChainProject(root, { chain: ["image", "code", "check"], settings: { doneBy: "checks" } });
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "../fixtures/chain-child.ts"), root, "returned"],
      stdout: "inherit",
      stderr: "inherit",
    });
    try {
      await waitForFile(join(root, "reached"));
      const id = readFileSync(join(root, "reached"), "utf8");
      child.kill("SIGKILL");
      await child.exited;
      const store = openStore({ path: join(root, "store.sqlite"), follow: false });
      const chain = readTask(store, id);
      const linkTask = readTask(store, `${id}-2`);
      if (chain === undefined || linkTask === undefined) throw new Error("the stored tasks are missing");
      if (!recorded) {
        // As the server leaves them when it dies between its two writes.
        saveTask(store, { ...linkTask, state: "queued", step: undefined, agent: undefined }, "test:before-recorded");
        const links = chain.links?.map((link) => (link.number === 2 ? { ...link, taskId: undefined, commit: undefined } : link));
        saveTask(store, { ...chain, links }, "test:before-recorded");
      }
      store.close();
      const w = openChainWorld(root);
      try {
        const code = await w.adapter.session();
        expect(w.task(`${id}-2`).messages).toHaveLength(linkTask.messages.length);
        expect(w.links(id)).toEqual(["1 image passed", "2 code open", "3 check returned"]);
        expect(w.task(id).links?.[1]?.taskId).toBe(`${id}-2`);
        expect(w.task(id).chainRun?.rounds).toBe(1);
        removesBad(code.request.cwd);
        says(code, "Fixed after the restart.");
        await w.done(id);
        expect(w.links(id)).toEqual([
          "1 image passed", "2 code passed", "3 check returned", "4 check passed",
        ]);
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

  for (const { when, chain } of [
    { when: "the check", chain: ["image", "code", "check"] },
    { when: "the merge check of a chain with no check", chain: ["image", "code"] },
  ]) test(`a server killed during ${when} runs it again, not the agent links`, async () => {
    const root = await tempRoot();
    const started = join(root, "check-started");
    const release = join(root, "check-release");
    const pidFile = join(root, "check.pid");
    const check = `echo $$ > '${pidFile}'; touch '${started}'; ${waitLine(release)}`;
    makeChainProject(root, {
      chain,
      check,
      settings: { doneBy: "checks" },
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
      writeFileSync(release, "go\n");
      await waitForGone(command);
      const w = openChainWorld(root);
      try {
        await w.done(id);
        expect(w.adapter.sessions).toHaveLength(0);
        const links = w.links(id);
        expect(links.slice(0, 2)).toEqual(["1 image passed", "2 code passed"]);
        expect(links.at(-1)).toEndWith(`${chain.at(-1) ?? ""} passed`);
        expect(w.task(id).merged).toBe(w.task(id).head);
      } finally {
        await w.close();
      }
    } finally {
      writeFileSync(release, "go\n");
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });
});

describe("one limit of automatic returns", () => {
  test("a failed check and a major finding count against the same limit; a reply starts it again", async () => {
    const w = await chainWorld({ chain: ["code", "check", "review"], rounds: 2 });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "bad.txt", "Written.");
      const second = await w.adapter.session();
      removesBad(second.request.cwd);
      commits(second, "a.txt", "Fixed.");
      findsMajor(await w.adapter.session());
      const waiting = await w.waiting(task.id);
      expect(waiting.reason).toBe("review found major problems 1 times");
      expect(waiting.chainRun).toMatchObject({ rounds: 2 });
      expect(w.links(task.id).at(-1)).toBe("4 review failed");

      await w.runner.reply(task.id, "keep both rows");
      const third = await w.adapter.session();
      expect(third.request.prompt).toContain("keep both rows");
      expect(w.task(task.id).chainRun).toMatchObject({ position: 0, rounds: 0 });
      commits(third, "bad.txt", "Kept.");
      // One return is free again.
      const fourth = await w.adapter.session();
      expect(w.task(task.id).chainRun?.rounds).toBe(1);
      removesBad(fourth.request.cwd);
      says(fourth, "Fixed.");
      findsNothing(await w.adapter.session());
      await w.done(task.id);
    } finally {
      await w.close();
    }
  });

  test("the check's own line shows when the limit ends at a check", async () => {
    const w = await chainWorld({ chain: ["code", "check"], rounds: 1 });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "bad.txt", "Written.");
      const waiting = await w.waiting(task.id);
      expect(waiting.reason).toStartWith("check failed 1 times: ");
      expect(w.links(task.id)).toEqual(["1 code passed", "2 check failed"]);
      expect(w.adapter.sessions).toHaveLength(1);
    } finally {
      await w.close();
    }
  });
});

describe("a reply", () => {
  test("reaches the running agent of a changing link and changes nothing else", async () => {
    const w = await chainWorld({ chain: ["image", "code", "check"], settings: { doneBy: "checks" } });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "image.txt", "Drawn.");
      const code = await w.adapter.session();
      const agent = holdMessages(code);
      await w.runner.reply(task.id, "use blue");
      await agent.offered(1);
      agent.answer(0, true);
      expect(agent.texts).toEqual(["use blue"]);
      expect(code.stopCalls).toBe(0);
      expect(w.links(task.id)).toEqual(["1 image passed", "2 code open"]);
      commits(code, "code.txt", "Blue.");
      await w.done(task.id);
      expect(w.adapter.sessions).toHaveLength(2);
    } finally {
      await w.close();
    }
  });

  test("taken by a separate link's agent is not given again when the chain returns to its own link", async () => {
    const w = await chainWorld({ chain: ["code", "read", "check"], settings: { doneBy: "accept" } });
    try {
      const task = w.open("one");
      const code = await w.adapter.session();
      commits(code, "bad.txt", "Written.");
      const read = await w.adapter.session();
      const agent = holdMessages(read);
      await w.runner.reply(task.id, "look at the tests too");
      // The link's task offers it; the chain's own copy is not one its own agent still has to get.
      expect(w.task(task.id).messages.at(-1)).toMatchObject({ text: "look at the tests too", delivered: true });
      await agent.offered(1);
      expect(agent.texts).toEqual(["look at the tests too"]);
      agent.answer(0, true);
      says(read, "Read it.");
      const again = await w.adapter.session();
      expect(again.id).toBe(code.id);
      // Only the failure: the reply is not in it.
      expect(again.request.prompt).toBe("The checks failed: the command exited 1. Fix it and commit.");
    } finally {
      await w.close();
    }
  });

  test("to a waiting chain goes to the nearest agent link before, a read-only one included", async () => {
    const w = await chainWorld({ chain: ["code", "read", "check"], settings: { doneBy: "accept" } });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const read = await w.adapter.session();
      says(read, "Read it.");
      await w.reach(task.id, (item) => item.state === "pending");
      await w.runner.reply(task.id, "look at the tests too");
      const again = await w.adapter.session();
      expect(again.id).toBe(read.id);
      expect(again.request.prompt).toContain("look at the tests too");
      expect(w.links(task.id)).toEqual(["1 code passed", "2 read open", "3 check passed"]);
      says(again, "Read the tests.");
      await w.reach(task.id, (item) => item.state === "pending" && item.links?.length === 4);
      expect(w.links(task.id)).toEqual([
        "1 code passed", "2 read passed", "3 check passed", "4 check passed",
      ]);
    } finally {
      await w.close();
    }
  });

  test("during the check stops it and returns, and the check runs again as a new link", async () => {
    const root = await tempRoot();
    const started = join(root, "check-started");
    const release = join(root, "check-release");
    const check = `touch '${started}'; ${waitLine(release)}`;
    makeChainProject(root, { chain: ["code", "check"], check, settings: { doneBy: "checks" } });
    const w = openChainWorld(root);
    try {
      const task = w.open("one");
      const first = await w.adapter.session();
      commits(first, "a.txt", "Written.");
      await waitForFile(started);
      await w.runner.reply(task.id, "add a second file");
      const again = await w.adapter.session();
      expect(again.id).toBe(first.id);
      expect(again.request.prompt).toContain("add a second file");
      expect(w.links(task.id)).toEqual(["1 code open", "2 check returned"]);
      expect(w.task(task.id).links?.[1]?.returnedBy).toBe("person");
      writeFileSync(release, "go\n");
      commits(again, "b.txt", "Added.");
      await w.done(task.id);
      expect(w.links(task.id)).toEqual(["1 code passed", "2 check returned", "3 check passed"]);
    } finally {
      writeFileSync(release, "go\n");
      await w.close();
    }
  });

  test("during the review stops it and returns, and a new review runs", async () => {
    const w = await chainWorld({ chain: ["code", "check", "review"] });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const review = await w.adapter.session();
      await w.runner.reply(task.id, "one more file");
      const again = await w.adapter.session();
      expect(review.stopped).toBe(true);
      expect(again.request.prompt).toContain("one more file");
      expect(w.links(task.id)).toEqual(["1 code open", "2 check passed", "3 review returned"]);
      commits(again, "b.txt", "Added.");
      findsNothing(await w.adapter.session());
      await w.done(task.id);
      expect(w.links(task.id).slice(3)).toEqual(["4 check passed", "5 review passed"]);
    } finally {
      await w.close();
    }
  });

  test("after a clean review makes the review stale: a new one runs on the new commit", async () => {
    const w = await chainWorld({ chain: ["code", "check", "review"], settings: { acceptByPerson: ["a.txt"] } });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      findsNothing(await w.adapter.session());
      const clean = await w.waiting(task.id);
      expect(clean.reason).toBe("changes files only the person accepts: a.txt");
      await w.runner.reply(task.id, "one more file");
      const again = await w.adapter.session();
      commitFile(again.request.cwd, "b.txt");
      // The old clean review read the commit before this one, so it cannot accept it.
      expect(() => w.accept(task.id)).toThrow(/latest review .* read commit/);
      says(again, "Added.");
      // The older clean review does not answer for the new commit.
      findsNothing(await w.adapter.session());
      const second = await w.waiting(task.id);
      expect(second.reason).toBe("changes files only the person accepts: a.txt");
      w.accept(task.id);
      await w.done(task.id);
      expect(w.links(task.id).filter((link) => link.includes("review"))).toEqual([
        "3 review passed", "5 review passed",
      ]);
    } finally {
      await w.close();
    }
  });
});
