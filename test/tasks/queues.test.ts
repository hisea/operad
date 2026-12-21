import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentLimiter,
  DEFAULT_AGENT_SESSIONS,
  TaskRuleError,
  TaskStartRefusedError,
  emptyProjectSettings,
  openStore,
  openTasks,
  projectSettingsPath,
  readProjectSettings,
  type AgentsSettings,
  type ProjectSettings,
  type Task,
  type Tasks,
  type TasksOptions,
} from "../../src/index.ts";
import { taskSummary, type ResourcesOptions } from "../../src/connection/resources.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;

function projectSettings(overrides: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    defaultQueue: "default",
    queues: {
      default: { agents: ["claude", "pi"], places: 2 },
      one: { agents: ["pi"], places: 1 },
    },
    ...overrides,
  };
}

function agentSettings(
  agents: Record<string, { sessions?: number }> = {
    claude: { sessions: 1 },
    pi: { sessions: 1 },
  },
): AgentsSettings {
  return {
    agents: Object.fromEntries(
      Object.entries(agents).map(([name, value]) => [
        name,
        {
          sessions: value.sessions ?? DEFAULT_AGENT_SESSIONS,
          wallTimeSecs: 100,
          stallSecs: 10,
        },
      ]),
    ),
  };
}

interface Fixture {
  readonly tasks: Tasks;
  readonly store: ReturnType<typeof openStore>;
  readonly now: { value: number };
}

async function setup(options: Partial<TasksOptions> = {}): Promise<Fixture> {
  const path = join(await tempRoot(), "queues.sqlite");
  const store = openStore({ path });
  const now = { value: 1_000 };
  let next = 1;
  const tasks = openTasks({
    store,
    clock: () => now.value,
    newId: () => `t${next++}`,
    ...options,
  });
  return { tasks, store, now };
}

function openTask(
  tasks: Tasks,
  id: string,
  rules: Partial<Parameters<Tasks["open"]>[0]["rules"]> = {},
): Task {
  return tasks.open({
    id,
    owner: PROJECT,
    opener: OPENER,
    message: `do ${id}`,
    rules: {
      queue: "default",
      checks: ["check"],
      doneBy: "checks",
      ...rules,
    },
  });
}

function finishToDone(tasks: Tasks, id: string): Task {
  tasks.finishWork(id);
  const checked = tasks.checkPassed(id);
  if (checked.state === "pending") tasks.accept(id, "person");
  return tasks.completeMerge(id);
}

