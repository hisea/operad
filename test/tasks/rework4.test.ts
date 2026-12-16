import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentLimiter,
  AgentSessions,
  FakeAdapter,
  openStore,
  openTasks,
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
  const path = join(await tempRoot(), "rework4.sqlite");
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
  for (let index = 0; index < 30; index += 1) await Promise.resolve();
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

describe("rework 4 findings", () => {
  test("a stop asked while the session is still being created stops it once it starts", async () => {
    const settings = agentSettings({ claude: 1 });
    const limiter = new AgentLimiter({ settings });
    const queue = queueSettings({ claude: { agents: ["claude"], places: 1 } });
    const { tasks, store } = await setup({ projectSettings: queue, agentLimiter: limiter });
    try {
      openTask(tasks, "a", { queue: "claude" });
      expect(tasks.tick().started.map((task) => task.id)).toEqual(["a"]);
      const place = tasks.agentPlace("a");
      if (place === undefined) throw new Error("no place");

      const base = new FakeAdapter("claude");
      let releaseStart: (() => void) | undefined;
      const adapter: AgentAdapter = {
        name: "claude",
        start: (request) => {
          const made = base.start(request);
          return new Promise<AgentSession>((resolve) => {
            void made.then((session) => {
              releaseStart = () => resolve(session);
            });
          });
        },
        resume: () => Promise.reject(new Error("not used")),
      };
      const sessions = new AgentSessions({ settings, limiter });
      const starting = sessions.start(
        adapter,
        { cwd: "/work", prompt: "do a", access: { level: "edits" } },
        { place },
      );
      await settle();
      expect(releaseStart).toBeDefined();
      expect(limiter.used("claude")).toBe(1);

      tasks.close("a");
      await settle();
      expect(limiter.used("claude")).toBe(1);
      const fake = base.lastSession;
      if (fake === undefined) throw new Error("no fake");
      expect(fake.stopCalls).toBe(0);

      releaseStart?.();
      const session = await starting;
      if (session === undefined) throw new Error("no session");
      const events = collect(session);
      await events.done;
      expect(fake.stopCalls).toBe(1);
      expect(fake.stopped).toBe(true);
      expect(limiter.used("claude")).toBe(0);
      expect(tasks.get("a")?.state).toBe("closed");
    } finally {
      store.close();
    }
  });

  test("a rule change that leaves the work unaffected keeps the working session", async () => {
    const settings = agentSettings({ claude: 1 });
    const limiter = new AgentLimiter({ settings });
    const queue = queueSettings({ claude: { agents: ["claude"], places: 1 } });
    const { tasks, store } = await setup({ projectSettings: queue, agentLimiter: limiter });
    try {
      openTask(tasks, "a", { queue: "claude" });
      expect(tasks.tick().started.map((task) => task.id)).toEqual(["a"]);
      const place = tasks.agentPlace("a");
      if (place === undefined) throw new Error("no place");
      const control = delayedStopAdapter("claude");
      const sessions = new AgentSessions({ settings, limiter });
      const session = await sessions.start(
        control.adapter,
        { cwd: "/work", prompt: "do a", access: { level: "edits" } },
        { place },
      );
      if (session === undefined) throw new Error("no session");
      const events = collect(session);
      const fake = control.fake();
      if (fake === undefined) throw new Error("no fake");
      const step = tasks.get("a")?.step;

      tasks.updateRules("a", { openerAuthorised: true });
      tasks.updateRules("a", { doneBy: "accept" });
      tasks.updateRules("a", { start: { kind: "at", at: 5_000 } });
      tasks.updateRules("a", { checks: ["check"] });
      await settle();
      expect(control.stops()).toBe(0);
      expect(fake.running).toBe(true);
      expect(limiter.used("claude")).toBe(1);
      expect(tasks.get("a")?.state).toBe("working");
      expect(tasks.get("a")?.step).toBe(step);

      tasks.updateRules("a", { checks: ["different check"] });
      await settle();
      expect(control.stops()).toBe(1);
      expect(limiter.used("claude")).toBe(1);
      fake.end("cancelled");
      await events.done;
      await settle();
      expect(limiter.used("claude")).toBe(0);
      expect(tasks.get("a")?.state).toBe("working");
    } finally {
      store.close();
    }
  });

  test("an instruction starting with skipped is kept while repeat notes are left out", async () => {
    const { tasks, store, now } = await setup({
      projectSettings: queueSettings({ q: { agents: ["fake"], places: 100 } }),
      agents: agentSettings({ fake: 100 }),
    });
    try {
      tasks.open({
        id: "report",
        owner: PROJECT,
        opener: OPENER,
        message: "skipped first instruction",
        rules: {
          queue: "q",
          checks: ["check"],
          doneBy: "checks",
          start: { kind: "repeat", everyMs: 1_000, from: 1_000 },
        },
      });
      tasks.confirm("report");
      tasks.reply("report", "skipped tests must be listed too");
      const first = tasks.tick().opened[0];
      if (first === undefined) throw new Error("no first run");
      expect(first.messages.map((message) => message.text)).toEqual([
        "skipped first instruction",
        "skipped tests must be listed too",
      ]);

      now.value = 2_000;
      tasks.tick();
      const template = tasks.get("report");
      expect(template?.messages.at(-1)?.text).toBe("skipped 1 times, next at 3000");
      expect(template?.messages.at(-1)?.note).toBe(true);

      tasks.finishWork(first.id);
      tasks.checkPassed(first.id);
      tasks.completeMerge(first.id);
      now.value = 3_000;
      const second = tasks.tick().opened[0];
      if (second === undefined) throw new Error("no second run");
      expect(second.messages.map((message) => message.text)).toEqual([
        "skipped first instruction",
        "skipped tests must be listed too",
      ]);
    } finally {
      store.close();
    }
  });
});
