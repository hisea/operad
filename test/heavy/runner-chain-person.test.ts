/** Person links of a chain: it waits for the person, holding no place, with real git. */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  chainWorld,
  commits,
  findsNothing,
  makeChainProject,
  openChainWorld,
  says,
  type ChainProjectOptions,
} from "../fixtures/chain-world.ts";
import { approvalAsked } from "../../src/index.ts";
import { commitFile, git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";
import { waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

const personWorld = (chain: readonly string[], options: Partial<ChainProjectOptions> = {}) =>
  chainWorld({ chain, person: ["look", "approve"], ...options });

const ONLY_PERSON = "only the person may accept it, or its opener may relay the person's decision with relayed: true";

describe("a chain at a person link", () => {
  test("waits for the person with no agent and no place, and the next task starts", async () => {
    const w = await personWorld(["image", "look", "code", "check"]);
    try {
      const first = w.open("first");
      const image = await w.adapter.session();
      const second = w.open("second");
      commits(image, "a.txt", "Drawn.");
      const asked = await w.asked(first.id);
      expect(asked).toMatchObject({ state: "pending", reason: "waiting for you to approve the look link", chainRun: { position: 1 } });
      expect(asked.agent).toBeUndefined();
      expect(asked.step).toBeUndefined();
      expect(w.links(first.id)).toEqual(["1 image passed", "2 look open"]);
      // The queue `image` has one place, which the waiting chain does not hold.
      await w.adapter.session();
      expect(w.task(second.id)).toMatchObject({ state: "working", step: "work" });
    } finally {
      await w.close();
    }
  });

  test("an approval ends the link and opens the next one in the same store write", async () => {
    const w = await personWorld(["image", "look", "code", "check"]);
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Drawn.");
      await w.asked(task.id);
      const seen: (readonly string[])[] = [];
      const putMany = w.store.putMany.bind(w.store);
      w.store.putMany = (writes, cause) => {
        const result = putMany(writes, cause);
        if (writes.some((write) => write.type === "task" && write.id === task.id)) seen.push(w.links(task.id));
        return result;
      };
      w.accept(task.id);
      expect(seen[0]).toEqual(["1 image passed", "2 look passed", "3 code open"]);
      commits(await w.adapter.session(), "b.txt", "Written.");
      // It approved only the next link: the chain's end still waits for acceptance.
      const end = await w.reach(task.id, (item) => item.state === "pending" && item.links?.length === 4);
      expect(end).toMatchObject({ accepted: false, reason: "waiting for you to accept the task", chainRun: { position: 4 } });
      w.accept(task.id);
      await w.done(task.id);
      expect(git(w.path, ["ls-tree", "--name-only", "main"]).split("\n")).toEqual([".gitignore", "a.txt", "b.txt"]);
    } finally {
      await w.close();
    }
  });

  test("the approval of the last link is the approval to merge", async () => {
    const w = await personWorld(["code", "check", "look"]);
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const asked = await w.asked(task.id);
      expect(asked.checked).toBe(asked.head);
      w.accept(task.id);
      const done = await w.done(task.id);
      expect(done).toMatchObject({ acceptedBy: "person", merged: done.head });
      expect(w.links(task.id)).toEqual(["1 code passed", "2 check passed", "3 look passed"]);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toContain("a.txt");
    } finally {
      await w.close();
    }
  });

  test("no session approves for the person: not its opener, authorised or not, and not during a review before it", async () => {
    const w = await personWorld(["code", "review", "look"]);
    try {
      const task = w.open("one", { openerAuthorised: true });
      commits(await w.adapter.session(), "a.txt", "Written.");
      const review = await w.adapter.session();
      expect(() => w.runner.done(task.id, { by: "opener" })).toThrow(ONLY_PERSON);
      findsNothing(review);
      await w.asked(task.id);
      expect(() => w.runner.done(task.id, { by: "opener" })).toThrow(ONLY_PERSON);
      expect(w.links(task.id).at(-1)).toBe("3 look open");
      w.accept(task.id);
      await w.done(task.id);
    } finally {
      await w.close();
    }
  });

  test("a reply goes to the nearest agent link before it, a read-only plan too, and the person is asked again", async () => {
    const w = await personWorld(["plan", "look", "code", "check"]);
    try {
      const task = w.open("one");
      const plan = await w.adapter.session();
      says(plan, "Plan A.");
      await w.asked(task.id);
      await w.runner.reply(task.id, "Think of b too.");
      expect(w.task(task.id).links?.[1]).toMatchObject({ state: "returned", returnedTo: 1, returnedBy: "person" });
      expect(w.task(task.id).chainRun).toMatchObject({ position: 0, rounds: 0 });
      const again = await w.adapter.session();
      expect(again.request.prompt).toContain("Think of b too.");
      says(again, "Plan B.");
      const asked = await w.reach(task.id, (item) => item.state === "pending" && item.links?.at(-1)?.number === 3);
      expect(w.links(task.id)).toEqual(["1 plan passed", "2 look returned", "3 look open"]);
      expect(asked.result).toBe("Plan B.");
      w.accept(task.id);
      const code = await w.adapter.session();
      expect(code.request.prompt).toContain("Plan B.");
    } finally {
      await w.close();
    }
  });

  test("a reply sets the rounds to zero and makes the person approve again", async () => {
    const w = await personWorld(["image", "look", "code", "check", "approve"], { rounds: 2 });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Drawn.");
      await w.asked(task.id);
      w.accept(task.id);
      commits(await w.adapter.session(), "bad.txt", "Written.");
      const fix = await w.adapter.session();
      expect(w.task(task.id).chainRun).toMatchObject({ rounds: 1 });
      git(fix.request.cwd, ["rm", "-q", "bad.txt"]);
      git(fix.request.cwd, ["commit", "-qm", "fix"]);
      commits(fix, "b.txt", "Fixed.");
      await w.reach(task.id, (item) => item.links?.at(-1)?.kind === "approve");
      await w.runner.reply(task.id, "Another blue.");
      expect(w.task(task.id)).toMatchObject({ accepted: false, chainRun: { position: 2, rounds: 0 } });
      commits(await w.adapter.session(), "c.txt", "Blue.");
      await w.reach(task.id, (item) => item.links?.at(-1)?.kind === "approve" && item.links.at(-1)?.state === "open");
      expect(w.links(task.id).filter((line) => line.includes("approve"))).toEqual([
        expect.stringMatching(/ approve returned$/),
        expect.stringMatching(/ approve open$/),
      ]);
    } finally {
      await w.close();
    }
  });

  test("a person link before any work waits first, and a reply there is for the first agent link", async () => {
    const w = await personWorld(["look", "code", "check"]);
    try {
      const task = w.open("one");
      await w.asked(task.id);
      expect(w.links(task.id)).toEqual(["1 look open"]);
      await w.runner.reply(task.id, "Only the header.");
      expect(w.links(task.id)).toEqual(["1 look open"]);
      expect(w.adapter.sessions).toHaveLength(0);
      w.accept(task.id);
      const code = await w.adapter.session();
      expect(code.request.prompt).toContain("do one");
      expect(code.request.prompt).toContain("Only the header.");
      commits(code, "a.txt", "Written.");
      await w.reach(task.id, (item) => item.state === "pending" && item.links?.length === 3);
      expect(w.links(task.id)).toEqual(["1 look passed", "2 code passed", "3 check passed"]);
    } finally {
      await w.close();
    }
  });

  test("is asked when nothing changed, and its approval ends the chain with the last result", async () => {
    const w = await personWorld(["plan", "look"]);
    try {
      const task = w.open("one");
      says(await w.adapter.session(), "A plan.");
      await w.asked(task.id);
      w.accept(task.id);
      const done = await w.done(task.id);
      expect(done).toMatchObject({ result: "A plan.", changed: false, acceptedBy: "person" });
      expect(w.links(task.id)).toEqual(["1 plan passed", "2 look passed"]);
    } finally {
      await w.close();
    }
  });

  test("Close ends the chain there", async () => {
    const w = await personWorld(["code", "look"]);
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "a.txt", "Written.");
      await w.asked(task.id);
      w.runner.tasks.close(task.id);
      expect(w.task(task.id).state).toBe("closed");
      expect(w.links(task.id)).toEqual(["1 code passed", "2 look stoppedByPerson"]);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toBe(".gitignore");
    } finally {
      await w.close();
    }
  });
});

