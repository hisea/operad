/** `operad serve` as a real process on a temporary home: a task over MCP, a stop, a start again. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { operadClient } from "../../desktop/src/api/operad-api.ts";
import { main, SERVE_STOP_POLL_MS } from "../../src/cli/main.ts";
import type { ServiceHost } from "../../src/cli/service.ts";
import { listen, ok, type Fixture } from "../connection/support.ts";
import { makeProject } from "../fixtures/runner-world.ts";
import {
  cleanupTempRoots,
  manualClock,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
} from "../support.ts";

afterAll(cleanupTempRoots);

const BIN = join(import.meta.dir, "../../bin/operad.ts");

const noService: ServiceHost = {
  platform: "linux",
  uid: 1,
  userHome: "/nowhere",
  run: () => Promise.resolve({ code: 1, out: "" }),
  write: () => undefined,
  remove: () => undefined,
  exists: () => false,
};

function freePort(): number {
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = probe.port ?? 0;
  void probe.stop(true);
  return port;
}

const children: ReturnType<typeof Bun.spawn>[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await child.exited;
    }
  }
});

function operad(home: string, args: readonly string[], port: number) {
  const child = Bun.spawn({
    cmd: [process.execPath, BIN, ...args, "--home", home, "--port", String(port)],
    env: { ...process.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  children.push(child);
  return child;
}

async function output(child: ReturnType<typeof operad>): Promise<{ out: string; err: string; code: number }> {
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
}

/** Starts a serve and resolves when it says it serves. */
async function startServe(home: string, port: number) {
  const child = operad(home, ["serve"], port);
  const reader = child.stderr.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  try {
    while (!seen.includes("serving on")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`serve ended: ${seen}`);
      seen += decoder.decode(chunk.value, { stream: true });
    }
    return child;
  } catch (error) {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await child.exited;
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

describe("operad serve", () => {
  test("a task opened over MCP with the fake agent reaches done; serve stops and starts again", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    makeProject(join(root, "repo"), { openerMayAccept: true });
    await Bun.write(join(home, "agents.json"), JSON.stringify({ agents: { fake: { sessions: 1 } } }));
    await Bun.write(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: join(root, "repo") } } }));
    const port = freePort();

    const first = await startServe(home, port);
    expect(existsSync(join(home, "serve.json"))).toBe(true);

    // A second serve on the same home does not start.
    const second = await output(operad(home, ["serve"], freePort()));
    expect(second.code).toBe(1);
    expect(second.err).toContain("already runs");

    const made = await output(operad(home, ["serve", "token", "--project", "p"], port));
    expect(made.code).toBe(0);
    const token = made.out.trim();
    expect(token).toMatch(/^operad_/);
    const client = { server: { url: `http://127.0.0.1:${port}/mcp` }, token } as unknown as Fixture;

    const events = await listen(client);
    const receipt = await ok(client, "open_task", { project: "p", title: "one", text: "do one" });
    const task = String(receipt.task);
    const waiting = await events.next();
    expect(waiting?.meta).toMatchObject({ id: task, reason: "waiting" });
    await ok(client, "accept_task", { task });
    const ended = await events.next();
    expect(ended?.meta).toMatchObject({ id: task, reason: "ended" });
    expect(await ok(client, "read_task", { task })).toMatchObject({ state: "done" });
    events.close();

    // An app's token reads the resources; the session's does not.
    const app = await output(operad(home, ["serve", "token", "--client", "desktop"], port));
    expect(app.code).toBe(0);
    const appToken = app.out.trim();
    expect(appToken).toMatch(/^operad_/);
    const api = operadClient({ baseUrl: `http://127.0.0.1:${port}`, token: appToken });
    expect((await api.listProjects()).projects.map((project) => project.id)).toEqual(["p"]);
    expect(await api.readTask(task)).toMatchObject({ id: task, state: "done" });
    expect((await api.readAgentSettings()).agents.map((agent) => agent.name)).toEqual(["fake"]);
    const refused = await fetch(`http://127.0.0.1:${port}/v1/projects`, { headers: { authorization: `Bearer ${token}` } });
    expect(refused.status).toBe(401);

    const clock = manualClock();
    let stoppedOut = "";
    let stoppedErr = "";
    const stopping = main(["serve", "stop"], {}, {
      home,
      port,
      clock,
      io: {
        write: (text) => {
          stoppedOut += text;
        },
        error: (text) => {
          stoppedErr += text;
        },
      },
      host: noService,
      platform: "linux",
    });
    await clock.when(() => clock.pending > 0);
    expect(await first.exited).toBe(0);
    clock.advance(SERVE_STOP_POLL_MS);
    expect(await stopping).toBe(0);
    expect(stoppedOut).toContain("stopped");
    expect(stoppedErr).not.toContain("still stopping");
    expect(clock.pending).toBe(0);
    expect(existsSync(join(home, "serve.json"))).toBe(false);

    const again = await startServe(home, port);
    expect(await ok(client, "read_task", { task })).toMatchObject({ state: "done" });
    again.kill("SIGTERM");
    expect(await again.exited).toBe(0);
  });

  test("serve stops a long prepare command and exits quickly", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const repo = join(root, "repo");
    const pidFile = join(root, "command.pid");
    const childPidFile = join(root, "command-child.pid");
    const marker = join(root, "command.started");
    const script = [
      "trap '' TERM",
      `echo $$ > '${pidFile}'`,
      `(trap '' TERM; while true; do sleep 1; done) &`,
      `echo $! > '${childPidFile}'`,
      `touch '${marker}'`,
      "wait",
    ].join("\n");
    makeProject(repo, { prepare: [script], checks: ["true"], doneBy: "checks" });
    await Bun.write(join(home, "agents.json"), JSON.stringify({ agents: { fake: { sessions: 1 } } }));
    await Bun.write(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: repo } } }));
    const port = freePort();
    const first = await startServe(home, port);
    let commandPid: number | undefined;
    let childPid: number | undefined;
    try {
      const made = await output(operad(home, ["serve", "token", "--project", "p"], port));
      expect(made.code).toBe(0);
      const token = made.out.trim();
      const client = { server: { url: `http://127.0.0.1:${port}/mcp` }, token } as unknown as Fixture;
      const receipt = await ok(client, "open_task", { project: "p", title: "one", text: "do one" });
      expect(String(receipt.task)).toMatch(/^\d{6}-/);
      await waitForFile(marker);
      commandPid = await waitForPid(pidFile);
      childPid = await waitForPid(childPidFile);

      first.kill("SIGTERM");
      expect(await first.exited).toBe(0);
      await waitForGone(commandPid, 2_000);
      await waitForGone(childPid, 2_000);
      expect(existsSync(join(home, "serve.json"))).toBe(false);
    } finally {
      for (const pid of [commandPid, childPid]) {
        if (pid === undefined) continue;
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      if (first.exitCode === null) {
        first.kill("SIGKILL");
        await first.exited;
      }
    }
  });

  test("serve waits for a merge command that ignores TERM before it exits", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const repo = join(root, "repo");
    const pidFile = join(root, "merge.pid");
    const childPidFile = join(root, "merge-child.pid");
    const marker = join(root, "merge.started");
    const script = [
      "trap '' TERM",
      `echo $$ > '${pidFile}'`,
      `(trap '' TERM; while true; do sleep 1; done) &`,
      `echo $! > '${childPidFile}'`,
      `touch '${marker}'`,
      "wait",
    ].join("\n");
    makeProject(repo, {
      checks: ["true"],
      mergedCheck: { commands: [script], batch: 1 },
      doneBy: "checks",
    });
    await Bun.write(join(home, "agents.json"), JSON.stringify({ agents: { fake: { sessions: 1 } } }));
    await Bun.write(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: repo } } }));
    const port = freePort();
    const first = await startServe(home, port);
    let commandPid: number | undefined;
    let childPid: number | undefined;
    try {
      const made = await output(operad(home, ["serve", "token", "--project", "p"], port));
      expect(made.code).toBe(0);
      const token = made.out.trim();
      const client = { server: { url: `http://127.0.0.1:${port}/mcp` }, token } as unknown as Fixture;
      const receipt = await ok(client, "open_task", { project: "p", title: "one", text: "do one" });
      expect(String(receipt.task)).toMatch(/^\d{6}-/);
      await waitForFile(marker);
      commandPid = await waitForPid(pidFile);
      childPid = await waitForPid(childPidFile);

      first.kill("SIGTERM");
      expect(await first.exited).toBe(0);
      expect(existsSync(join(repo, ".operad-worktrees", ".gates", "merge-queue"))).toBe(false);
      await waitForGone(commandPid, 250);
      await waitForGone(childPid, 250);
      expect(existsSync(join(home, "serve.json"))).toBe(false);
    } finally {
      for (const pid of [commandPid, childPid]) {
        if (pid === undefined) continue;
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      if (first.exitCode === null) {
        first.kill("SIGKILL");
        await first.exited;
      }
    }
  });

  test("doctor lines on a home with a broken projects file", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "projects.json"), "{ nope");
    const done = await output(operad(root, ["doctor"], freePort()));
    expect(done.code).toBe(1);
    expect(done.out).toContain("FAIL projects settings");
    expect(done.out).toContain("ok   port");
  });
});
