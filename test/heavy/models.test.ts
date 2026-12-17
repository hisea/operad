/** A task's model: a queue's default, a task's named model, fallback and reviews. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  startMcpServer,
  createSessionToken,
  type AgentsSettings,
  type Task,
} from "../../src/index.ts";
import { ok, refused, type Fixture } from "../connection/support.ts";
import {
  commitFile,
  makeProject,
  openWorld,
  type WorldOptions,
} from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function world(
  settings: Record<string, unknown>,
  options: Omit<WorldOptions, "root"> = {},
) {
  const root = await tempRoot();
  const folder = join(root, "p");
  makeProject(folder, settings);
  const now = { value: 1_000 };
  const opened = openWorld({
    root,
    clock: options.clock ?? (() => now.value),
    ...options,
  });
  return { root, folder, now, ...opened };
}

const pending = (task: Task): boolean => task.state === "pending";

describe("a task's model", () => {
  test("a queue entry with models starts its task on the first model, over the agents' fallback", async () => {
    const agents: AgentsSettings = {
      agents: {
        fake: {
          sessions: 1,
          wallTimeSecs: 600,
          stallSecs: 600,
          model: "agents-fallback",
        },
      },
    };
    const w = await world(
      {
        checks: ["true"],
        queues: {
          default: {
            agents: [{ agent: "fake", models: ["queue-default", "queue-other"] }],
            places: 1,
          },
        },
      },
      { agents },
    );
    const task = w.open("one");
    const session = await w.adapter.session();
    expect(session.request.model).toBe("queue-default");
    expect(w.runner.tasks.modelOf(w.runner.tasks.get(task.id) ?? task)).toBe("queue-default");
    await w.runner.stop();
  });

  test("a task naming an allowed model starts with it, and read_task and list_tasks show it", async () => {
    const w = await world({
      checks: ["true"],
      openerMayAccept: true,
      queues: {
        default: {
          agents: [{ agent: "fake", models: ["queue-default", "chosen-model"] }],
          places: 1,
        },
      },
    });
    const server = startMcpServer({ store: w.store, chats: w.runner.chats, projects: w.runner.served });
    const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
    const client = { server, token } as unknown as Fixture;
    try {
      const receipt = await ok(client, "open_task", {
        project: "p",
        title: "one",
        text: "do one",
        model: "chosen-model",
      });
      const id = String(receipt.task);
      const session = await w.adapter.session();
      expect(session.request.model).toBe("chosen-model");
      const read = await ok(client, "read_task", { task: id });
      expect(read).toMatchObject({
        task: id,
        model: "chosen-model",
        rules: { model: "chosen-model" },
      });
      expect((await ok(client, "list_tasks")).tasks).toEqual([
        expect.objectContaining({ task: id, model: "chosen-model" }),
      ]);
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await w.reach(id, pending);
    } finally {
      await server.stop();
      await w.runner.stop();
    }
  });

  test("a task naming a model no agent of its queue allows is refused with the allowed models", async () => {
    const w = await world({
      checks: ["true"],
      queues: {
        default: {
          agents: [
            { agent: "fake", models: ["first-model", "second-model"] },
            "claude",
          ],
          places: 1,
        },
      },
    });
    const server = startMcpServer({ store: w.store, chats: w.runner.chats, projects: w.runner.served });
    const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
    const client = { server, token } as unknown as Fixture;
    try {
      const text = await refused(client, "open_task", {
        project: "p",
        title: "bad",
        text: "do bad",
        model: "not-allowed",
      });
      expect(text.split("\n")).toHaveLength(1);
      expect(text).toContain("allowed models");
      expect(text).toContain("first-model");
      expect(text).toContain("second-model");
      expect(w.runner.tasks.list()).toEqual([]);
    } finally {
      await server.stop();
      await w.runner.stop();
    }
  });

  test("a plain agent name still uses the agents settings' model", async () => {
    const agents: AgentsSettings = {
      agents: {
        fake: {
          sessions: 1,
          wallTimeSecs: 600,
          stallSecs: 600,
          model: "agents-fallback",
        },
      },
    };
    const w = await world(
      {
        checks: ["true"],
        queues: { default: { agents: ["fake"], places: 1 } },
      },
      { agents },
    );
    const task = w.open("one");
    const session = await w.adapter.session();
    expect(session.request.model).toBe("agents-fallback");
    expect(w.runner.tasks.get(task.id)?.agentModel).toBe("agents-fallback");
    await w.runner.stop();
  });

  test("a review opened with a model uses it", async () => {
    const w = await world({
      checks: ["true"],
      openerMayAccept: true,
      queues: {
        default: {
          agents: [{ agent: "fake", models: ["work-model"] }],
          places: 1,
        },
        review: {
          agents: [{ agent: "fake", models: ["review-default", "review-strong"] }],
          places: 1,
        },
      },
    });
    const server = startMcpServer({ store: w.store, chats: w.runner.chats, projects: w.runner.served });
    const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
    const client = { server, token } as unknown as Fixture;
    try {
      const receipt = await ok(client, "open_task", {
        project: "p",
        title: "one",
        text: "do one",
      });
      const task = String(receipt.task);
      const session = await w.adapter.session();
      expect(session.request.model).toBe("work-model");
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await w.reach(task, pending);

      const review = await ok(client, "open_review", {
        task,
        text: "look for races",
        queue: "review",
        model: "review-strong",
      });
      const reader = await w.adapter.session();
      expect(reader.request.model).toBe("review-strong");
      const read = await ok(client, "read_task", { task: review.task });
      expect(read.model).toBe("review-strong");
      reader.text("Fine.");
      reader.end("done");
    } finally {
      await server.stop();
      await w.runner.stop();
    }
  });

  test("a settings change applies the new queue model to a task that starts afterwards", async () => {
    const w = await world(
      {
        checks: ["true"],
        queues: {
          default: {
            agents: [{ agent: "fake", models: ["old-model", "new-model"] }],
            places: 1,
          },
        },
      },
      { agents: { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } } },
    );
    try {
      const task = w.open("queued", { start: { kind: "at", at: 2_000 } });
      expect(w.runner.tasks.modelOf(task)).toBe("old-model");
      w.runner.tasks.setProjectSettings("p", {
        defaultQueue: "default",
        queues: {
          default: {
            agents: [{ agent: "fake", models: ["new-model"] }],
            places: 1,
          },
        },
      });
      w.now.value = 2_000;
      w.runner.tick();
      const session = await w.adapter.session();
      expect(session.request.model).toBe("new-model");
    } finally {
      await w.runner.stop();
    }
  });
});

describe("a review with no model", () => {
  test("uses the review queue's first model", async () => {
    const w = await world({
      checks: ["true"],
      openerMayAccept: true,
      queues: {
        default: {
          agents: [{ agent: "fake", models: ["work-model"] }],
          places: 1,
        },
        review: {
          agents: [{ agent: "fake", models: ["review-default", "review-other"] }],
          places: 1,
        },
      },
    });
    try {
      const task = w.open("one");
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await w.reach(task.id, pending);
      const review = w.project().openTask({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        message: "look",
        review: { of: task.id, commit: "head" },
        rules: { queue: "review" },
      });
      const reader = await w.adapter.session();
      expect(reader.request.model).toBe("review-default");
      expect(w.runner.tasks.get(review.id)?.agentModel).toBe("review-default");
    } finally {
      await w.runner.stop();
    }
  });
});