describe("a project's queue settings", () => {
  test("reads the default queue, each queue's agents in order and places, and refuses alias names and errors", async () => {
    const dir = await tempRoot();
    const at = projectSettingsPath(dir);
    await mkdir(join(dir, ".operad"), { recursive: true });
    await writeFile(
      at,
      JSON.stringify({
        defaultQueue: "code",
        queues: {
          code: { agents: ["claude", "pi"], places: 3 },
          old: { agents: ["pi"], places: 2 },
        },
      }),
    );
    const read = await readProjectSettings(dir);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.settings.defaultQueue).toBe("code");
    expect(read.settings.queues["code"]).toEqual({ agents: ["claude", "pi"], places: 3 });
    expect(read.settings.queues["old"]).toEqual({ agents: ["pi"], places: 2 });

    const missing = await tempRoot();
    expect(await readProjectSettings(missing)).toEqual({
      ok: true,
      settings: emptyProjectSettings(),
    });

    const bad: readonly [string, string, string][] = [
      ["not json", "{", "not valid JSON"],
      [
        "default queue missing",
        JSON.stringify({ defaultQueue: "other", queues: { default: { agents: ["pi"], places: 1 } } }),
        'defaultQueue "other"',
      ],
      [
        "default queue no agents",
        JSON.stringify({ queues: { default: { agents: [], places: 1 } } }),
        "is a queue with no agents",
      ],
      [
        "duplicate agent",
        JSON.stringify({ queues: { default: { agents: ["pi", "pi"], places: 1 } } }),
        "more than once",
      ],
      [
        "zero places",
        JSON.stringify({ queues: { default: { agents: ["pi"], places: 0 } } }),
        "places must be an integer of 1 or more",
      ],
      [
        "unknown queue field",
        JSON.stringify({ queues: { default: { agents: ["pi"], places: 1, extra: true } } }),
        "extra is not a queue setting",
      ],
      [
        "alias queue field",
        JSON.stringify({ queues: { default: { workers: ["pi"], concurrency: 1 } } }),
        "workers is not a queue setting",
      ],
      [
        "unknown top field",
        JSON.stringify({ queues: { default: { agents: ["pi"], places: 1 } }, extra: 1 }),
        'unknown field "extra"',
      ],
    ];
    for (const [title, text, detail] of bad) {
      const root = await tempRoot();
      await mkdir(join(root, ".operad"), { recursive: true });
      const path = projectSettingsPath(root);
      await writeFile(path, text);
      const result = await readProjectSettings(root);
      expect(result.ok, title).toBe(false);
      if (result.ok) continue;
      expect(result.settings).toEqual(emptyProjectSettings());
      expect(result.message).toContain(path);
      expect(result.message).toContain(detail);
    }
  });

  test("the JSON Schema beside the reader names the queues, agents and places", async () => {
    const path = fileURLToPath(new URL("../../src/tasks/project.schema.json", import.meta.url));
    const projectsPath = fileURLToPath(new URL("../../src/projects/project.schema.json", import.meta.url));
    const schema = JSON.parse(await readFile(path, "utf8")) as {
      properties?: {
        defaultQueue?: { minLength?: number; default?: string };
        queues?: {
          minProperties?: number;
          additionalProperties?: {
            properties?: Record<string, { minimum?: number; default?: number }>;
          };
        };
      };
      required?: readonly string[];
    };
    expect(schema.properties?.defaultQueue).toMatchObject({ minLength: 1, default: "default" });
    expect(schema.properties?.queues?.minProperties).toBe(1);
    const queue = schema.properties?.queues?.additionalProperties?.properties;
    expect(queue?.["agents"]).toBeDefined();
    expect(
      (queue?.["agents"] as { description?: string }).description,
    ).toContain("only once");
    expect(
      (queue?.["agents"] as { items?: { oneOf?: unknown[] } }).items?.oneOf,
    ).toHaveLength(2);
    expect(queue?.["places"]).toMatchObject({ minimum: 1, default: 1 });
    expect(schema.required).toContain("queues");
    expect(JSON.parse(await readFile(projectsPath, "utf8"))).toEqual(schema);
  });

  test("reads a queue agent entry with its allowed models and refuses malformed entries", async () => {
    const dir = await tempRoot();
    await mkdir(join(dir, ".operad"), { recursive: true });
    await writeFile(
      projectSettingsPath(dir),
      JSON.stringify({
        defaultQueue: "code",
        queues: {
          code: {
            agents: [{ agent: "claude", models: ["opus", "sonnet"] }, "pi"],
            places: 2,
          },
        },
      }),
    );
    const read = await readProjectSettings(dir);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.settings.queues["code"]).toEqual({
      agents: [{ agent: "claude", models: ["opus", "sonnet"] }, "pi"],
      places: 2,
    });

    const bad: readonly [string, unknown][] = [
      ["empty models", { agent: "claude", models: [] }],
      ["missing agent", { models: ["sonnet"] }],
      ["unknown key", { agent: "claude", models: ["sonnet"], extra: 1 }],
      ["duplicate model", { agent: "claude", models: ["sonnet", "sonnet"] }],
      ["duplicate agent", ["claude", { agent: "claude", models: ["sonnet"] }]],
      [
        "duplicate object agent",
        [
          { agent: "claude", models: ["opus"] },
          { agent: "claude", models: ["sonnet"] },
        ],
      ],
    ];
    for (const [title, agents] of bad) {
      const root = await tempRoot();
      await mkdir(join(root, ".operad"), { recursive: true });
      await writeFile(
        projectSettingsPath(root),
        JSON.stringify({ queues: { default: { agents: Array.isArray(agents) ? agents : [agents], places: 1 } } }),
      );
      const result = await readProjectSettings(root);
      expect(result.ok, title).toBe(false);
    }
  });

  test("a task without a queue uses the project's default queue, and an unknown queue is refused", async () => {
    const { tasks, store } = await setup({
      projectSettings: projectSettings({
        defaultQueue: "code",
        queues: {
          code: { agents: ["claude"], places: 1 },
          other: { agents: ["pi"], places: 1 },
        },
      }),
    });
    try {
      const task = tasks.open({
        id: "a",
        owner: PROJECT,
        opener: OPENER,
        message: "do a",
        rules: {},
      });
      expect(task.rules.queue).toBe("code");
      expect(() => openTask(tasks, "b", { queue: "ghost" })).toThrow(TaskRuleError);
      expect(() => openTask(tasks, "c", { queue: "ghost" })).toThrow(
        'queue "ghost" is not in the project settings',
      );
    } finally {
      store.close();
    }
  });
});

