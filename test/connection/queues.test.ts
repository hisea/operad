import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  FakeAdapter,
  acquireCheckPlace,
  checkQueueEntries,
  createClientToken,
  createSessionToken,
  openChats,
  openProjects,
  openStore,
  openTasks,
  queueStatus,
  releaseCheckPlace,
  startMcpServer,
  unknownWorkerNodeReason,
  validateProjectSettings,
  workerNodeDoesNotAnswer,
  type AgentsSettings,
  type CheckRunResult,
  type CheckWaitHooks,
  type ResolvedProjectSettings,
  type ServedProject,
  type Task,
  type TaskMerger,
  type Tasks,
} from "../../src/index.ts";
import { readEvents, type ChangeEvent } from "../../desktop/src/api/operad-api.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";
import { writeSettings } from "./support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c" } as const;
const AGENTS: AgentsSettings = {
  agents: { fake: { sessions: 5, wallTimeSecs: 600, stallSecs: 600 } },
};

function settingsOf(extra: Record<string, unknown>): ResolvedProjectSettings {
  return validateProjectSettings({ remote: null, ...extra });
}

function openTask(tasks: Tasks, id: string, rules: Record<string, unknown> = {}): Task {
  return tasks.open({
    id,
    owner: PROJECT,
    opener: OPENER,
    message: `do ${id}`,
    rules: {
      queue: "default",
      checks: ["true"],
      doneBy: "accept",
      ...rules,
    },
  });
}

async function direct(init: {
  readonly path?: string;
  readonly settings: Record<string, unknown>;
  readonly agents?: AgentsSettings;
  readonly checks?: (task: Task, signal?: AbortSignal, wait?: CheckWaitHooks) => Promise<CheckRunResult> | CheckRunResult;
  readonly merge?: TaskMerger;
}) {
  const root = await tempRoot();
  const path = init.path === undefined ? root : join(root, init.path);
  const settings = settingsOf(init.settings);
  const store = openStore({ path: join(root, "store.sqlite") });
  const tasks = openTasks({
    store,
    clock: () => 1_000,
    projectSettings: { p1: settings },
    agents: init.agents ?? AGENTS,
    ...(init.checks === undefined ? {} : { checks: { run: init.checks } }),
    ...(init.merge === undefined ? {} : { merge: init.merge }),
  });
  const projects = {
    projectPath: path,
    tasks,
    settings: () => settings,
  } as unknown as ServedProject["projects"];
  const project: ServedProject = { id: "p1", projects };
  return { root, path, store, tasks, settings, project };
}

function summary(status: Record<string, unknown>) {
  return status as {
    readonly projects: {
      readonly project: string;
      readonly queues: {
        readonly name: string;
        readonly places: number;
        readonly used: number;
        readonly workerNode?: string;
        readonly tasks: Record<string, unknown>[];
      }[];
    }[];
    readonly agents: { readonly name: string; readonly used: number }[];
    readonly nodes: Record<string, unknown>[];
  };
}

function expectPlacesAgree(
  w: Awaited<ReturnType<typeof direct>>,
  answer: ReturnType<typeof summary>,
): void {
  const ownPlaces = w.tasks.activeTaskPlaces({ type: "project", id: "p1" });
  const checkPlaces = checkQueueEntries(w.path);
  for (const queue of answer.projects[0]?.queues ?? []) {
    const own = ownPlaces.filter((place) => place.queue === queue.name);
    const active = checkPlaces.filter((entry) => entry.queue === queue.name);
    const listed = new Set(queue.tasks.map((task) => String(task.id)));
    expect(queue.used, `${queue.name}: places used`).toBe(own.length + active.length);
    let represented = 0;
    for (const place of own) {
      expect(listed.has(place.taskId), `${queue.name}: ${place.taskId} listed for its place`).toBe(true);
      represented += 1;
    }
    for (const entry of active) {
      const ids = entry.taskIds ?? (entry.taskId === undefined ? [] : [entry.taskId]);
      expect(ids.length > 0, `${queue.name}: active place names its tasks`).toBe(true);
      for (const id of ids) {
        expect(listed.has(id), `${queue.name}: ${id} listed for its place`).toBe(true);
      }
      represented += 1;
    }
    expect(represented, `${queue.name}: tasks listed as holding a place`).toBe(queue.used);
  }
}

function readStatus(
  w: Awaited<ReturnType<typeof direct>>,
  nodes: () => readonly { readonly node: string; readonly fingerprint: string; readonly joinedAt: number; readonly online: boolean; readonly ready: boolean; readonly version?: string; readonly lastSeenAt?: number }[] = () => [],
): ReturnType<typeof summary> {
  const answer = summary(
    queueStatus({ served: [w.project], store: w.store, agentNames: ["fake"], workerNodes: nodes }),
  );
  expectPlacesAgree(w, answer);
  return answer;
}

async function withWorld(
  init: Parameters<typeof direct>[0],
  body: (world: Awaited<ReturnType<typeof direct>>) => Promise<void>,
): Promise<void> {
  const world = await direct(init);
  try {
    await body(world);
  } finally {
    world.tasks.stopActive();
    world.store.close();
  }
}

