import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore, openTasks } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

describe("renaming a task in the tasks module", () => {
  test("trims the title, uses the injected clock and changes nothing else", async () => {
    const store = openStore({ path: join(await tempRoot(), "tasks.sqlite") });
    let now = 1_000;
    try {
      const tasks = openTasks({ store, clock: () => now });
      const opened = tasks.open({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "s" },
        title: "  old title  ",
        message: "do it",
        rules: { checks: [] },
      });
      expect(opened.title).toBe("old title");
      now = 2_000;
      const renamed = tasks.rename(opened.id, "  new title  ");
      expect(renamed).toEqual({
        ...opened,
        title: "new title",
        updatedAt: 2_000,
      });
      expect(tasks.get(opened.id)).toEqual(renamed);
      expect(tasks.list()).toEqual([renamed]);
    } finally {
      store.close();
    }
  });

  test("refuses an empty or too-long title and allows any state", async () => {
    const store = openStore({ path: join(await tempRoot(), "tasks.sqlite") });
    try {
      const tasks = openTasks({ store, clock: () => 1_000 });
      const task = tasks.open({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "s" },
        title: "old title",
        message: "do it",
        rules: { checks: [], doneBy: "checks" },
      });
      expect(() => tasks.rename(task.id, "   ")).toThrow("title must be a non-empty string");
      expect(() => tasks.rename(task.id, "x".repeat(121))).toThrow(
        "title must be at most 120 characters",
      );
      tasks.start(task.id);
      tasks.finishWork(task.id);
      tasks.checkPassed(task.id);
      tasks.completeMerge(task.id);
      expect(tasks.get(task.id)?.state).toBe("done");
      expect(tasks.rename(task.id, "done title").title).toBe("done title");
      expect(tasks.get(task.id)?.state).toBe("done");
    } finally {
      store.close();
    }
  });
});
