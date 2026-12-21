/** The steps the task summary sends: what a task's bars are drawn from. */

import { afterAll, describe, expect, test } from "bun:test";
import { resolveProjectSettings, validateProjectSettings } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

async function served(settings: Record<string, unknown>) {
  const f = await httpFixture();
  f.alpha.applySettings(
    resolveProjectSettings(
      validateProjectSettings({ remote: null, defaultQueue: "default", queues: { default: { agents: ["fake"], places: 1 } }, ...settings }),
    ),
  );
  const open = (input: { rules?: { checks: string[] } } = {}): string =>
    f.alpha.openTask({ owner: { type: "project", id: "alpha" }, opener: { type: "session", id: "lead" }, message: "do it", ...input }).id;
  const summary = async (id: string) => {
    const found = (await f.api.listTasks({ project: "alpha" })).tasks.find((task) => task.id === id);
    if (found === undefined) throw new Error(`no task ${id}`);
    return found;
  };
  /** The kinds of the links that have a bar. */
  const bars = async (id: string) => (await summary(id)).progress?.filter((link) => link.runsNothing !== true).map((link) => link.kind);
  return { f, open, summary, bars };
}

describe("the steps in a task's summary", () => {
  test("are a bot's work, and its check only when it has one", async () => {
    const { f } = await served({ checks: [] });
    try {
      const bot = f.bots.list()[0];
      if (bot === undefined) throw new Error("no bot");
      const own = (checks: string[]) =>
        f.alpha.tasks.open({
          owner: { type: "bot", id: bot.id },
          opener: { type: "session", id: "lead" },
          message: "write a note",
          rules: { queue: "default", checks },
        }).id;
      const plain = own([]);
      const checked = own(["true"]);
      const listed = (await f.api.listTasks({ bot: bot.id })).tasks;
      expect(listed.find((task) => task.id === plain)?.steps).toEqual(["work"]);
      expect(listed.find((task) => task.id === checked)?.steps).toEqual(["work", "check"]);
      expect((await f.api.readTask(plain)).steps).toEqual(["work"]);
    } finally {
      await f.stop();
    }
  });

  test("are a chain's links, the check with no commands marked, the review only where the project has one", async () => {
    const unchecked = await served({ checks: [] });
    try {
      const id = unchecked.open();
      expect(await unchecked.bars(id)).toEqual(["code"]);
      expect((await unchecked.summary(id)).steps).toBeUndefined();
    } finally {
      await unchecked.f.stop();
    }
    const checked = await served({ checks: ["true"] });
    try {
      expect(await checked.bars(checked.open())).toEqual(["code", "check"]);
    } finally {
      await checked.f.stop();
    }
    const reviewed = await served({ checks: ["true"], review: { queue: "default", rounds: 1 } });
    try {
      expect(await reviewed.bars(reviewed.open())).toEqual(["code", "check", "review"]);
    } finally {
      await reviewed.f.stop();
    }
  });

  test("mark a chain's check by its link's commands, whatever checks the task was opened with", async () => {
    for (const [checks, own, kinds] of [
      [[], ["true"], ["code"]],
      [["true"], [], ["code", "check"]],
    ] as const) {
      const { f, open, bars } = await served({ checks });
      try {
        expect(await bars(open({ rules: { checks: [...own] } }))).toEqual([...kinds]);
      } finally {
        await f.stop();
      }
    }
  });

  test("of a project task with no chain have a prepare and a check only where there are commands", async () => {
    for (const [settings, steps] of [
      [{ checks: [] }, ["work", "merge"]],
      [{ checks: ["true"], prepare: ["true"] }, ["prepare", "work", "check", "merge"]],
    ] as const) {
      const { f, summary } = await served(settings);
      try {
        // Opened on the tasks module, so with no chain, as a task from before chains.
        const task = f.alpha.tasks.open({
          owner: { type: "project", id: "alpha" },
          opener: { type: "session", id: "lead" },
          message: "do it",
          rules: { queue: "default", checks: [...settings.checks] },
          review: { of: "none", commit: "abc" },
        });
        expect((await summary(task.id)).steps).toEqual(settings.checks.length === 0 ? ["work"] : ["work", "check"]);
        expect(f.alpha.tasks.barSteps({ ...task, review: undefined })).toEqual([...steps]);
      } finally {
        await f.stop();
      }
    }
  });
});