describe("the queues answer on made states", () => {
  test("free", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: { default: { agents: ["fake"], places: 1 } },
        },
      },
      async (w) => {
        const answer = readStatus(w);
        expect(answer).toEqual({
          projects: [{ project: "p1", queues: [{ name: "default", places: 1, used: 0, tasks: [] }] }],
          agents: [{ name: "fake", used: 0 }],
          nodes: [],
        });
      },
    );
  });

  test("full", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: { default: { agents: ["fake"], places: 1 } },
          checks: ["true"],
        },
      },
      async (w) => {
        openTask(w.tasks, "a");
        openTask(w.tasks, "b");
        w.tasks.start("a");
        w.tasks.tick();
        const answer = readStatus(w);
        const queue = answer.projects[0]?.queues[0];
        expect(queue?.used).toBe(1);
        expect(queue?.tasks.map((task) => task.id)).toEqual(["a", "b"]);
        expect(queue?.tasks[0]).toMatchObject({ state: "working", step: "work", queue: "default", since: 1_000 });
        expect(queue?.tasks[1]).toMatchObject({ state: "queued", queue: "default" });
        expect(queue?.tasks[1]?.reason).toBe('queue "default" is full');
        expect(queue?.tasks[1]?.reasonLine).toMatchObject({ code: "queue-full", queue: "default" });
        expect(answer.agents).toEqual([{ name: "fake", used: 1 }]);
      },
    );
  });

  test("waiting for a task", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: { default: { agents: ["fake"], places: 2 } },
          checks: ["true"],
        },
      },
      async (w) => {
        openTask(w.tasks, "dep");
        w.tasks.start("dep");
        openTask(w.tasks, "after", { after: ["dep"] });
        const answer = readStatus(w);
        const after = answer.projects[0]?.queues[0]?.tasks.find((task) => task.id === "after");
        expect(after).toMatchObject({ state: "queued", reason: "waiting for tasks: dep", waitsFor: ["dep"] });
        expect(after?.reasonLine).toMatchObject({ code: "waiting-for-tasks", tasks: ["dep"] });
      },
    );
  });

  test("waiting for an agent", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: { default: { agents: ["fake"], places: 2 } },
          checks: ["true"],
        },
        agents: { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } },
      },
      async (w) => {
        openTask(w.tasks, "a");
        w.tasks.start("a");
        openTask(w.tasks, "b");
        w.tasks.tick();
        const answer = readStatus(w);
        const b = answer.projects[0]?.queues[0]?.tasks.find((task) => task.id === "b");
        expect(b?.reason).toContain('waiting for an agent in queue "default"');
        expect(b?.reasonLine).toMatchObject({ code: "waiting-for-agent", queue: "default", agent: "fake" });
        expect(answer.agents).toEqual([{ name: "fake", used: 1 }]);
      },
    );
  });

  test("checks, and one task in two queues at once", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            checks: { places: 1 },
            linux: { places: 1 },
          },
          checksQueue: "checks",
          checks: [
            { run: "linux-check", queue: "linux" },
            { run: "local-check", queue: "checks" },
          ],
        },
      },
      async (w) => {
        openTask(w.tasks, "a", { checks: ["linux-check", "local-check"] });
        w.tasks.start("a");
        expect(w.tasks.finishWork("a").checkUnplaced).toBe(true);
        let linuxToken: number | undefined;
        let checksToken: number | undefined;
        expect(
          await acquireCheckPlace({
            projectPath: w.path,
            queue: "linux",
            places: 1,
            line: "linux",
            kind: "task",
            taskId: "a",
            commands: ["linux-check"],
            onAcquired: (token) => {
              linuxToken = token;
            },
          }),
        ).toBe(true);
        expect(
          await acquireCheckPlace({
            projectPath: w.path,
            queue: "checks",
            places: 1,
            kind: "task",
            taskId: "a",
            commands: ["local-check"],
            onAcquired: (token) => {
              checksToken = token;
            },
          }),
        ).toBe(true);
        try {
          const answer = readStatus(w);
          const queues = answer.projects[0]?.queues ?? [];
          const own = queues.find((queue) => queue.name === "default");
          const checks = queues.find((queue) => queue.name === "checks");
          const linux = queues.find((queue) => queue.name === "linux");
          expect(own).toMatchObject({ places: 1, used: 0, tasks: [] });
          expect(checks).toMatchObject({ places: 1, used: 1 });
          expect(linux).toMatchObject({ places: 1, used: 1 });
          expect(checks?.tasks).toMatchObject([{ id: "a", queue: "default", step: "check", checks: ["local-check"] }]);
          expect(linux?.tasks).toMatchObject([{ id: "a", queue: "default", step: "check", checks: ["linux-check"] }]);
        } finally {
          releaseCheckPlace(w.path, "linux", linuxToken);
          releaseCheckPlace(w.path, "checks", checksToken);
        }
      },
    );
  });

  test("a merge check in another queue, without mergedCheck.commands", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            linux: { places: 2, workerNode: "linux" },
          },
          checks: [{ run: "task-check", queue: "linux" }],
        },
      },
      async (w) => {
        openTask(w.tasks, "a", { checks: ["task-check"], doneBy: "accept" });
        w.tasks.start("a");
        w.tasks.finishWork("a");
        w.tasks.checkPassed("a");
        const merging = w.tasks.accept("a", "person");
        expect(merging).toMatchObject({ state: "working", step: "merge" });
        let token: number | undefined;
        await acquireCheckPlace({
          projectPath: w.path,
          queue: "linux",
          places: 2,
          line: "linux",
          kind: "merge",
          taskId: "a",
          commands: ["task-check"],
          onAcquired: (granted) => {
            token = granted;
          },
        });
        try {
          const nodes = [
            { node: "linux", fingerprint: "SHA256:fp", joinedAt: 100, online: true, ready: true, lastSeenAt: 900 },
          ] as const;
          const answer = readStatus(w, () => nodes);
          const queues = answer.projects[0]?.queues ?? [];
          expect(queues.find((queue) => queue.name === "default")).toMatchObject({ used: 0, tasks: [] });
          expect(queues.find((queue) => queue.name === "linux")).toMatchObject({
            used: 1,
            workerNode: "linux",
            tasks: [expect.objectContaining({ id: "a", queue: "default", step: "merge", checks: ["task-check"] })],
          });
        } finally {
          releaseCheckPlace(w.path, "linux", token);
        }
      },
    );
  });

  test("a merge check in another queue, with mergedCheck.commands", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            linux: { places: 2, workerNode: "linux" },
          },
          checks: [{ run: "task-check", queue: "linux" }],
          mergedCheck: { commands: [{ run: "merged-check", queue: "linux" }], batch: 1 },
        },
      },
      async (w) => {
        openTask(w.tasks, "a", { checks: ["task-check"], doneBy: "accept" });
        w.tasks.start("a");
        w.tasks.finishWork("a");
        w.tasks.checkPassed("a");
        const merging = w.tasks.accept("a", "person");
        expect(merging).toMatchObject({ state: "working", step: "merge" });
        let token: number | undefined;
        await acquireCheckPlace({
          projectPath: w.path,
          queue: "linux",
          places: 2,
          line: "linux",
          kind: "merge",
          taskId: "a",
          commands: ["task-check", "merged-check"],
          onAcquired: (granted) => {
            token = granted;
          },
        });
        try {
          const nodes = [
            { node: "linux", fingerprint: "SHA256:fp", joinedAt: 100, online: true, ready: true, lastSeenAt: 900 },
          ] as const;
          const answer = readStatus(w, () => nodes);
          const queues = answer.projects[0]?.queues ?? [];
          expect(queues.find((queue) => queue.name === "default")).toMatchObject({ used: 0, tasks: [] });
          expect(queues.find((queue) => queue.name === "linux")).toMatchObject({
            used: 1,
            workerNode: "linux",
            tasks: [expect.objectContaining({
              id: "a",
              queue: "default",
              step: "merge",
              checks: ["task-check", "merged-check"],
            })],
          });
        } finally {
          releaseCheckPlace(w.path, "linux", token);
        }
      },
    );
  });

  test("a merge task accepted past its checks runs no check place", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            linux: { places: 2, workerNode: "linux" },
          },
          checks: [{ run: "task-check", queue: "linux" }],
        },
      },
      async (w) => {
        openTask(w.tasks, "a", { checks: ["task-check"], doneBy: "accept" });
        w.tasks.start("a");
        w.tasks.finishWork("a");
        w.tasks.checkFailed("a", "red");
        w.tasks.start("a");
        w.tasks.finishWork("a");
        w.tasks.checkFailed("a", "red");
        expect(w.tasks.get("a")?.state).toBe("pending");
        const merging = w.tasks.accept("a", "person", { pastFailedChecks: true });
        expect(merging).toMatchObject({ state: "working", step: "merge", unchecked: merging.head });
        const nodes = [
          { node: "linux", fingerprint: "SHA256:fp", joinedAt: 100, online: true, ready: true, lastSeenAt: 900 },
        ] as const;
        const answer = readStatus(w, () => nodes);
        const queues = answer.projects[0]?.queues ?? [];
        expect(queues.find((queue) => queue.name === "linux")).toMatchObject({ used: 0, tasks: [] });
        expect(queues.find((queue) => queue.name === "default")?.tasks).toMatchObject([
          { id: "a", queue: "default", state: "working", step: "merge" },
        ]);
      },
    );
  });

  test("an exec link on a worker node", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          defaultKind: "code",
          queues: {
            default: { agents: ["fake"], places: 1 },
            linux: { places: 2, workerNode: "linux" },
          },
          kinds: {
            code: { queue: "default", brief: "work.md", then: "build" },
            build: { queue: "linux", run: ["echo build"] },
          },
        },
      },
      async (w) => {
        openTask(w.tasks, "a", { checks: ["true"] });
        w.tasks.start("a");
        const atLink = w.tasks.finishWork("a");
        expect(atLink).toMatchObject({ state: "working", step: "check", chainRun: { position: 1 } });
        let token: number | undefined;
        await acquireCheckPlace({
          projectPath: w.path,
          queue: "linux",
          places: 2,
          line: "linux",
          kind: "task",
          taskId: "a",
          commands: ["echo build"],
          onAcquired: (granted) => {
            token = granted;
          },
        });
        try {
          const nodes = [
            { node: "linux", fingerprint: "SHA256:fp", joinedAt: 100, online: true, ready: true, lastSeenAt: 900 },
          ] as const;
          const answer = readStatus(w, () => nodes);
          const queues = answer.projects[0]?.queues ?? [];
          expect(queues.find((queue) => queue.name === "default")).toMatchObject({ used: 0, tasks: [] });
          expect(queues.find((queue) => queue.name === "linux")).toMatchObject({
            used: 1,
            workerNode: "linux",
            tasks: [expect.objectContaining({
              id: "a",
              queue: "default",
              step: "check",
              checks: ["echo build"],
            })],
          });
        } finally {
          releaseCheckPlace(w.path, "linux", token);
        }
      },
    );
  });

  test("a review task on a worker node", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            review: { agents: ["fake"], places: 1, workerNode: "linux" },
          },
          checks: ["true"],
        },
      },
      async (w) => {
        openTask(w.tasks, "a");
        w.tasks.start("a");
        w.tasks.finishWork("a");
        expect(w.tasks.checkPassed("a").state).toBe("pending");
        w.tasks.open({
          id: "r",
          owner: PROJECT,
          opener: OPENER,
          message: "review a",
          review: { of: "a", commit: "c0" },
          rules: { queue: "review", checks: [], doneBy: "checks" },
        });
        w.tasks.start("r");
        w.tasks.reviewStarted("a", "r");
        const nodes = [
          { node: "linux", fingerprint: "SHA256:fp", joinedAt: 100, online: true, ready: true, lastSeenAt: 900 },
        ] as const;
        const answer = readStatus(w, () => nodes);
        expect(answer.projects[0]?.queues.find((queue) => queue.name === "review")).toMatchObject({
          used: 1,
          workerNode: "linux",
          tasks: [expect.objectContaining({ id: "r", queue: "review", step: "work" })],
        });
      },
    );
  });

  test("an agent task on a worker node", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            "linux-pi": { agents: ["fake"], places: 2, workerNode: "linux" },
          },
          checks: ["true"],
        },
      },
      async (w) => {
        openTask(w.tasks, "a", { queue: "linux-pi" });
        w.tasks.start("a");
        const nodes = [
          { node: "linux", fingerprint: "SHA256:fp", joinedAt: 100, online: true, ready: true, lastSeenAt: 900 },
        ] as const;
        const answer = readStatus(w, () => nodes);
        expect(answer.projects[0]?.queues.find((queue) => queue.name === "linux-pi")).toMatchObject({
          used: 1,
          workerNode: "linux",
          tasks: [expect.objectContaining({ id: "a", queue: "linux-pi", state: "working", step: "work" })],
        });
      },
    );
  });

  test("a calendar start in another zone", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: { default: { agents: ["fake"], places: 1 } },
          checks: ["true"],
        },
      },
      async (w) => {
        openTask(w.tasks, "a", {
          start: {
            kind: "calendar",
            days: [1, 2, 3, 4, 5, 6, 7],
            time: "09:00",
            zone: "Asia/Tokyo",
          },
        });
        w.tasks.confirm("a");
        const answer = readStatus(w);
        const task = answer.projects[0]?.queues[0]?.tasks[0];
        expect(task?.reasonLine).toMatchObject({
          code: "next-at",
          zone: "Asia/Tokyo",
        });
      },
    );
  });

  test("a batch of two whose leader has no checks", async () => {
    const merge: TaskMerger = {
      merge: (_task, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve({ ok: false, conflict: "cancelled" }), { once: true });
        }),
    };
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 2 },
            linux: { places: 1, workerNode: "linux" },
          },
          checks: [{ run: "task-check", queue: "linux" }],
        },
        merge,
      },
      async (w) => {
        openTask(w.tasks, "art", { checks: ["task-check"], doneBy: "accept" });
        openTask(w.tasks, "lead", { checks: [], doneBy: "accept" });
        for (const id of ["lead", "art"]) {
          w.tasks.start(id);
          w.tasks.finishWork(id);
          w.tasks.checkPassed(id);
        }
        expect(w.tasks.accept("lead", "person")).toMatchObject({ state: "working", step: "merge" });
        const runA = w.tasks.runMerge("lead");
        expect(w.tasks.accept("art", "person")).toMatchObject({ state: "queued", reason: "waiting to merge" });
        const runB = w.tasks.runMerge("art");
        expect(w.tasks.get("lead")).toMatchObject({ state: "working", step: "merge" });
        expect(w.tasks.get("art")).toMatchObject({ state: "working", step: "merge" });
        let token: number | undefined;
        await acquireCheckPlace({
          projectPath: w.path,
          queue: "linux",
          places: 1,
          line: "linux",
          kind: "merge",
          taskIds: ["lead", "art"],
          commands: ["task-check"],
          onAcquired: (granted) => {
            token = granted;
          },
        });
        try {
          const nodes = [
            { node: "linux", fingerprint: "SHA256:fp", joinedAt: 100, online: true, ready: true, lastSeenAt: 900 },
          ] as const;
          const answer = readStatus(w, () => nodes);
          const queues = answer.projects[0]?.queues ?? [];
          expect(queues.find((queue) => queue.name === "default")).toMatchObject({ used: 0, tasks: [] });
          expect(queues.find((queue) => queue.name === "linux")).toMatchObject({
            used: 1,
            workerNode: "linux",
            tasks: [
              expect.objectContaining({ id: "art", queue: "default", step: "merge", checks: ["task-check"] }),
              expect.objectContaining({ id: "lead", queue: "default", step: "merge", checks: ["task-check"] }),
            ],
          });
        } finally {
          releaseCheckPlace(w.path, "linux", token);
          w.tasks.stopActive();
          await Promise.allSettled([runA, runB]);
        }
      },
    );
  });

  test("review", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            review: { agents: ["fake"], places: 1 },
          },
          checks: ["true"],
        },
      },
      async (w) => {
        openTask(w.tasks, "a");
        w.tasks.start("a");
        w.tasks.finishWork("a");
        expect(w.tasks.checkPassed("a").state).toBe("pending");
        w.tasks.open({
          id: "r",
          owner: PROJECT,
          opener: OPENER,
          message: "review a",
          review: { of: "a", commit: "c0" },
          rules: { queue: "review", checks: [], doneBy: "checks" },
        });
        w.tasks.start("r");
        w.tasks.reviewStarted("a", "r");
        const answer = readStatus(w);
        const queues = answer.projects[0]?.queues ?? [];
        expect(queues.find((queue) => queue.name === "review")).toMatchObject({
          name: "review",
          places: 1,
          used: 1,
          tasks: [expect.objectContaining({ id: "r", queue: "review", state: "working", step: "work" })],
        });
        expect(queues.find((queue) => queue.name === "default")?.used).toBe(0);
      },
    );
  });


  test("since is when the task entered its state and step, and stays across a rename and a restart", async () => {
    const root = await tempRoot();
    const path = join(root, "store.sqlite");
    const settings = settingsOf({
      remote: null,
      defaultQueue: "default",
      queues: { default: { agents: ["fake"], places: 1 } },
      checks: ["true"],
    });
    const clock = { value: 1_000 };
    const store = openStore({ path, clock: () => clock.value });
    const open = (): Tasks =>
      openTasks({
        store,
        clock: () => clock.value,
        projectSettings: { p1: settings },
        agents: AGENTS,
      });
    try {
      const tasks = open();
      const project = {
        id: "p1",
        projects: { projectPath: root, tasks, settings: () => settings } as unknown as ServedProject["projects"],
      } satisfies ServedProject;
      openTask(tasks, "a");
      clock.value = 5_000;
      tasks.start("a");
      clock.value = 6_000;
      tasks.rename("a", "renamed");
      const answer = summary(
        queueStatus({ served: [project], store, agentNames: ["fake"], workerNodes: () => [] }),
      );
      expect(answer.projects[0]?.queues[0]?.tasks[0]?.since).toBe(5_000);
      const reopened = open();
      const afterRestart = summary(
        queueStatus({
          served: [{
            id: "p1",
            projects: { projectPath: root, tasks: reopened, settings: () => settings } as unknown as ServedProject["projects"],
          }],
          store,
          agentNames: ["fake"],
          workerNodes: () => [],
        }),
      );
      expect(afterRestart.projects[0]?.queues[0]?.tasks[0]?.since).toBe(5_000);
      clock.value = 7_000;
      reopened.finishWork("a");
      const atCheck = summary(
        queueStatus({
          served: [{
            id: "p1",
            projects: { projectPath: root, tasks: reopened, settings: () => settings } as unknown as ServedProject["projects"],
          }],
          store,
          agentNames: ["fake"],
          workerNodes: () => [],
        }),
      );
      expect(atCheck.projects[0]?.queues[0]?.tasks[0]?.since).toBe(7_000);
    } finally {
      store.close();
    }
  });

  test("an older stored task without stepAt gets it once from the record before a rename", async () => {
    const root = await tempRoot();
    const path = join(root, "store.sqlite");
    const settings = settingsOf({
      remote: null,
      defaultQueue: "default",
      queues: { default: { agents: ["fake"], places: 1 } },
      checks: ["true"],
    });
    const clock = { value: 5_000 };
    const store = openStore({ path, clock: () => clock.value });
    const tasks = openTasks({
      store,
      clock: () => clock.value,
      projectSettings: { p1: settings },
      agents: AGENTS,
    });
    try {
      const project = {
        id: "p1",
        projects: { projectPath: root, tasks, settings: () => settings } as unknown as ServedProject["projects"],
      } satisfies ServedProject;
      openTask(tasks, "a");
      tasks.start("a");
      const stored = store.get("task", "a");
      if (stored === undefined) throw new Error("task not stored");
      const { stepAt: _stepAt, ...withoutStepAt } = stored.data;
      store.put("task", "a", withoutStepAt, "test");
      expect(tasks.get("a")?.stepAt).toBeUndefined();
      clock.value = 6_000;
      tasks.rename("a", "renamed");
      expect(tasks.get("a")?.stepAt).toBe(5_000);
      clock.value = 7_000;
      tasks.rename("a", "renamed again");
      expect(tasks.get("a")?.stepAt).toBe(5_000);
      const answer = summary(
        queueStatus({ served: [project], store, agentNames: ["fake"], workerNodes: () => [] }),
      );
      expect(answer.projects[0]?.queues[0]?.tasks[0]?.since).toBe(5_000);
    } finally {
      store.close();
    }
  });

  test("two projects", async () => {
    const w = await direct({
      settings: {
        defaultQueue: "default",
        queues: { default: { agents: ["fake"], places: 1 } },
        checks: ["true"],
      },
    });
    try {
      const betaPath = join(w.root, "beta");
      const betaSettings = settingsOf({
        remote: null,
        defaultQueue: "beta",
        queues: { beta: { agents: ["fake"], places: 2 } },
      });
      const betaTasks = openTasks({
        store: w.store,
        clock: () => 1_000,
        projectSettings: { p2: betaSettings },
        agents: AGENTS,
      });
      const beta = {
        id: "p2",
        projects: {
          projectPath: betaPath,
          tasks: betaTasks,
          settings: () => betaSettings,
        } as unknown as ServedProject["projects"],
      } satisfies ServedProject;
      const answer = summary(
        queueStatus({
          served: [w.project, beta],
          store: w.store,
          agentNames: ["fake"],
          workerNodes: () => [],
        }),
      );
      expect(answer.projects.map((project) => project.project)).toEqual(["p1", "p2"]);
      expect(answer.projects[1]?.queues).toEqual([{ name: "beta", places: 2, used: 0, tasks: [] }]);
      for (const project of answer.projects) {
        for (const queue of project.queues) {
          expect(queue.used, `${project.project}/${queue.name}`).toBe(0);
          expect(queue.tasks, `${project.project}/${queue.name}`).toEqual([]);
        }
      }
      betaTasks.stopActive();
    } finally {
      w.store.close();
    }
  });

  test("a queue with no agent", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            commands: { places: 2 },
          },
        },
      },
      async (w) => {
        const answer = readStatus(w);
        expect(answer.projects[0]?.queues).toEqual([
          { name: "default", places: 1, used: 0, tasks: [] },
          { name: "commands", places: 2, used: 0, tasks: [] },
        ]);
      },
    );
  });

  test("a queue on a connected worker node", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            linux: { places: 2, workerNode: "linux" },
          },
          checksQueue: "linux",
          checks: [{ run: "node-check", queue: "linux" }],
        },
      },
      async (w) => {
        openTask(w.tasks, "a", { checks: ["node-check"] });
        w.tasks.start("a");
        expect(w.tasks.finishWork("a").checkUnplaced).toBe(true);
        let token: number | undefined;
        await acquireCheckPlace({
          projectPath: w.path,
          queue: "linux",
          places: 2,
          line: "linux",
          kind: "task",
          taskId: "a",
          commands: ["node-check"],
          onAcquired: (granted) => {
            token = granted;
          },
        });
        try {
          const nodes = [
            {
              node: "linux",
              fingerprint: "SHA256:fp",
              joinedAt: 100,
              online: true,
              ready: true,
              version: "abc",
              lastSeenAt: 900,
            },
          ] as const;
          const answer = readStatus(w, () => nodes);
          const linux = answer.projects[0]?.queues.find((queue) => queue.name === "linux");
          expect(linux).toMatchObject({ places: 2, used: 1, workerNode: "linux" });
          expect(linux?.tasks).toMatchObject([{ id: "a", queue: "default" }]);
          expect(answer.nodes).toEqual([{
            name: "linux",
            fingerprint: "SHA256:fp",
            joinedAt: 100,
            online: true,
            ready: true,
            version: "abc",
            lastSeenAt: 900,
          }]);
        } finally {
          releaseCheckPlace(w.path, "linux", token);
        }
      },
    );
  });

  test("a queue on a worker node that is away", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            linux: { places: 2, workerNode: "linux" },
          },
          checksQueue: "linux",
          checks: [{ run: "node-check", queue: "linux" }],
        },
        checks: (_task, signal, wait) => {
          wait?.onWait?.(workerNodeDoesNotAnswer("linux"));
          return new Promise((resolve) => {
            signal?.addEventListener("abort", () => resolve({ passed: false, reason: "cancelled" }), { once: true });
          });
        },
      },
      async (w) => {
        openTask(w.tasks, "a", { checks: ["node-check"] });
        w.tasks.start("a");
        expect(w.tasks.finishWork("a").checkUnplaced).toBe(true);
        const run = w.tasks.runChecks("a");
        await waitUntil(() => w.tasks.get("a")?.reason === workerNodeDoesNotAnswer("linux"));
        const nodes = [
          { node: "linux", fingerprint: "SHA256:fp", joinedAt: 100, online: false, ready: false, lastSeenAt: 900 },
        ] as const;
        const answer = readStatus(w, () => nodes);
        const linux = answer.projects[0]?.queues.find((queue) => queue.name === "linux");
        expect(linux).toMatchObject({ places: 2, used: 0, workerNode: "linux" });
        expect(linux?.tasks).toMatchObject([{ id: "a", queue: "default" }]);
        expect(linux?.tasks[0]?.reason).toBe(workerNodeDoesNotAnswer("linux"));
        expect(linux?.tasks[0]?.reasonLine).toMatchObject({ code: "worker-node-does-not-answer", node: "linux" });
        expect(answer.nodes[0]).toMatchObject({ name: "linux", online: false, ready: false, lastSeenAt: 900 });
        w.tasks.stopActive();
        await run;
      },
    );
  });

  test("a queue on a name no node has", async () => {
    await withWorld(
      {
        settings: {
          defaultQueue: "default",
          queues: {
            default: { agents: ["fake"], places: 1 },
            ghostq: { places: 1, workerNode: "ghost" },
          },
          checksQueue: "ghostq",
          checks: [{ run: "ghost-check", queue: "ghostq" }],
        },
        checks: (_task, signal, wait) => {
          wait?.onWait?.(unknownWorkerNodeReason("ghostq", "ghost"));
          return new Promise((resolve) => {
            signal?.addEventListener("abort", () => resolve({ passed: false, reason: "cancelled" }), { once: true });
          });
        },
      },
      async (w) => {
        openTask(w.tasks, "a", { checks: ["ghost-check"] });
        w.tasks.start("a");
        expect(w.tasks.finishWork("a").checkUnplaced).toBe(true);
        const run = w.tasks.runChecks("a");
        await waitUntil(() => w.tasks.get("a")?.reason === unknownWorkerNodeReason("ghostq", "ghost"));
        const answer = readStatus(w);
        const queue = answer.projects[0]?.queues.find((item) => item.name === "ghostq");
        expect(queue).toMatchObject({ places: 1, used: 0, workerNode: "ghost" });
        expect(queue?.tasks[0]?.reason).toBe(unknownWorkerNodeReason("ghostq", "ghost"));
        expect(queue?.tasks[0]?.reasonLine).toMatchObject({ code: "queue-names-unknown-node", queue: "ghostq", node: "ghost" });
        expect(answer.nodes).toEqual([]);
        w.tasks.stopActive();
        await run;
      },
    );
  });
});

