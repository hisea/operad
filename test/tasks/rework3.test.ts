import { afterAll, describe, expect, test } from "bun:test";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SessionClaimTakenError,
  AgentSessions,
  DEFAULT_AGENT_NAMES,
  FakeAdapter,
  TaskRuleError,
  TaskStartRefusedError,
  defaultProjectSettings,
  openStore,
  openTasks,
  readProjectSettings,
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type AgentsSettings,
  type ProjectSettings,
  type Task,
  type Tasks,
  type TasksOptions,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;

function queueSettings(queues: Record<string, { agents: string[]; places: number }>): ProjectSettings {
  return { defaultQueue: Object.keys(queues)[0] ?? "default", queues };
}

function agentSettings(sessions: Record<string, number>): AgentsSettings {
  return {
    agents: Object.fromEntries(
      Object.entries(sessions).map(([name, count]) => [
        name,
        { sessions: count, wallTimeSecs: 10000, stallSecs: 1000 },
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
  const path = join(await tempRoot(), "rework3.sqlite");
  const store = openStore({ path });
  const now = { value: 1_000 };
  let next = 1;
  const tasks = openTasks({
    store,
    clock: () => now.value,
    newId: () => `t${next++}`,
    projectSettings: queueSettings({ default: { agents: ["fake"], places: 100 } }),
    agents: agentSettings({ fake: 100 }),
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

function collect(session: { events: AsyncIterable<AgentEvent> }): {
  readonly seen: AgentEvent[];
  readonly done: Promise<void>;
} {
  const seen: AgentEvent[] = [];
  const done = (async () => {
    for await (const event of session.events) seen.push(event);
  })();
  return { seen, done };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}

function delayedStopAdapter(name: string): {
  readonly adapter: AgentAdapter;
  readonly stops: () => number;
  readonly fake: () => FakeAdapter["sessions"][number] | undefined;
} {
  const base = new FakeAdapter(name);
  let stops = 0;
  const adapter: AgentAdapter = {
    name,
    start: async (request) => {
      const session = await base.start(request);
      return {
        events: session.events,
        sendMessage: (text) => session.sendMessage(text),
        answerQuestion: (questionId, answer) => session.answerQuestion(questionId, answer),
        stop: () => {
          stops += 1;
          return Promise.resolve();
        },
      };
    },
    resume: () => Promise.reject(new Error("not used")),
  };
  return { adapter, stops: () => stops, fake: () => base.lastSession };
}

describe("rework 3: owned claims, template reasons and defaults", () => {
  test("a task's claim handed to a session cannot be used by a second start", async () => {
    const settings = agentSettings({ claude: 1 });
    const queue = queueSettings({ claude: { agents: ["claude"], places: 1 } });
    const { tasks, store } = await setup({
      projectSettings: queue,
    });
    try {
      openTask(tasks, "a", { queue: "claude" });
      expect(tasks.tick().started.map((task) => task.id)).toEqual(["a"]);
      const claim = tasks.sessionClaim("a");
      expect(claim).toBeDefined();
      if (claim === undefined) return;

      const firstAdapter = new FakeAdapter("claude");
      const sessions = new AgentSessions({ settings });
      const session = await sessions.start(
        firstAdapter,
        { cwd: "/work", prompt: "do a", access: { level: "edits" } },
        { claim },
      );
      if (session === undefined) throw new Error("no session");
      const events = collect(session);

      const secondAdapter = new FakeAdapter("claude");
      await expect(
        sessions.start(
          secondAdapter,
          { cwd: "/work", prompt: "do a again", access: { level: "edits" } },
          { claim },
        ),
      ).rejects.toThrow(SessionClaimTakenError);
      expect(secondAdapter.starts).toHaveLength(0);
      expect(claim.held).toBe(true);

      const fake = firstAdapter.lastSession;
      if (fake === undefined) throw new Error("no first fake");
      fake.end("done");
      await events.done;
    } finally {
      store.close();
    }
  });

  test("closing a working task stops its session, whose claim is held until it ends", async () => {
    const settings = agentSettings({ claude: 1 });
    const queue = queueSettings({ claude: { agents: ["claude"], places: 2 } });
    const { tasks, store } = await setup({
      projectSettings: queue,
    });
    try {
      openTask(tasks, "a", { queue: "claude" });
      openTask(tasks, "b", { queue: "claude" });
      const started = tasks.tick();
      expect(started.started.map((task) => task.id)).toEqual(["a", "b"]);

      const claim = tasks.sessionClaim("a");
      if (claim === undefined) throw new Error("a has no claim");
      const control = delayedStopAdapter("claude");
      const sessions = new AgentSessions({ settings });
      const session = await sessions.start(
        control.adapter,
        { cwd: "/work", prompt: "do a", access: { level: "edits" } },
        { claim },
      );
      if (session === undefined) throw new Error("no session");
      const events = collect(session);
      const fake = control.fake();
      if (fake === undefined) throw new Error("no fake");
      expect(claim.held).toBe(true);

      tasks.close("a");
      await settle();
      expect(control.stops()).toBe(1);
      expect(claim.held).toBe(true);

      fake.end("cancelled");
      await events.done;
      await settle();
      expect(claim.held).toBe(false);
      expect(tasks.get("b")?.state).toBe("working");
    } finally {
      store.close();
    }
  });

  test("reply and rule change on a working task ask its session to stop and keep the place until end", async () => {
    for (const change of ["reply", "rules"] as const) {
      const settings = agentSettings({ claude: 1 });
      const queue = queueSettings({ claude: { agents: ["claude"], places: 1 } });
      const { tasks, store, now } = await setup({
        projectSettings: queue,
      });
      try {
        openTask(tasks, "a", { queue: "claude" });
        expect(tasks.tick().started.map((task) => task.id)).toEqual(["a"]);
        const claim = tasks.sessionClaim("a");
        if (claim === undefined) throw new Error("no claim");
        const control = delayedStopAdapter("claude");
        const sessions = new AgentSessions({ settings });
        const session = await sessions.start(
          control.adapter,
          { cwd: "/work", prompt: "do a", access: { level: "edits" } },
          { claim },
        );
        if (session === undefined) throw new Error("no session");
        const events = collect(session);
        const fake = control.fake();
        if (fake === undefined) throw new Error("no fake");

        if (change === "reply") {
          tasks.reply("a", "change it");
        } else {
          now.value = 2_000;
          tasks.updateRules("a", { checks: ["other check"] });
        }
        await settle();
        expect(control.stops()).toBe(1);
        expect(claim.held).toBe(true);
        fake.end("cancelled");
        await events.done;
        await settle();
        expect(claim.held).toBe(false);
      } finally {
        store.close();
      }
    }
  });

  test("a repeating template's reason is recomputed on tick and confirm, and skip notes are counted per tick", async () => {
    const { tasks, store, now } = await setup({
      projectSettings: queueSettings({ q: { agents: ["fake"], places: 100 } }),
      agents: agentSettings({ fake: 100 }),
    });
    try {
      now.value = 100;
      openTask(tasks, "report", {
        queue: "q",
        start: { kind: "repeat", everyMs: 1_000, from: 500 },
      });
      now.value = 600;
      tasks.tick();
      expect(tasks.get("report")?.reason).toBe("waiting for confirmation");

      now.value = 100;
      const confirmed = tasks.confirm("report");
      expect(confirmed.reason).toBe("next at 500");

      now.value = 500;
      const first = tasks.tick();
      expect(first.opened).toHaveLength(1);
      expect(tasks.get("report")?.reason).toBe("next at 1500");
      expect(tasks.get("report")?.reason).not.toContain("waiting for a place");

      now.value = 1_500;
      const skipOne = tasks.tick();
      expect(skipOne.skipped).toHaveLength(1);
      expect(skipOne.skipped[0]?.count).toBe(1);
      expect(tasks.get("report")?.reason).toBe("skipped 1 times, next at 2500");
      const notesAfterOne = tasks
        .get("report")
        ?.messages.filter((message) => message.text.startsWith("skipped "));
      expect(notesAfterOne).toHaveLength(1);

      now.value = 3_500;
      const skipTwo = tasks.tick();
      expect(skipTwo.skipped).toHaveLength(1);
      expect(skipTwo.skipped[0]?.count).toBe(2);
      expect(skipTwo.lines).toHaveLength(1);
      expect(skipTwo.lines[0]).toBe("skipped 2 times, next at 4500");
      expect(tasks.get("report")?.reason).toBe("skipped 2 times, next at 4500");
      const notesAfterTwo = tasks
        .get("report")
        ?.messages.filter((message) => message.text.startsWith("skipped "));
      expect(notesAfterTwo).toHaveLength(2);

      const run = first.opened[0];
      if (run === undefined) throw new Error("no run");
      tasks.close(run.id);
      now.value = 4_500;
      tasks.tick();
      expect(tasks.get("report")?.reason).toBe("next at 5500");
    } finally {
      store.close();
    }
  });

  test("a repeating template with a waiting task updates its reason once that task is done", async () => {
    const { tasks, store, now } = await setup();
    try {
      openTask(tasks, "dep");
      openTask(tasks, "report", {
        after: ["dep"],
        start: { kind: "repeat", everyMs: 1_000, from: 2_000 },
      });
      tasks.confirm("report");
      expect(tasks.get("report")?.reason).toBe("waiting for tasks: dep");
      tasks.start("dep");
      finishToDone(tasks, "dep");
      now.value = 1_000;
      tasks.tick();
      expect(tasks.get("report")?.reason).toBe("next at 2000");
    } finally {
      store.close();
    }
  });

  test("open() does not accept internal seriesId or waived fields", async () => {
    const { tasks, store } = await setup();
    try {
      const base = {
        id: "a",
        owner: PROJECT,
        opener: OPENER,
        message: "do a",
        rules: { queue: "default", checks: ["check"], doneBy: "checks" as const },
      };
      expect(() =>
        tasks.open({ ...base, seriesId: "x" } as unknown as Parameters<Tasks["open"]>[0]),
      ).toThrow(TaskRuleError);
      expect(() =>
        tasks.open({ ...base, waived: true } as unknown as Parameters<Tasks["open"]>[0]),
      ).toThrow(TaskRuleError);
      expect(tasks.list()).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("a project without a settings file has a default queue using the home's default agents", async () => {
    const dir = await tempRoot();
    const read = await readProjectSettings(dir);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.settings.defaultQueue).toBe("default");
    expect(read.settings.queues["default"]).toEqual({
      agents: [...DEFAULT_AGENT_NAMES],
      places: 1,
    });
    expect(read.settings).toEqual(defaultProjectSettings());

    const path = join(await tempRoot(), "nosettings.sqlite");
    const store = openStore({ path });
    try {
      let next = 1;
      const tasks = openTasks({
        store,
        clock: () => 1_000,
        newId: () => `n${next++}`,
        agents: agentSettings({ claude: 1 }),
      });
      const task = tasks.open({
        id: "a",
        owner: PROJECT,
        opener: OPENER,
        message: "do a",
        rules: { checks: ["check"], doneBy: "checks" },
      });
      expect(task.rules.queue).toBe("default");
      const started = tasks.tick().started;
      expect(started.map((item) => [item.id, item.agent])).toEqual([["a", "claude"]]);
    } finally {
      store.close();
    }

    const customPath = join(await tempRoot(), "customhome.sqlite");
    const customStore = openStore({ path: customPath });
    try {
      let next = 1;
      const custom = openTasks({
        store: customStore,
        clock: () => 1_000,
        newId: () => `c${next++}`,
        projectSettings: read.settings,
        agents: agentSettings({ fake: 1 }),
      });
      custom.open({
        id: "a",
        owner: PROJECT,
        opener: OPENER,
        message: "do a",
        rules: { checks: ["check"], doneBy: "checks" },
      });
      expect(custom.tick().started.map((item) => [item.id, item.agent])).toEqual([["a", "fake"]]);
    } finally {
      customStore.close();
    }
  });

  test("there is one project settings schema and it names only canonical fields", async () => {
    const dir = fileURLToPath(new URL("../../src/tasks", import.meta.url));
    const schemas = (await readdir(dir)).filter((name) => name.endsWith(".schema.json")).sort();
    expect(schemas).toEqual(["project.schema.json"]);
    const parsed = JSON.parse(
      await readFile(join(dir, "project.schema.json"), "utf8"),
    ) as {
      properties?: {
        queues?: { additionalProperties?: { properties?: Record<string, unknown> } };
      };
    };
    const fields = Object.keys(
      parsed.properties?.queues?.additionalProperties?.properties ?? {},
    ).sort();
    expect(fields).toEqual(["agents", "places", "workerNode"]);
  });
});
