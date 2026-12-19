/** Person links of a chain: it waits for the person, holding no place, with real git. */

import { afterAll, describe, expect, test } from "bun:test";
import { chainWorld, commits, type ChainProjectOptions } from "../fixtures/chain-world.ts";
import { git } from "../fixtures/runner-world.ts";
import { cleanupTempRoots } from "../support.ts";

afterAll(cleanupTempRoots);

const personWorld = (chain: readonly string[], options: Partial<ChainProjectOptions> = {}) =>
  chainWorld({ chain, person: ["look", "approve"], ...options });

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
