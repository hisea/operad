import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  FakeAdapter,
  acquireCheckPlace,
  createClientToken,
  createSessionToken,
  openChats,
  openProjects,
  openStore,
  releaseCheckPlace,
  startMcpServer,
  type AgentsSettings,
} from "../../src/index.ts";
import { commitFile, makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

const OWNER = { type: "project", id: "p" } as const;
const OPENER = { type: "chat", id: "chat" } as const;

describe("a working task's checks queue reason over the connection", () => {
  test("list_tasks, read_task and the HTTP task summaries show it and hide other working reasons", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, {
      checksQueue: "checks",
      queues: {
        default: { agents: ["fake"], places: 10 },
        checks: { places: 1 },
      },
      checks: ["true"],
      doneBy: "accept",
    });
    const store = openStore({ path: join(root, "store.sqlite") });
    const agents: AgentsSettings = {
      agents: { fake: { wallTimeSecs: 600, stallSecs: 600 } },
    };
    const projects = openProjects({
      store,
      projectPath: folder,
      projectId: "p",
      home: join(root, "home"),
      agents,
    });
    const chats = openChats({ store, adapters: [new FakeAdapter("fake")] });
    const served = [{ id: "p", projects }];
    const lines: string[] = [];
    const log = (line: string): void => void lines.push(line);
    const resources = {
      store,
      chats,
      projects: served,
      agents,
      agentNames: ["fake"],
      readUsage: () => Promise.resolve([]),
      log,
    };
    const server = startMcpServer({
      store,
      chats,
      projects: served,
      log,
      resources,
    });
    const session = createSessionToken(store, { session: "lead", projects: ["p"] }).token;
    const client = createClientToken(store, { client: "desktop" }).token;
    let held = false;
    let running: ReturnType<typeof projects.tasks.runChecks> | undefined;
    const tool = async (
      name: string,
      args: Record<string, unknown> = {},
    ): Promise<Record<string, unknown>> => {
      const response = await fetch(server.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${session}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const body = (await response.json()) as {
        result?: {
          isError?: boolean;
          content?: { text?: string }[];
          structuredContent?: Record<string, unknown>;
        };
      };
      expect(body.result?.isError, body.result?.content?.[0]?.text).toBeUndefined();
      return body.result?.structuredContent ?? {};
    };
    const httpGet = async (path: string): Promise<Record<string, unknown>> => {
      const response = await fetch(`${server.origin}${path}`, {
        headers: { authorization: `Bearer ${client}` },
      });
      expect(response.status).toBe(200);
      return (await response.json()) as Record<string, unknown>;
    };
    try {
      projects.openTask({
        id: "waiting",
        owner: OWNER,
        opener: OPENER,
        message: "do waiting",
        rules: { queue: "default", checks: ["true"], doneBy: "accept" },
      });
      projects.tasks.start("waiting");
      const waitingTree = projects.ensureWorktree("waiting");
      if (waitingTree.kind !== "ready") throw new Error(waitingTree.message);
      commitFile(waitingTree.path, "waiting.txt");
      projects.tasks.finishWork("waiting");

      held = await acquireCheckPlace({
        projectPath: folder,
        queue: "checks",
        places: 1,
        kind: "task",
      });
      expect(held).toBe(true);
      running = projects.tasks.runChecks("waiting");
      await waitUntil(
        () => projects.tasks.get("waiting")?.reason === 'queue "checks" is full',
      );

      projects.openTask({
        id: "rerun",
        owner: OWNER,
        opener: OPENER,
        message: "do rerun",
        rules: { queue: "default", checks: ["true"], doneBy: "accept" },
      });
      projects.tasks.start("rerun");
      const rerunTree = projects.ensureWorktree("rerun");
      if (rerunTree.kind !== "ready") throw new Error(rerunTree.message);
      commitFile(rerunTree.path, "rerun.txt");
      projects.tasks.finishWork("rerun");
      projects.tasks.checkFailed("rerun", "red");
      projects.tasks.start("rerun");
      projects.tasks.finishWork("rerun");
      projects.tasks.checkFailed("rerun", "red");
      expect(projects.tasks.recheck("rerun")).toMatchObject({
        state: "working",
        step: "check",
        reason: "checks run again",
      });

      const listed = (await tool("list_tasks")).tasks as Record<string, unknown>[];
      expect(listed.find((task) => task.task === "waiting")).toMatchObject({
        state: "working",
        step: "check",
        reason: 'queue "checks" is full',
      });
      const rerunListed = listed.find((task) => task.task === "rerun");
      expect(rerunListed).toMatchObject({ state: "working", step: "check" });
      expect(rerunListed?.reason).toBeUndefined();

      expect(await tool("read_task", { task: "waiting" })).toMatchObject({
        state: "working",
        step: "check",
        reason: 'queue "checks" is full',
      });
      const rerunRead = await tool("read_task", { task: "rerun" });
      expect(rerunRead).toMatchObject({ state: "working", step: "check" });
      expect(rerunRead.reason).toBeUndefined();

      const httpList = (await httpGet("/v1/tasks")).tasks as Record<string, unknown>[];
      expect(httpList.map((task) => task.agent)).toEqual(["fake", "fake"]);
      expect(httpList.find((task) => task.id === "waiting")).toMatchObject({
        state: "working",
        step: "check",
        reason: 'queue "checks" is full',
      });
      const httpRerun = httpList.find((task) => task.id === "rerun");
      expect(httpRerun).toMatchObject({ state: "working", step: "check" });
      expect(httpRerun?.reason).toBeUndefined();

      expect(await httpGet("/v1/tasks/waiting")).toMatchObject({
        state: "working",
        step: "check",
        reason: 'queue "checks" is full',
      });
      const httpReadRerun = await httpGet("/v1/tasks/rerun");
      expect(httpReadRerun).toMatchObject({ state: "working", step: "check" });
      expect(httpReadRerun.reason).toBeUndefined();
      // The note of a check run again is not a wait; the full queue is.
      expect(httpList.find((task) => task.id === "waiting")?.stepWaits).toBe(true);
      expect(httpReadRerun.stepWaits).toBeUndefined();
    } finally {
      for (const id of ["waiting", "rerun"]) {
        try {
          projects.tasks.close(id);
        } catch {
          // Already closed.
        }
      }
      if (held) releaseCheckPlace(folder);
      if (running !== undefined) await running.catch(() => undefined);
      await server.stop();
      store.close();
    }
  });
});
