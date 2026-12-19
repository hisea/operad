/** Where an exec link's commands run and which line it waits in, with no agent and a fake worker node. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  acquireCheckPlace,
  openProjects,
  openStore,
  releaseCheckPlace,
  setCheckQueueForProject,
  validateProjectSettings,
  type WorkerNodeHost,
} from "../../src/index.ts";
import { commitFile, hookTaskSaves, makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

/** What a fake node was asked to do, in order. */
interface NodeCalls {
  readonly keys: string[];
  readonly commits: string[];
  readonly lines: string[];
}

function fakeNode(calls: NodeCalls, output: (line: string) => string): WorkerNodeHost {
  return {
    open: () => ({
      probe: () => Promise.resolve({ ok: true }),
      bring: (request) => {
        calls.keys.push(request.projectKey);
        calls.commits.push(request.commit);
        return Promise.resolve({ ok: true, tree: `/node/place-${request.place}` });
      },
      run: (request) => {
        calls.lines.push(request.line);
        const text = output(request.line);
        if (text.length > 0) request.onOutput(text);
        return Promise.resolve({ exitCode: 0, signal: null, dropped: false });
      },
    }),
  };
}

/** A project whose exec link and check both use the node `linux`, with a task at its exec link. */
async function nodeWorld(output: (line: string) => string = () => "") {
  const root = await tempRoot();
  const path = join(root, "p");
  const home = join(root, "home");
  makeProject(path, {
    checks: ["check it"],
    checksQueue: "checks",
    prepare: ["prepare it"],
    defaultQueue: "code",
    doneBy: "checks",
    queues: {
      code: { agents: ["fake"], places: 1 },
      checks: { places: 1, workerNode: "linux" },
      build: { places: 1, workerNode: "linux" },
    },
    kinds: {
      code: { queue: "code", brief: "work.md", then: "package" },
      package: { queue: "build", run: ["package it"], then: "check" },
      check: { queue: "checks", run: ["check it"] },
    },
    defaultKind: "code",
  });
  mkdirSync(join(path, ".operad", "brief"), { recursive: true });
  writeFileSync(join(path, ".operad", "brief", "work.md"), "Work.");
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "worker-nodes.json"),
    JSON.stringify({ nodes: [{ name: "linux", ssh: "host", folder: "/node", bun: "/bun" }] }),
  );
  const calls: NodeCalls = { keys: [], commits: [], lines: [] };
  const store = openStore({ path: join(root, "store.sqlite"), follow: false });
  hookTaskSaves(store);
  const projects = openProjects({
    store,
    projectPath: path,
    projectId: "p",
    home,
    nodes: fakeNode(calls, output),
    agents: { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } },
  });
  const id = projects.openTask({
    id: "t",
    owner: { type: "project", id: "p" },
    opener: { type: "chat", id: "c" },
    message: "do it",
  }).id;
  projects.tasks.start(id);
  const tree = projects.ensureWorktree(id);
  if (tree.kind !== "ready") throw new Error(tree.message);
  commitFile(tree.path, "a.txt");
  projects.tasks.finishWork(id);
  return { calls, store, projects, id };
}

describe("an exec link whose queue names a worker node", () => {
  test("brings the link's commit to a tree of its own queue, prepares it and runs there", async () => {
    const w = await nodeWorld();
    try {
      const after = await w.projects.runChecks(w.id);
      expect(w.calls.lines.slice(0, 2)).toEqual(["prepare it", "package it"]);
      expect(after.links?.map((link) => `${link.kind} ${link.state}`)).toEqual([
        "code passed", "package passed", "check open",
      ]);
      await w.projects.runChecks(w.id);
      expect(w.calls.lines.at(-1)).toBe("check it");
      expect(new Set(w.calls.commits).size).toBe(1);
      // Place 0 of one queue is not the tree of place 0 of the other.
      expect(new Set(w.calls.keys).size).toBe(2);
    } finally {
      w.store.close();
    }
  });

  test("fails when a tracked file of the node's tree differs after the run", async () => {
    const w = await nodeWorld((line) => (line.startsWith("git ") ? "a.txt\n" : ""));
    try {
      const after = await w.projects.runChecks(w.id);
      expect(after.lastFailure).toBe("package changed files: a.txt");
      expect(after.links?.at(-1)?.state).toBe("returned");
    } finally {
      w.store.close();
    }
  });
});

describe("a queue of exec links", () => {
  test("has its own line, which follows a changed number of places", async () => {
    const projectPath = join(await tempRoot(), "p");
    const settings = (places: number) =>
      validateProjectSettings({
        defaultQueue: "code",
        queues: { code: { agents: ["fake"], places: 1 }, checks: { places: 1 }, build: { places } },
        checksQueue: "checks",
      });
    const take = (line?: string): Promise<boolean> =>
      acquireCheckPlace({ projectPath, queue: line ?? "checks", places: 1, kind: "task", line });
    expect(await take()).toBe(true);
    expect(await take("build")).toBe(true);
    let started = false;
    const waiting = take("build").then((held) => {
      started = held;
    });
    releaseCheckPlace(projectPath);
    await Promise.resolve();
    expect(started).toBe(false);
    setCheckQueueForProject(projectPath, settings(2));
    await waiting;
    expect(started).toBe(true);
    releaseCheckPlace(projectPath, "build");
    releaseCheckPlace(projectPath, "build");
  });
});