describe("an approval no longer holds", () => {
  test("after a new commit that came before the merge: the person is asked about that one", async () => {
    const root = await tempRoot();
    const gate = join(root, "gate");
    const started = join(root, "started");
    makeChainProject(root, {
      chain: ["code", "look"],
      person: ["look"],
      check: `touch '${started}'; ${waitLine(gate)}`,
    });
    const w = openChainWorld(root);
    try {
      const first = w.open("first");
      commits(await w.adapter.session(), "a.txt", "Written.");
      const second = w.open("second");
      const session = await w.adapter.session();
      commits(session, "b.txt", "Written.");
      await w.asked(first.id);
      await w.asked(second.id);
      // The first task's merge holds the second one's, which the person approved.
      w.accept(first.id);
      await waitForFile(started);
      w.accept(second.id);
      commitFile(session.request.cwd, "late.txt");
      const late = git(session.request.cwd, ["rev-parse", "HEAD"]);
      await Bun.write(gate, "");
      await w.done(first.id);
      const again = await w.reach(second.id, (item) => item.links?.length === 3);
      expect(again).toMatchObject({ state: "pending", accepted: false, chainRun: { position: 1, rounds: 0 } });
      expect(again.acceptedBy).toBeUndefined();
      expect(w.links(second.id)).toEqual(["1 code passed", "2 look passed", "3 look open"]);
      // The whole change is asked about, not only what came after the approval that went stale.
      expect(approvalAsked(w.project(), w.store, again)).toMatchObject({ commit: late, files: ["b.txt", "late.txt"] });
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).not.toContain("b.txt");
      w.accept(second.id);
      await w.done(second.id);
      expect(w.task(second.id).links?.at(-1)?.commit).toBe(late);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toContain("late.txt");
    } finally {
      await Bun.write(gate, "");
      await w.close();
    }
  });

  test("after a merge that failed and returned: the work is done again and the person asked again", async () => {
    const w = await personWorld(["code", "look"], { check: "test ! -f bad.txt" });
    try {
      const task = w.open("one");
      commits(await w.adapter.session(), "bad.txt", "Written.");
      await w.asked(task.id);
      w.accept(task.id);
      const fix = await w.adapter.session();
      expect(w.task(task.id)).toMatchObject({ accepted: false, chainRun: { position: 0 } });
      git(fix.request.cwd, ["rm", "-q", "bad.txt"]);
      git(fix.request.cwd, ["commit", "-qm", "fix"]);
      commits(fix, "good.txt", "Fixed.");
      const asked = await w.reach(task.id, (item) => item.state === "pending" && item.links?.at(-1)?.state === "open");
      expect(asked.accepted).toBe(false);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toBe(".gitignore");
      w.accept(task.id);
      await w.done(task.id);
    } finally {
      await w.close();
    }
  });
});