async function serverWorld() {
  const root = await tempRoot();
  const alphaPath = join(root, "alpha");
  const betaPath = join(root, "beta");
  mkdirSync(alphaPath);
  mkdirSync(betaPath);
  writeSettings(alphaPath, {
    defaultQueue: "default",
    queues: { default: { agents: ["fake"], places: 1 } },
    checks: ["true"],
  });
  writeSettings(betaPath, {
    defaultQueue: "default",
    queues: { default: { agents: ["fake"], places: 2 } },
    checks: ["true"],
  });
  const store = openStore({ path: join(root, "store.sqlite"), clock: () => 1_000 });
  const agents: AgentsSettings = {
    agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600 } },
  };
  const alpha = openProjects({ store, projectPath: alphaPath, projectId: "alpha", home: join(root, "home"), clock: () => 1_000, agents });
  const beta = openProjects({ store, projectPath: betaPath, projectId: "beta", home: join(root, "home"), clock: () => 1_000, agents });
  const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
  const served = [
    { id: "alpha", projects: alpha },
    { id: "beta", projects: beta },
  ];
  const logged: string[] = [];
  const log = (line: string): void => void logged.push(line);
  const resources = {
    tasks: alpha.tasks,
    agents,
    agentNames: ["fake"],
    readUsage: () => Promise.resolve([]),
    log,
    workerNodes: () => [],
  };
  const server = startMcpServer({
    store,
    chats,
    projects: served,
    home: root,
    log,
    resources,
  });
  const client = createClientToken(store, { client: "desktop" }).token;
  const session = createSessionToken(store, { session: "lead", projects: ["alpha"] }).token;
  return { root, store, alpha, beta, chats, server, client, session, resources };
}

