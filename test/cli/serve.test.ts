import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ServeAlreadyRunning,
  readServeStopping,
  serveStoppingPath,
  startServe as openServe,
  writeServeStopping,
  type RunningServe,
} from "../../src/cli/serve.ts";
import { defaultBrief } from "../../src/index.ts";
import { loadServerKey } from "../../src/connection/node-keys.ts";
import { sourceCommit } from "../../src/connection/node-version.ts";
import { readRunFile } from "../../src/platform/home.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

const running: RunningServe[] = [];

afterEach(async () => {
  for (const serve of running.splice(0)) await serve.stop();
});

afterAll(cleanupTempRoots);

const quiet = { log: () => undefined };

async function startServe(options: Parameters<typeof openServe>[0]): Promise<RunningServe> {
  const serve = await openServe(options);
  running.push(serve);
  return serve;
}

async function startSlowStop(home: string): Promise<{
  readonly serve: RunningServe;
  readonly release: () => void;
}> {
  const serve = await openServe({ home, port: 0, ...quiet });
  const release = Promise.withResolvers<void>();
  const original = serve.runner.stop.bind(serve.runner);
  serve.runner.stop = async () => {
    await release.promise;
    await original();
  };
  return { serve, release: () => release.resolve() };
}

describe("startServe", () => {
  test("one serve for each home: a second is refused, and a stopped one gives the home back", async () => {
    const root = await tempRoot();
    const first = await startServe({ home: root, port: 0, ...quiet });
    await expect(startServe({ home: root, port: 0, ...quiet })).rejects.toBeInstanceOf(ServeAlreadyRunning);
    expect(existsSync(join(root, "serve.json"))).toBe(true);
    await first.stop();
    expect(existsSync(join(root, "serve.json"))).toBe(false);
    const again = await startServe({ home: root, port: 0, ...quiet });
    await again.stop();
    await again.stop();
  });

  test("writes when it started and which version it runs into serve.json", async () => {
    const root = await tempRoot();
    const before = Date.now();
    const serve = await startServe({ home: root, port: 0, ...quiet });
    const after = Date.now();
    const run = readRunFile(readFileSync(join(root, "serve.json"), "utf8"));
    const commit = sourceCommit();
    expect(commit).toBeDefined();
    expect(run).toMatchObject({ pid: process.pid, port: serve.port, version: commit });
    expect(run?.startedAt).toBeGreaterThanOrEqual(before);
    expect(run?.startedAt).toBeLessThanOrEqual(after);
    await serve.stop();
  });

  test("serves the worker node endpoint with the home's own server key, and gives the given version", async () => {
    const root = await tempRoot();
    const serve = await startServe({ home: root, port: 0, ...quiet, nodeVersion: { commit: "a".repeat(40), root } });
    const answer = await fetch(`http://127.0.0.1:${serve.port}/worker-node/identity`);
    expect(answer.status).toBe(200);
    const { serverKey } = (await answer.json()) as { serverKey: string };
    expect(serverKey).toBe(loadServerKey(root).publicKey);
    // The apps list no node yet; a node's endpoint needs no token, every other address still does.
    expect((await fetch(`http://127.0.0.1:${serve.port}/v1/worker-nodes`)).status).toBe(401);
    await serve.stop();
  });

  test("told to, it asks each agent of its settings for its models, behind the start", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "agents.json"), JSON.stringify({ agents: { claude: {}, codex: {} } }));
    const asked: string[] = [];
    const both = Promise.withResolvers<void>();
    const models = {
      read: (agent: string) => {
        asked.push(agent);
        if (asked.length === 2) both.resolve();
        return { kind: "waiting" } as const;
      },
    };
    await startServe({ home: root, port: 0, ...quiet, models, askModels: true });
    // Nothing is asked before the start has answered.
    expect(asked).toEqual([]);
    await both.promise;
    expect(asked).toEqual(["claude", "codex"]);
  });

  test("two homes run side by side", async () => {
    const [a, b] = [await tempRoot(), await tempRoot()];
    const one = await startServe({ home: a, port: 0, ...quiet });
    const two = await startServe({ home: b, port: 0, ...quiet });
    expect(one.port).not.toBe(two.port);
    await one.stop();
    await two.stop();
  });

  test("a broken settings file stops the start and leaves the home free", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "agents.json"), "{ nope");
    await expect(startServe({ home: root, port: 0, ...quiet })).rejects.toThrow("agents.json");
    writeFileSync(join(root, "agents.json"), "{}");
    writeFileSync(join(root, "projects.json"), "[]");
    await expect(startServe({ home: root, port: 0, ...quiet })).rejects.toThrow("projects.json");
    writeFileSync(join(root, "projects.json"), "{}");
    writeFileSync(join(root, "tailnet.json"), JSON.stringify({ enabled: "yes" }));
    await expect(startServe({ home: root, port: 0, ...quiet })).rejects.toThrow("tailnet.json");
    writeFileSync(join(root, "tailnet.json"), "{}");
    await (await startServe({ home: root, port: 0, ...quiet })).stop();
  });

  test("a project with no brief gets both defaults and keeps an existing file untouched", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    mkdirSync(home);
    const one = join(root, "one");
    mkdirSync(join(one, ".operad", "brief"), { recursive: true });
    writeFileSync(join(one, ".operad", "brief", "work.md"), "my work brief\n");
    writeFileSync(
      join(home, "projects.json"),
      JSON.stringify({ projects: { one: { path: one } } }),
    );
    const logged: string[] = [];
    const serve = await startServe({ home, port: 0, log: (line) => logged.push(line) });
    try {
      expect(readFileSync(join(one, ".operad", "brief", "work.md"), "utf8")).toBe(
        "my work brief\n",
      );
      expect(readFileSync(join(one, ".operad", "brief", "review.md"), "utf8")).toBe(
        defaultBrief("review"),
      );
      expect(logged.some((line) => line.includes("review.md") && line.includes("commit"))).toBe(
        true,
      );
    } finally {
      await serve.stop();
    }
  });

  test("a port that is taken stops the start and leaves the home free", async () => {
    const root = await tempRoot();
    const held = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    await expect(startServe({ home: root, port: held.port ?? 0, ...quiet })).rejects.toThrow();
    await held.stop(true);
    expect(existsSync(join(root, "serve.json"))).toBe(false);
    await (await startServe({ home: root, port: 0, ...quiet })).stop();
  });

  test("a stale stopping marker from a crashed serve is cleared when the next serve takes the lock", async () => {
    const root = await tempRoot();
    const crashed = Bun.spawn({
      cmd: [process.execPath, "-e", "0"],
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const dead = crashed.pid;
    await crashed.exited;
    writeServeStopping(root, dead);
    expect(readServeStopping(root)).toBe(dead);
    const serve = await startServe({ home: root, port: 0, ...quiet });
    try {
      expect(readServeStopping(root)).toBeUndefined();
      expect(existsSync(serveStoppingPath(root))).toBe(false);
      expect(existsSync(join(root, "serve.json"))).toBe(true);
    } finally {
      await serve.stop();
    }
  });

  test("stop writes the stopping marker and removes it when the stop finishes", async () => {
    const home = await tempRoot();
    const { serve, release } = await startSlowStop(home);
    try {
      const stopping = serve.stop();
      expect(readServeStopping(home)).toBe(process.pid);
      expect(existsSync(serveStoppingPath(home))).toBe(true);
      release();
      await stopping;
      expect(readServeStopping(home)).toBeUndefined();
      expect(existsSync(serveStoppingPath(home))).toBe(false);
    } finally {
      release();
      await serve.stop();
    }
  });

  test("the run file is removed only after the stop finishes", async () => {
    const home = await tempRoot();
    const { serve, release } = await startSlowStop(home);
    try {
      expect(existsSync(join(home, "serve.json"))).toBe(true);
      const stopping = serve.stop();
      await Promise.resolve();
      expect(existsSync(join(home, "serve.json"))).toBe(true);
      release();
      await stopping;
      expect(existsSync(join(home, "serve.json"))).toBe(false);
    } finally {
      release();
      await serve.stop();
    }
  });
});