describe("queue places, order and agents", () => {
  test("starts when dependencies are done, the start time came, and a place and agent are free", async () => {
    const { tasks, store, now } = await setup({
      projectSettings: projectSettings(),
      agents: agentSettings(),
    });
    try {
      openTask(tasks, "dep");
      openTask(tasks, "after", { after: ["dep"] });
      openTask(tasks, "later", { start: { kind: "at", at: 5_000 } });
      openTask(tasks, "ready", { start: { kind: "at", at: 1_000 } });

      const waiting = tasks.tick();
      const started = waiting.started.map((task) => task.id).sort();
      expect(started).toEqual(["dep", "ready"]);
      expect(waiting.opened).toEqual([]);

      expect(tasks.get("after")?.reason).toBe("waiting for tasks: dep");
      expect(tasks.get("later")?.reason).toBe("starts at 5000");
      expect(tasks.get("after")?.reason?.includes("\n")).toBe(false);
      expect(tasks.get("later")?.reason?.includes("\n")).toBe(false);
      expect(() => tasks.start("after")).toThrow(TaskStartRefusedError);

      finishToDone(tasks, "dep");
      finishToDone(tasks, "ready");
      now.value = 5_000;
      const next = tasks.tick();
      expect(next.started.map((task) => task.id).sort()).toEqual(["after", "later"]);
    } finally {
      store.close();
    }
  });

  test("a queue gives places in its task order, move to front puts a task first, and pending holds no place", async () => {
    const { tasks, store } = await setup({
      projectSettings: projectSettings({ defaultQueue: "one" }),
      agents: agentSettings({ pi: { sessions: 1 } }),
    });
    try {
      openTask(tasks, "a", { queue: "one", doneBy: "accept" });
      openTask(tasks, "b", { queue: "one" });
      openTask(tasks, "c", { queue: "one" });

      expect(tasks.startNext("one")?.id).toBe("a");
      expect(tasks.queuePlacesUsed("one")).toBe(1);
      expect(tasks.canStart("b")).toEqual({
        ok: false,
        reason: 'queue "one" is full',
        blockedBy: "queue",
      });

      tasks.moveToFront("c");
      expect(tasks.get("c")?.reason?.includes("\n")).toBe(false);

      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      expect(tasks.queuePlacesUsed("one")).toBe(0);

      expect(tasks.startNext("one")?.id).toBe("c");
      expect(tasks.queuePlacesUsed("one")).toBe(1);

      const replied = tasks.reply("a", "again");
      expect(replied.state).toBe("queued");
      expect(replied.reason).toBe('waiting for a place in queue "one"');
      expect(tasks.queuePlacesUsed("one")).toBe(1);
      expect(() => tasks.start("a")).toThrow(TaskStartRefusedError);

      tasks.finishWork("c");
      tasks.checkPassed("c");
      tasks.completeMerge("c");
      expect(tasks.startNext("one")?.id).toBe("a");
      tasks.close("a");
      expect(tasks.startNext("one")?.id).toBe("b");
      expect(tasks.queuePlacesUsed("one")).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a queue tries its agents in order and skips a full agent; pending gives the agent place back", async () => {
    const { tasks, store } = await setup({
      projectSettings: projectSettings({
        defaultQueue: "default",
        queues: {
          default: { agents: ["claude", "pi"], places: 3 },
          one: { agents: ["pi"], places: 1 },
        },
      }),
      agents: agentSettings({ claude: { sessions: 1 }, pi: { sessions: 1 } }),
    });
    try {
      openTask(tasks, "a", { doneBy: "accept" });
      openTask(tasks, "b");
      openTask(tasks, "c");

      const first = tasks.tick();
      expect(first.started.map((task) => [task.id, task.agent])).toEqual([
        ["a", "claude"],
        ["b", "pi"],
      ]);
      const blocked = tasks.canStart("c");
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.blockedBy).toBe("agent");
        expect(blocked.reason).toContain('queue "default"');
        expect(blocked.reason).toContain("claude");
        expect(blocked.reason.includes("\n")).toBe(false);
      }
      expect(() => tasks.start("c")).toThrow(TaskStartRefusedError);
      expect(tasks.get("c")?.reason).toBe(blocked.ok ? "" : blocked.reason);

      tasks.finishWork("a");
      expect(tasks.checkPassed("a").state).toBe("pending");
      expect(tasks.get("a")?.agent).toBeUndefined();
      const afterPending = tasks.tick();
      expect(afterPending.started.map((task) => [task.id, task.agent])).toEqual([
        ["c", "claude"],
      ]);
    } finally {
      store.close();
    }
  });

  test("a task naming a model waits for the busy agent that lists it, not a free agent that does not", async () => {
    const settings: ProjectSettings = {
      defaultQueue: "default",
      queues: {
        default: {
          agents: [
            { agent: "claude", models: ["claude-model"] },
            { agent: "fake", models: ["fake-model"] },
          ],
          places: 2,
        },
      },
    };
    const { tasks, store } = await setup({
      projectSettings: settings,
      agents: agentSettings({ claude: { sessions: 1 }, fake: { sessions: 1 } }),
    });
    try {
      openTask(tasks, "busy");
      const first = tasks.tick().started;
      expect(first.map((task) => [task.id, task.agent, task.agentModel])).toEqual([
        ["busy", "claude", "claude-model"],
      ]);
      tasks.open({
        id: "waiting",
        owner: PROJECT,
        opener: OPENER,
        message: "do waiting",
        model: "claude-model",
        rules: { queue: "default", checks: ["check"], doneBy: "checks" },
      });
      const decision = tasks.canStart("waiting");
      expect(decision.ok).toBe(false);
      if (!decision.ok) {
        expect(decision.blockedBy).toBe("agent");
        expect(decision.reason).toContain('queue "default"');
        expect(decision.reason).toContain("claude");
        expect(decision.reason).not.toContain("fake");
        expect(decision.reason.includes("\n")).toBe(false);
      }
      expect(tasks.tick().started).toEqual([]);
      expect(tasks.get("waiting")?.state).toBe("queued");
      expect(tasks.get("waiting")?.agent).toBeUndefined();
      expect(tasks.get("waiting")?.reason).toContain("claude");

      tasks.close("busy");
      const next = tasks.tick().started;
      expect(next.map((task) => [task.id, task.agent, task.agentModel])).toEqual([
        ["waiting", "claude", "claude-model"],
      ]);
    } finally {
      store.close();
    }
  });

  test("a task whose named model no agent in its queue lists waits with the reason", async () => {
    const { tasks, store } = await setup({
      projectSettings: {
        defaultQueue: "default",
        queues: {
          default: {
            agents: [{ agent: "claude", models: ["old-model"] }],
            places: 1,
          },
        },
      },
      agents: agentSettings({ claude: { sessions: 1 } }),
    });
    try {
      tasks.open({
        id: "waiting",
        owner: PROJECT,
        opener: OPENER,
        message: "do waiting",
        model: "old-model",
        rules: { queue: "default", checks: ["check"], doneBy: "checks" },
      });
      tasks.setProjectSettings("p1", {
        defaultQueue: "default",
        queues: {
          default: {
            agents: [
              { agent: "claude", models: ["new-model"] },
              { agent: "fake", models: ["other-model"] },
            ],
            places: 2,
          },
        },
      });
      expect(tasks.canStart("waiting")).toEqual({
        ok: false,
        reason:
          'no agent in queue "default" allows model "old-model"; allowed models: new-model, other-model',
        blockedBy: "agent",
      });
      expect(() => tasks.start("waiting")).toThrow(TaskStartRefusedError);
      expect(tasks.get("waiting")?.state).toBe("queued");
    } finally {
      store.close();
    }
  });

  test("a shared agent limiter caps sessions across task services and releases them when done", async () => {
    const limiter = new AgentLimiter({
      settings: agentSettings({ claude: { sessions: 1 } }),
    });
    const settings: ProjectSettings = {
      defaultQueue: "claude",
      queues: { claude: { agents: ["claude"], places: 1 } },
    };
    const one = await setup({ projectSettings: settings, agentLimiter: limiter });
    const twoTasks = openTasks({
      store: one.store,
      clock: () => one.now.value,
      newId: (() => {
        let next = 10;
        return () => `u${next++}`;
      })(),
      projectSettings: settings,
      agentLimiter: limiter,
    });
    try {
      openTask(one.tasks, "a", { queue: "claude" });
      twoTasks.open({
        id: "b",
        owner: { type: "project", id: "p2" },
        opener: OPENER,
        message: "do b",
        rules: { queue: "claude", checks: ["check"], doneBy: "checks" },
      });
      expect(one.tasks.tick().started.map((task) => task.id)).toEqual(["a"]);
      expect(limiter.used("claude")).toBe(1);
      expect(twoTasks.tick().started).toEqual([]);
      finishToDone(one.tasks, "a");
      expect(limiter.used("claude")).toBe(0);
      expect(twoTasks.tick().started.map((task) => task.id)).toEqual(["b"]);
      expect(limiter.used("claude")).toBe(1);
      twoTasks.close("b");
      expect(limiter.used("claude")).toBe(0);
    } finally {
      one.store.close();
    }
  });
});

