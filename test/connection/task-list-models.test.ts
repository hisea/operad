/**
 * The list of tasks asks each agent for its models once, however many tasks it
 * holds: a question looks the agent's program up on this computer.
 */

import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { HANDLERS, type HandlerInput, type ResourcesOptions } from "../../src/connection/resources.ts";
import { openStore, openTasks } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function asked(tasks: number, operation: "listTasks" | "listScheduled"): Promise<number> {
  const store = openStore({ path: join(await tempRoot(), "store.sqlite") });
  const service = openTasks({
    store,
    projectSettings: { defaultQueue: "q", queues: { q: { agents: ["fake"], places: 2 } }, checks: [] },
    agents: { agents: { fake: { wallTimeSecs: 60, stallSecs: 10 } } },
  });
  for (let at = 0; at < tasks; at += 1) {
    service.open(
      {
        owner: { type: "project", id: "p" },
        opener: { type: "chat", id: "c" },
        message: "x",
        rules: { start: { kind: "repeat", everyMs: 3_600_000 } },
      },
      { confirmed: true },
    );
  }
  let reads = 0;
  const options = {
    store,
    projects: [{ id: "p", projects: { tasks: service } }],
    models: {
      read: () => {
        reads += 1;
        return { kind: "none" };
      },
    },
  } as unknown as ResourcesOptions;
  const input = { params: {}, query: new URLSearchParams() } as unknown as HandlerInput;
  const answer = (await HANDLERS[operation]?.(input, options)) as Record<string, unknown[]>;
  expect(Object.values(answer)[0]).toHaveLength(tasks);
  store.close();
  return reads;
}

test.each(["listTasks", "listScheduled"] as const)("%s asks for an agent's models no more often for more tasks", async (operation) => {
  expect(await asked(3, operation)).toBe(1);
  expect(await asked(30, operation)).toBe(1);
});