describe("the files an approval is asked for", () => {
  const asked = (w: Awaited<ReturnType<typeof personWorld>>, id: string) =>
    approvalAsked(w.project(), w.store, w.task(id))?.files;

  test("are all of them again after a return went back through the person link", async () => {
    const w = await personWorld(["image", "look", "check", "approve"]);
    try {
      const task = w.open("one");
      const image = await w.adapter.session();
      commitFile(image.request.cwd, "a.png");
      commits(image, "bad.txt", "Drawn.");
      await w.asked(task.id);
      expect(asked(w, task.id)).toEqual(["a.png", "bad.txt"]);
      w.accept(task.id);
      const fix = await w.adapter.session();
      expect(w.links(task.id)).toEqual(["1 image open", "2 look passed", "3 check returned"]);
      git(fix.request.cwd, ["rm", "-q", "bad.txt"]);
      git(fix.request.cwd, ["commit", "-qm", "fix"]);
      says(fix, "Fixed.");
      await w.reach(task.id, (item) => item.links?.at(-1)?.number === 4 && item.state === "pending");
      // The first approval was cleared: the picture is asked about again, not only what changed since.
      expect(asked(w, task.id)).toEqual(["a.png"]);
      w.accept(task.id);
      await w.reach(task.id, (item) => item.links?.at(-1)?.kind === "approve");
      // This one holds, and nothing changed after it.
      expect(asked(w, task.id)).toEqual([]);
    } finally {
      await w.close();
    }
  });

  test("say which are not committed: an image changed after its commit, and a new one", async () => {
    const w = await personWorld(["image", "look"]);
    try {
      const task = w.open("one");
      const image = await w.adapter.session();
      commitFile(image.request.cwd, "kept.png");
      commitFile(image.request.cwd, "changed.png");
      writeFileSync(join(image.request.cwd, "changed.png"), "another picture");
      writeFileSync(join(image.request.cwd, "new.png"), "a new picture");
      says(image, "Drawn.");
      await w.asked(task.id);
      expect(approvalAsked(w.project(), w.store, w.task(task.id))).toMatchObject({
        files: ["changed.png", "kept.png", "new.png"],
        notCommitted: ["changed.png", "new.png"],
      });
    } finally {
      await w.close();
    }
  });

  test("name work that is not committed, which the approval does not merge", async () => {
    const w = await personWorld(["code", "look"]);
    try {
      const task = w.open("one");
      const code = await w.adapter.session();
      writeFileSync(join(code.request.cwd, "left.txt"), "left");
      commits(code, "a.txt", "Written.");
      await w.asked(task.id);
      expect(asked(w, task.id)).toEqual(["a.txt", "left.txt"]);
      w.accept(task.id);
      // The merge refuses it and the work goes back, as for any task.
      const again = await w.adapter.session();
      expect(again.request.prompt).toContain("The task worktree has uncommitted changes.");
      expect(w.task(task.id).accepted).toBe(false);
      expect(git(w.path, ["ls-tree", "--name-only", "main"])).toBe(".gitignore");
    } finally {
      await w.close();
    }
  });
});

describe("a server killed while the chain waits for the person", () => {
  test("still waits after the restart, and nothing runs", async () => {
    const root = await tempRoot();
    makeChainProject(root, { chain: ["code", "look", "check"], person: ["look"] });
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "..", "fixtures", "chain-person-child.ts"), root],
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
    const w = openChainWorld(root);
    try {
      await w.runner.sweepEnded();
      expect(w.task(id)).toMatchObject({ state: "pending", reason: "waiting for you to approve the look link" });
      expect(w.links(id)).toEqual(["1 code passed", "2 look open"]);
      expect(w.adapter.sessions).toHaveLength(0);
      w.accept(id);
      await w.reach(id, (item) => item.state === "pending" && item.links?.length === 3);
      expect(w.links(id)).toEqual(["1 code passed", "2 look passed", "3 check passed"]);
    } finally {
      await w.close();
    }
  });
});