describe("the agent of a task", () => {
  const settings = (): ProjectSettings =>
    projectSettings({
      queues: {
        default: {
          agents: [
            { agent: "claude", models: ["opus"] },
            { agent: "pi", models: ["flash"] },
          ],
          places: 2,
        },
      },
    });

  test("is the first in line before a run, then the one that takes it, and stays after the place is given up", async () => {
    const path = join(await tempRoot(), "agent-of.sqlite");
    const options = { clock: () => 1_000, projectSettings: settings(), agentsSettings: agentSettings() };
    let next = 1;
    const tasks = openTasks({ store: openStore({ path }), newId: () => `t${next++}`, ...options });
    openTask(tasks, "first");
    const second = openTask(tasks, "second");
    expect(tasks.agentOf(second)).toBe("claude");

    tasks.start("first");
    tasks.start("second");
    expect(tasks.get("second")?.agent).toBe("pi");
    const left = tasks.agentLinkFinished("second", "failed", undefined, "stopped");
    expect(left.agent).toBeUndefined();
    expect([tasks.agentOf(left), tasks.modelOf(left)]).toEqual(["pi", "flash"]);

    const again = openTasks({ store: openStore({ path }), newId: () => "unused", ...options });
    const read = again.get("second");
    if (read === undefined) throw new Error("the task is gone");
    expect([again.agentOf(read), again.modelOf(read)]).toEqual(["pi", "flash"]);
  });

  test("goes out in the task's summary; a bot's task with no queue has the bot's agent", async () => {
    const { tasks } = await setup({ projectSettings: settings(), agentsSettings: agentSettings() });
    expect(taskSummary(tasks, openTask(tasks, "a"), undefined)).toMatchObject({ agent: "claude", model: "opus" });

    const bare = await setup();
    const botTask = bare.tasks.open({
      id: "b",
      owner: { type: "bot", id: "research" },
      opener: OPENER,
      message: "do b",
      rules: { queue: "default", checks: [], doneBy: "accept" },
    });
    const bots = { list: () => [], find: (id: string) => (id === "research" ? { agent: "grok" } : undefined) };
    expect(taskSummary(bare.tasks, botTask, bots as unknown as ResourcesOptions["bots"])).toMatchObject({ agent: "grok" });
    expect("agent" in (taskSummary(bare.tasks, botTask, undefined) as object)).toBe(false);
  });
});
