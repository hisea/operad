import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  TaskRuleError,
  TaskStartRefusedError,
  defaultProjectSettings,
  openStore,
  openTasks,
  projectSettingsPath,
  readProjectSettings,
  type AgentState,
  type AgentsSettings,
  type CheckWaitHooks,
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

function agentSettings(names: readonly string[] = ["claude", "pi"]): AgentsSettings {
  return { agents: Object.fromEntries(names.map((name) => [name, { wallTimeSecs: 100, stallSecs: 10 }])) };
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
      settings: defaultProjectSettings(),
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
      expect(result.settings).toEqual(defaultProjectSettings());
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
      agents: agentSettings(["pi"]),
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

  test("a queue gives every task its first agent, however many that agent runs, and passes over one that is not here", async () => {
    const here = new Set(["claude", "pi"]);
    const { tasks, store } = await setup({
      projectSettings: projectSettings({ queues: { default: { agents: ["claude", "pi"], places: 3 } } }),
      agents: agentSettings(),
      installed: (agent) => here.has(agent),
    });
    try {
      for (const id of ["a", "b", "c", "d", "e"]) openTask(tasks, id);
      expect(tasks.tick().started.map((task) => [task.id, task.agent])).toEqual([["a", "claude"], ["b", "claude"], ["c", "claude"]]);
      expect(tasks.canStart("d")).toEqual({ ok: false, reason: 'queue "default" is full', blockedBy: "queue" });
      here.delete("claude");
      tasks.close("a");
      expect(tasks.tick().started.map((task) => [task.id, task.agent])).toEqual([["d", "pi"]]);
      // With none of them here the first is taken, and its round says why it cannot run.
      here.clear();
      tasks.close("b");
      expect(tasks.tick().started.map((task) => [task.id, task.agent])).toEqual([["e", "claude"]]);
    } finally {
      store.close();
    }
  });

  const ALL_LEFT = { claude: "not-installed", pi: "needs-login", codex: "not-installed", grok: "not-installed", agy: "not-installed" } as const;
  test.each([
    { name: "one not installed and one not logged in are passed over", states: { ...ALL_LEFT, codex: "logged-in" }, agent: "codex" },
    { name: "one whose login cannot be told is taken", states: { ...ALL_LEFT, claude: "unknown" }, agent: "claude" },
    { name: "one still being asked is waited for", states: { ...ALL_LEFT, claude: "checking", codex: "logged-in" }, agent: undefined },
    { name: "with none installed and logged in no task starts", states: ALL_LEFT, agent: undefined },
  ] as const)("in the default queue of a home without agents.json $name", async ({ states, agent }) => {
    const now: Record<string, AgentState> = { ...states };
    const { tasks, store } = await setup({
      projectSettings: { p1: defaultProjectSettings() },
      agents: { agents: {}, noFile: true },
      agentState: (name) => now[name] ?? "unknown",
    });
    try {
      const task = openTask(tasks, "a");
      expect(tasks.tick().started.map((started) => started.agent)).toEqual(agent === undefined ? [] : [agent]);
      if (agent !== undefined) return;
      expect(tasks.get(task.id)?.reason).toBe('queue "default" has no agents');
      // Installed or logged in later, it takes the task.
      now.claude = "logged-in";
      expect(tasks.tick().started.map((started) => started.agent)).toEqual(["claude"]);
    } finally {
      store.close();
    }
  });

  test.each([
    { name: "a home with agents.json", agents: { agents: {} }, project: defaultProjectSettings(), first: "claude", agent: "pi" },
    {
      name: "a queue the project's file names",
      agents: { agents: {}, noFile: true } as const,
      project: projectSettings({ queues: { default: { agents: ["codex", "pi"], places: 1 } } }),
      first: "codex",
      agent: "pi",
    },
  ])("no agent is passed over for its login in $name", async ({ agents, project, first, agent }) => {
    // The first in line has no program here: a waiting task still names it, and the one that is here takes it.
    const { tasks, store } = await setup({ projectSettings: { p1: project }, agents, agentState: () => "needs-login", installed: (name) => name !== first });
    try {
      expect(tasks.agentOf(openTask(tasks, "a"))).toBe(first);
      expect(tasks.tick().started.map((started) => started.agent)).toEqual([agent]);
    } finally {
      store.close();
    }
  });

  test("a task naming a model starts on the agent that lists it, though that agent works already", async () => {
    const { tasks, store } = await setup({
      projectSettings: {
        defaultQueue: "default",
        queues: {
          default: {
            agents: [
              { agent: "claude", models: ["claude-model"] },
              { agent: "fake", models: ["fake-model"] },
            ],
            places: 3,
          },
        },
      },
      agents: agentSettings(["claude", "fake"]),
    });
    try {
      openTask(tasks, "first");
      for (const [id, model] of [["second", "claude-model"], ["third", "fake-model"]] as const) {
        tasks.open({ id, owner: PROJECT, opener: OPENER, message: id, model, rules: { queue: "default", checks: ["check"], doneBy: "checks" } });
      }
      expect(tasks.tick().started.map((task) => [task.id, task.agent, task.agentModel])).toEqual([
        ["first", "claude", "claude-model"],
        ["second", "claude", "claude-model"],
        ["third", "fake", "fake-model"],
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
      agents: agentSettings(["claude"]),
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

  test("after a restart every working task holds its claim again, more of one agent than a queue once allowed, and nothing else starts", async () => {
    const options = {
      projectSettings: projectSettings({ queues: { default: { agents: ["claude"], places: 3 } } }),
      agents: agentSettings(["claude"]),
    };
    const { tasks, store, now } = await setup(options);
    try {
      for (const id of ["a", "b", "c", "d"]) openTask(tasks, id);
      tasks.tick();
      const again = openTasks({ store, clock: () => now.value, ...options });
      expect(["a", "b", "c", "d"].map((id) => again.sessionClaim(id)?.agent)).toEqual(["claude", "claude", "claude", undefined]);
      expect(again.tick().started).toEqual([]);
      const claim = again.sessionClaim("a");
      again.close("a");
      expect(claim?.held).toBe(false);
      expect(again.tick().started.map((task) => task.id)).toEqual(["d"]);
    } finally {
      store.close();
    }
  });
});

test("a queue of a worker node passes over no agent for a program this computer lacks: that is the node's to say", async () => {
  const agents = [{ agent: "claude" }, { agent: "pi" }];
  const projectSettingsWithNode = projectSettings({ queues: { default: { agents, places: 1, workerNode: "linux" } } });
  const { tasks } = await setup({ projectSettings: projectSettingsWithNode, agents: agentSettings(), installed: (agent: string) => agent === "pi" });
  openTask(tasks, "a");
  tasks.start("a");
  expect(tasks.get("a")?.agent).toBe("claude");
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
    const missing = new Set<string>();
    const installed = (agent: string): boolean => !missing.has(agent);
    const options = { clock: () => 1_000, projectSettings: settings(), agents: agentSettings(), installed };
    let next = 1;
    const tasks = openTasks({ store: openStore({ path }), newId: () => `t${next++}`, ...options });
    openTask(tasks, "first");
    const second = openTask(tasks, "second");
    expect(tasks.agentOf(second)).toBe("claude");

    tasks.start("first");
    missing.add("claude");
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

  test("the summary says a working task's step waits, and no longer once it goes on", async () => {
    const { tasks } = await setup({ projectSettings: settings(), agents: agentSettings() });
    openTask(tasks, "a");
    tasks.startQueued();
    const task = tasks.get("a");
    if (task?.step === "prepare") tasks.finishPrepare("a", task.prepareRun);
    const summary = () => {
      const now = tasks.get("a");
      if (now === undefined) throw new Error("no task a");
      return taskSummary(tasks, now, undefined) as Record<string, unknown>;
    };
    expect(summary()).toMatchObject({ state: "working", step: "work" });
    expect("stepWaits" in summary()).toBe(false);
    tasks.workWaits("a", 'worker node "linux" does not answer');
    expect(summary()).toMatchObject({ state: "working", step: "work", stepWaits: true });
    tasks.workWaits("a", undefined);
    expect("stepWaits" in summary()).toBe(false);
  });

  test.each([
    ["check", 'queue "default" is full', true],
    ["check", 'worker node "linux" does not answer', true],
    ["merge", 'queue "default" is full', true],
    ["merge", 'worker node "linux" does not answer', true],
    // A note of why the check is run again, not something it waits for.
    ["check", "checks changed, run again", false],
  ] as const)("the summary says whether a working %s that says %s waits, and not once it starts", async (step, reason, waits) => {
    // The run stays under way, so that the test says when it waits and when it starts.
    let hooks: CheckWaitHooks | undefined;
    const ended = Promise.withResolvers<{ readonly passed: true } & { readonly ok: true }>();
    const run = (wait: CheckWaitHooks | undefined) => {
      hooks = wait;
      return ended.promise;
    };
    const { tasks } = await setup({
      projectSettings: settings(),
      agents: agentSettings(),
      checks: { run: (_task, _signal, wait) => run(wait) },
      merge: { merge: (_task, _signal, _commit, wait) => run(wait) },
    });
    openTask(tasks, "a");
    tasks.startQueued();
    const task = tasks.get("a");
    if (task?.step === "prepare") tasks.finishPrepare("a", task.prepareRun);
    tasks.finishWork("a");
    if (step === "merge") tasks.checkPassed("a");
    const summary = () => {
      const now = tasks.get("a");
      if (now === undefined) throw new Error("no task a");
      return taskSummary(tasks, now, undefined) as Record<string, unknown>;
    };
    const running = step === "check" ? tasks.runChecks("a") : tasks.runMerge("a");

    expect(summary()).toMatchObject({ state: "working", step });
    expect("stepWaits" in summary()).toBe(false);
    hooks?.onWait?.(reason);
    expect(summary()).toMatchObject({ state: "working", step });
    expect(tasks.get("a")?.reason).toBe(reason);
    expect(summary().stepWaits).toBe(waits ? true : undefined);
    hooks?.onStart?.();
    expect("stepWaits" in summary()).toBe(false);

    ended.resolve({ passed: true, ok: true });
    await running;
  });

  test("goes out in the task's summary; a bot's task with no queue has the bot's agent", async () => {
    const { tasks } = await setup({ projectSettings: settings(), agents: agentSettings() });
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
