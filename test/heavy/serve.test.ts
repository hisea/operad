/** `operad serve` as a real process on a temporary home: a task over MCP, a stop, a start again. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listen, ok, type Fixture } from "../connection/support.ts";
import { makeProject } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const BIN = join(import.meta.dir, "../../bin/operad.ts");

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

    const stopped = await output(operad(home, ["serve", "stop"], port));
    expect(stopped.out).toContain("stopped");
    expect(await first.exited).toBe(0);
    expect(existsSync(join(home, "serve.json"))).toBe(false);

    const again = await startServe(home, port);
    expect(await ok(client, "read_task", { task })).toMatchObject({ state: "done" });
    again.kill("SIGTERM");
    expect(await again.exited).toBe(0);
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
