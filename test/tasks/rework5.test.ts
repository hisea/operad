import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSessions,
  FakeAdapter,
  openStore,
  openTasks,
  type AgentEvent,
  type AgentsSettings,
  type ProjectSettings,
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
}

async function setup(options: Partial<TasksOptions> = {}): Promise<Fixture> {
  const path = join(await tempRoot(), "rework5.sqlite");
  const store = openStore({ path });
  let next = 1;
  const tasks = openTasks({
    store,
    clock: () => 1_000,
    newId: () => `t${next++}`,
    projectSettings: queueSettings({ default: { agents: ["fake"], places: 100 } }),
    agents: agentSettings({ fake: 100 }),
    ...options,
  });
  return { tasks, store };
}

function collect(session: { events: AsyncIterable<AgentEvent> }): Promise<void> {
  return (async () => {
    for await (const _event of session.events) {
      // drain the session
    }
  })();
}

describe("rework 5 findings", () => {
  test("a stop before any session took the claim does not stop the next session", async () => {
    for (const change of ["reply", "rules"] as const) {
      const settings = agentSettings({ claude: 1 });
      const queue = queueSettings({ claude: { agents: ["claude"], places: 1 } });
      const { tasks, store } = await setup({ projectSettings: queue });
      try {
        tasks.open({
          id: "a",
          owner: PROJECT,
          opener: OPENER,
          message: "do a",
          rules: { queue: "claude", checks: ["check"], doneBy: "checks" },
        });
        expect(tasks.tick().started.map((task) => task.id)).toEqual(["a"]);
        const claim = tasks.sessionClaim("a");
        if (claim === undefined) throw new Error("no claim");
        expect(claim.held).toBe(true);

        if (change === "reply") {
          tasks.reply("a", "also X");
        } else {
          tasks.updateRules("a", { checks: ["y"] });
        }

        expect(tasks.sessionClaim("a")).toBe(claim);
        expect(claim.held).toBe(true);
        const adapter = new FakeAdapter("claude");
        const sessions = new AgentSessions({ settings });
        const session = await sessions.start(
          adapter,
          { cwd: "/work", prompt: "do a", access: { level: "edits" } },
          { claim },
        );
        if (session === undefined) throw new Error("no session");
        const fake = adapter.lastSession;
        if (fake === undefined) throw new Error("no fake");
        expect(adapter.starts).toHaveLength(1);
        expect(fake.stopCalls).toBe(0);
        expect(fake.running).toBe(true);
        expect(claim.held).toBe(true);

        const draining = collect(session);
        fake.end("done");
        await draining;
        expect(claim.held).toBe(false);
      } finally {
        store.close();
      }
    }
  });
});
