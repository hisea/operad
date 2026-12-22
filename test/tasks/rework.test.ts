import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AgentSessions,
  FakeAdapter,
  TaskStartRefusedError,
  defaultProjectSettings,
  openStore,
  openTasks,
  readProjectSettings,
  type AgentsSettings,
  type ProjectSettings,
  type Task,
  type Tasks,
  type TasksOptions,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const BOT = { type: "bot", id: "b1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;

function settings(queues: Record<string, { agents: string[]; places: number }>): ProjectSettings {
  return { defaultQueue: Object.keys(queues)[0] ?? "default", queues };
}

function agents(sessions: Record<string, number>): AgentsSettings {
  return {
    agents: Object.fromEntries(
      Object.entries(sessions).map(([name, count]) => [
        name,
        { sessions: count, wallTimeSecs: 100, stallSecs: 10 },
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
  const path = join(await tempRoot(), "rework.sqlite");
  const store = openStore({ path });
  const now = { value: 1_000 };
  let next = 1;
  const tasks = openTasks({
    store,
    clock: () => now.value,
    newId: () => `t${next++}`,
    projectSettings: settings({ default: { agents: ["fake"], places: 100 } }),
    agents: agents({ fake: 100 }),
    ...options,
  });
  return { tasks, store, now };
}

function openTask(
  tasks: Tasks,
  id: string,
  rules: Partial<Parameters<Tasks["open"]>[0]["rules"]> = {},
  owner: Parameters<Tasks["open"]>[0]["owner"] = PROJECT,
): Task {
  return tasks.open({
    id,
    owner,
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

describe("rework findings for queues and starting", () => {
  test("a repeating template cannot be started directly, confirmed or not", async () => {
    const { tasks, store } = await setup();
    try {
      openTask(tasks, "report", {
        start: { kind: "repeat", everyMs: 1_000, from: 1_000 },
      });
      expect(tasks.canStart("report")).toEqual({
        ok: false,
        reason: "waiting for confirmation",
        blockedBy: "start",
      });
      expect(() => tasks.start("report")).toThrow(TaskStartRefusedError);
      expect(tasks.get("report")?.state).toBe("queued");
      expect(tasks.get("report")?.confirmed).toBe(false);

      tasks.confirm("report");
      expect(tasks.canStart("report")).toEqual({
        ok: false,
        reason: "next at 1000",
        blockedBy: "start",
      });
      expect(() => tasks.start("report")).toThrow(TaskStartRefusedError);
      expect(tasks.get("report")?.state).toBe("queued");
      expect(tasks.get("report")?.confirmed).toBe(true);
    } finally {
      store.close();
    }
  });

  test("tick and startNext save why each blocked queued task cannot start, including tasks behind the first", async () => {
    const { tasks, store, now } = await setup({
      projectSettings: settings({
        q: { agents: ["fake"], places: 1 },
        other: { agents: ["fake"], places: 1 },
      }),
      agents: agents({ fake: 100 }),
    });
    try {
      openTask(tasks, "working", { queue: "q" });
      tasks.start("working");
      openTask(tasks, "blocked", { queue: "q" });
      openTask(tasks, "other", { queue: "other" });
      openTask(tasks, "behind", { queue: "q", after: ["other"] });
      openTask(tasks, "timed", { queue: "q", start: { kind: "at", at: 5_000 } });
      tasks.start("other");
      finishToDone(tasks, "other");
      expect(tasks.get("blocked")?.reason).toBe('waiting for a place in queue "q"');
      expect(tasks.get("behind")?.reason).toBe("waiting for tasks: other");
      expect(tasks.get("timed")?.reason).toBe("starts at 5000");

      expect(tasks.startNext("q")).toBeUndefined();
      expect(tasks.get("blocked")?.reason).toBe('queue "q" is full');
      expect(tasks.get("behind")?.reason).toBe('queue "q" is full');
      expect(tasks.get("timed")?.reason).toBe("starts at 5000");

      now.value = 5_000;
      tasks.tick();
      expect(tasks.get("timed")?.reason).toBe('queue "q" is full');
      expect(tasks.get("blocked")?.reason).toBe('queue "q" is full');
      expect(tasks.get("behind")?.reason).toBe('queue "q" is full');

      tasks.moveToFront("blocked");
      tasks.close("working");
      tasks.tick();
      expect(tasks.get("blocked")?.state).toBe("working");
      expect(tasks.get("behind")?.reason).toBe('queue "q" is full');
    } finally {
      store.close();
    }
  });

  test("a repeating task whose queue was removed does not stop other queues from starting", async () => {
    const { tasks, store } = await setup({
      projectSettings: settings({
        r: { agents: ["fake"], places: 1 },
        other: { agents: ["fake"], places: 1 },
      }),
    });
    try {
      openTask(tasks, "report", {
        queue: "r",
        start: { kind: "repeat", everyMs: 1_000, from: 1_000 },
      });
      tasks.confirm("report");
      openTask(tasks, "work", { queue: "other" });
      tasks.setProjectSettings(
        undefined,
        settings({ other: { agents: ["fake"], places: 1 } }),
      );

      const tick = tasks.tick();
      expect(tick.opened).toEqual([]);
      expect(tick.started.map((task) => task.id)).toEqual(["work"]);
      expect(tick.lines).toHaveLength(1);
      expect(tick.lines[0]).toContain("could not open repeat at 1000");
      expect(tick.lines[0]?.includes("\n")).toBe(false);
      expect(tasks.get("report")?.repeatAfter).toBe(1_000);
    } finally {
      store.close();
    }
  });

  test("a task whose queue is no longer configured or has no settings cannot start", async () => {
    const { tasks, store } = await setup({
      projectSettings: { p1: settings({ r: { agents: ["fake"], places: 1 } }) },
    });
    try {
      openTask(tasks, "removed", { queue: "r" });
      tasks.setProjectSettings(
        "p1",
        settings({ other: { agents: ["fake"], places: 1 } }),
      );
      expect(tasks.canStart("removed")).toEqual({
        ok: false,
        reason: 'queue "r" is not in the project settings',
        blockedBy: "queue",
      });
      expect(() => tasks.start("removed")).toThrow(TaskStartRefusedError);
      expect(tasks.get("removed")?.state).toBe("queued");
      expect(tasks.get("removed")?.agent).toBeUndefined();

      const bot = openTask(tasks, "bot-work", { queue: "bots" }, BOT);
      expect(tasks.canStart(bot.id)).toEqual({
        ok: false,
        reason: 'queue "bots" has no settings',
        blockedBy: "queue",
      });
      expect(() => tasks.start("bot-work")).toThrow(TaskStartRefusedError);
      expect(tasks.tick().started).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("a repeat run keeps replies made on the repeating task and leaves out skip notes", async () => {
    const { tasks, store, now } = await setup();
    try {
      openTask(tasks, "report", {
        start: { kind: "repeat", everyMs: 1_000, from: 1_000 },
      });
      tasks.confirm("report");
      tasks.reply("report", "also include X");
      const first = tasks.tick().opened[0];
      if (first === undefined) throw new Error("no first run");
      expect(first.messages.map((message) => message.text)).toEqual([
        "do report",
        "also include X",
      ]);

      now.value = 2_000;
      tasks.tick();
      expect(tasks.get("report")?.lastSkip).toBe("skipped 1 times, next at 3000");
      tasks.reply("report", "and Y");
      tasks.finishWork(first.id);
      tasks.checkPassed(first.id);
      tasks.completeMerge(first.id);
      now.value = 3_000;
      const second = tasks.tick().opened[0];
      if (second === undefined) throw new Error("no second run");
      expect(second.messages.map((message) => message.text)).toEqual([
        "do report",
        "also include X",
        "and Y",
      ]);
    } finally {
      store.close();
    }
  });

  test("a repeat run carries the waiver of its repeating task after an earlier task was closed", async () => {
    const { tasks, store, now } = await setup();
    try {
      openTask(tasks, "dep");
      openTask(tasks, "report", {
        after: ["dep"],
        start: { kind: "repeat", everyMs: 1_000, from: 1_000 },
      });
      tasks.confirm("report");
      tasks.close("dep");
      expect(tasks.get("report")?.state).toBe("pending");
      expect(tasks.get("report")?.reason).toBe("after task dep was closed");

      const waived = tasks.reply("report", "go on without dep");
      expect(waived.state).toBe("queued");
      expect(waived.waived).toEqual(["dep"]);
      now.value = 1_000;
      const tick = tasks.tick();
      expect(tick.opened).toHaveLength(1);
      const run = tick.opened[0];
      expect(run?.waived).toEqual(["dep"]);
      expect(run?.state).toBe("working");
      expect(tick.skipped).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("a started task's claim is handed to its AgentSessions session", async () => {
    const agentSettings = agents({ claude: 1 });
    const queueSettings = settings({ claude: { agents: ["claude"], places: 1 } });
    const { tasks, store } = await setup({
      projectSettings: queueSettings,
    });
    try {
      openTask(tasks, "a", { queue: "claude" });
      expect(tasks.tick().started.map((task) => task.id)).toEqual(["a"]);
      const claim = tasks.sessionClaim("a");
      expect(claim).toBeDefined();
      if (claim === undefined) return;

      const adapter = new FakeAdapter("claude");
      const sessions = new AgentSessions({ settings: agentSettings });
      const session = await sessions.start(
        adapter,
        { cwd: "/work", prompt: "do a", access: { level: "edits" } },
        { claim },
      );
      expect(session).toBeDefined();
      expect(adapter.starts).toHaveLength(1);
      expect(claim.held).toBe(true);

      const fake = adapter.lastSession;
      if (fake === undefined || session === undefined) throw new Error("no session");
      const seen: string[] = [];
      const reading = (async () => {
        for await (const event of session.events) seen.push(event.type);
      })();
      fake.end("done");
      await reading;
      expect(seen.at(-1)).toBe("end");
      // The session ended, so its claim is released; the task still works.
      expect(claim.held).toBe(false);
      expect(tasks.get("a")?.state).toBe("working");

      tasks.finishWork("a");
      tasks.checkPassed("a");
      tasks.completeMerge("a");
      expect(claim.held).toBe(false);
    } finally {
      store.close();
    }
  });

  test("project settings do not read an unrelated root project.json", async () => {
    const dir = await tempRoot();
    await writeFile(join(dir, "project.json"), JSON.stringify({ name: "x" }));
    await mkdir(join(dir, ".operad"), { recursive: true });
    expect(await readProjectSettings(dir)).toEqual({
      ok: true,
      settings: defaultProjectSettings(),
    });
  });
});
