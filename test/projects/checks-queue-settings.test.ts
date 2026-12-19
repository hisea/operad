import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TaskRuleError,
  openStore,
  openTasks,
  projectSettingsPath,
  readProjectSettings,
  validateProjectSettings,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function writeProject(value: Record<string, unknown>): Promise<string> {
  const root = await tempRoot();
  await mkdir(join(root, ".operad"), { recursive: true });
  await writeFile(projectSettingsPath(root), JSON.stringify(value));
  return root;
}

describe("the checks queue settings", () => {
  test("a queue may list no agents and checksQueue names an existing queue", async () => {
    const settings = validateProjectSettings({
      defaultQueue: "default",
      queues: {
        default: { agents: ["pi"], places: 1 },
        checks: { places: 1 },
      },
      checksQueue: "checks",
    });
    expect(settings.queues["checks"]).toEqual({ agents: [], places: 1 });
    expect(settings.checksQueue).toBe("checks");

    const root = await writeProject({
      defaultQueue: "default",
      queues: {
        default: { agents: ["pi"], places: 1 },
        checks: { places: 2 },
      },
      checksQueue: "checks",
    });
    const read = await readProjectSettings(root);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.settings.checksQueue).toBe("checks");
    expect(read.settings.queues["checks"]).toEqual({ agents: [], places: 2 });
  });

  test("a queue with no agents is refused as the default or a task's queue and as the review queue", async () => {
    const defaultBad = await writeProject({
      queues: { checks: { places: 1 } },
      defaultQueue: "checks",
    });
    const readDefault = await readProjectSettings(defaultBad);
    expect(readDefault.ok).toBe(false);
    if (!readDefault.ok) expect(readDefault.message).toContain("no agents");

    const reviewBad = await writeProject({
      defaultQueue: "default",
      queues: {
        default: { agents: ["pi"], places: 1 },
        checks: { places: 1 },
      },
      review: { queue: "checks" },
    });
    const readReview = await readProjectSettings(reviewBad);
    expect(readReview.ok).toBe(false);
    if (!readReview.ok) expect(readReview.message).toContain("no agents");

    const settings = validateProjectSettings({
      defaultQueue: "default",
      queues: {
        default: { agents: ["pi"], places: 1 },
        checks: { places: 1 },
      },
    });
    const store = openStore({ path: join(await tempRoot(), "settings.sqlite") });
    try {
      const tasks = openTasks({ store, projectSettings: settings });
      const opener = { type: "chat", id: "c" } as const;
      const owner = { type: "project", id: "p" } as const;
      expect(() =>
        tasks.open({
          id: "a",
          owner,
          opener,
          message: "do a",
          rules: { queue: "checks" },
        }),
      ).toThrow(TaskRuleError);
      expect(() =>
        tasks.open({
          id: "a",
          owner,
          opener,
          message: "do a",
          rules: { queue: "checks" },
        }),
      ).toThrow('queue "checks" has no agents');
      const task = tasks.open({
        id: "b",
        owner,
        opener,
        message: "do b",
        rules: { queue: "default" },
      });
      expect(() => tasks.updateRules(task.id, { queue: "checks" })).toThrow(
        'queue "checks" has no agents',
      );
    } finally {
      store.close();
    }
  });

  test("checksQueue must name a queue of the project", async () => {
    const root = await writeProject({
      defaultQueue: "default",
      queues: { default: { agents: ["pi"], places: 1 } },
      checksQueue: "ghost",
    });
    const read = await readProjectSettings(root);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.message).toContain("checksQueue");
      expect(read.message).toContain('"ghost"');
    }
  });
});
