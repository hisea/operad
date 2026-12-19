/** Person links of a chain: it waits for the person, holding no place, with real git. */

import { afterAll, describe, expect, test } from "bun:test";
import { chainWorld, commits, findsNothing, says, type ChainProjectOptions } from "../fixtures/chain-world.ts";
import { git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots } from "../support.ts";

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
      expect(asked).toMatchObject({ state: "pending", reason: "waiting for acceptance", chainRun: { position: 1 } });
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
      const put = w.store.put.bind(w.store);
      w.store.put = (type, id, data, cause) => {
        const result = put(type, id, data, cause);
        if (type === "task" && id === task.id) seen.push(w.links(id));
        return result;
      };
      w.accept(task.id);
      expect(seen[0]).toEqual(["1 image passed", "2 look passed", "3 code open"]);
      commits(await w.adapter.session(), "b.txt", "Written.");
      // It approved only the next link: the chain's end still waits for acceptance.
      const end = await w.reach(task.id, (item) => item.state === "pending" && item.links?.length === 4);
      expect(end).toMatchObject({ accepted: false, reason: "waiting for acceptance", chainRun: { position: 4 } });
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