describe("the queues answer over HTTP, through the tool, and its rights", () => {
  test("HTTP and queue_status give the same answer", async () => {
    const w = await serverWorld();
    try {
      w.alpha.openTask({
        id: "a",
        owner: { type: "project", id: "alpha" },
        opener: { type: "chat", id: "project-alpha" },
        message: "do a",
        rules: { queue: "default", checks: ["true"], doneBy: "accept" },
      });
      w.alpha.tasks.start("a");
      const response = await fetch(`${w.server.origin}/v1/queues?project=alpha`, {
        headers: { authorization: `Bearer ${w.client}` },
      });
      expect(response.status).toBe(200);
      const http = (await response.json()) as Record<string, unknown>;
      const toolResponse = await fetch(w.server.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${w.session}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "queue_status", arguments: { project: "alpha" } },
        }),
      });
      const body = (await toolResponse.json()) as {
        result?: { isError?: boolean; structuredContent?: Record<string, unknown> };
      };
      expect(body.result?.isError).toBeUndefined();
      expect(body.result?.structuredContent).toEqual(http);
      expect(http).toMatchObject({
        projects: [{
          project: "alpha",
          queues: [{
            name: "default",
            places: 1,
            used: 1,
            tasks: [{ id: "a", queue: "default", state: "working" }],
          }],
        }],
        agents: [{ name: "fake", used: 1 }],
        nodes: [],
      });
    } finally {
      await w.server.stop();
      w.store.close();
    }
  });

  test("queue_status sees only the session's projects, and list_tasks names each queue", async () => {
    const w = await serverWorld();
    try {
      w.alpha.openTask({
        id: "a",
        owner: { type: "project", id: "alpha" },
        opener: { type: "chat", id: "project-alpha" },
        message: "do a",
        rules: { queue: "default", checks: ["true"], doneBy: "accept" },
      });
      const call = async (name: string, args: Record<string, unknown>) => {
        const response = await fetch(w.server.url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${w.session}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });
        return (await response.json()) as {
          result: { isError?: boolean; content: { text?: string }[]; structuredContent?: Record<string, unknown> };
        };
      };
      const listed = await call("queue_status", {});
      expect((listed.result.structuredContent?.projects as { project: string }[]).map((project) => project.project)).toEqual(["alpha"]);
      const refused = await call("queue_status", { project: "beta" });
      expect(refused.result.isError).toBe(true);
      expect(refused.result.content[0]?.text).toBe('there is no project "beta"');
      const tasks = await call("list_tasks", {});
      expect((tasks.result.structuredContent?.tasks as { task: string; queue: string }[])[0]).toMatchObject({
        task: "a",
        queue: "default",
      });
      const both = await fetch(`${w.server.origin}/v1/queues`, {
        headers: { authorization: `Bearer ${w.client}` },
      });
      expect(((await both.json()) as { projects: { project: string }[] }).projects.map((project) => project.project)).toEqual([
        "alpha",
        "beta",
      ]);
    } finally {
      await w.server.stop();
      w.store.close();
    }
  });

  test("a hidden project leaves no task, count, place or node in the answer", async () => {
    const root = await tempRoot();
    const p1Path = join(root, "p1");
    const p2Path = join(root, "p2");
    mkdirSync(p1Path);
    mkdirSync(p2Path);
    const settings1 = settingsOf({
      defaultQueue: "default",
      queues: { default: { agents: ["fake"], places: 2 } },
      checks: ["true"],
    });
    const settings2 = settingsOf({
      defaultQueue: "default",
      queues: {
        default: { agents: ["fake"], places: 2 },
        private: { places: 1, workerNode: "secret-node" },
      },
      checks: ["true"],
    });
    const store = openStore({ path: join(root, "store.sqlite") });
    const tasks = openTasks({
      store,
      clock: () => 1_000,
      projectSettings: { p1: settings1, p2: settings2 },
      agents: { agents: { fake: { sessions: 3, wallTimeSecs: 600, stallSecs: 60 } } },
    });
    const project = (id: string, path: string, settings: ResolvedProjectSettings): ServedProject => ({
      id,
      projects: {
        projectPath: path,
        tasks,
        settings: () => settings,
      } as unknown as ServedProject["projects"],
    });
    try {
      tasks.open({ id: "visible", title: "visible", owner: { type: "project", id: "p1" }, opener: OPENER, message: "do", rules: { queue: "default", checks: ["true"], doneBy: "accept" } });
      tasks.open({ id: "hidden-task", title: "hidden title", owner: { type: "project", id: "p2" }, opener: OPENER, message: "do", rules: { queue: "default", checks: ["true"], doneBy: "accept" } });
      tasks.start("visible");
      tasks.start("hidden-task");
      const answer = queueStatus({
        served: [project("p1", p1Path, settings1)],
        store,
        agentNames: ["fake"],
        workerNodes: () => [
          { node: "secret-node", fingerprint: "SHA256:secret", joinedAt: 1, online: true, ready: true, lastSeenAt: 2 },
        ],
      });
      const text = JSON.stringify(answer);
      expect(text).not.toContain("hidden-task");
      expect(text).not.toContain("hidden title");
      expect(text).not.toContain("secret-node");
      expect(answer).toMatchObject({
        projects: [{ project: "p1", queues: [{ name: "default", used: 1, tasks: [{ id: "visible" }] }] }],
        agents: [{ name: "fake", used: 1 }],
        nodes: [],
      });
    } finally {
      tasks.stopActive();
      store.close();
    }
  });
});

describe("the queues event", () => {
  test("a check place taken and given back tells the change stream to read again", async () => {
    const w = await serverWorld();
    const abort = new AbortController();
    let token: number | undefined;
    try {
      const response = await fetch(`${w.server.origin}/v1/events`, {
        headers: { authorization: `Bearer ${w.client}`, accept: "text/event-stream" },
        signal: abort.signal,
      });
      const events = readEvents<ChangeEvent>(response);
      expect(
        await acquireCheckPlace({
          projectPath: w.alpha.projectPath,
          queue: "checks",
          places: 1,
          kind: "task",
          onAcquired: (granted) => {
            token = granted;
          },
        }),
      ).toBe(true);
      const taken = await events.next();
      expect(taken.done).toBe(false);
      if (!taken.done) expect(taken.value.data).toEqual({ type: "queues" });
      releaseCheckPlace(w.alpha.projectPath, undefined, token);
      const given = await events.next();
      expect(given.done).toBe(false);
      if (!given.done) expect(given.value.data).toEqual({ type: "queues" });
    } finally {
      abort.abort();
      releaseCheckPlace(w.alpha.projectPath);
      await w.server.stop();
      w.store.close();
    }
  });
});
