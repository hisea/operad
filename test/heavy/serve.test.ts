/** `operad serve` as a real process on a temporary home: a task over MCP, a stop, a start again. */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { operadClient } from "../../desktop/src/api/operad-api.ts";
import { main, SERVE_STOP_POLL_MS } from "../../src/cli/main.ts";
import { startServe as openServe } from "../../src/cli/serve.ts";
import type { ServiceHost } from "../../src/cli/service.ts";
import { listen, ok, type Fixture } from "../connection/support.ts";
import { makeProject } from "../fixtures/runner-world.ts";
import { listing, runsOf, setEvents, triggerSettings, writeBriefs } from "../fixtures/trigger-world.ts";
import { APPLY_CHOICE } from "../../src/connection/index.ts";
import {
  cleanupTempRoots,
  manualClock,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
  killGroupsNaming,
} from "../support.ts";
import { holdLine, waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

const BIN = join(import.meta.dir, "../../bin/operad.ts");

const noService: ServiceHost = {
  platform: "linux",
  uid: 1,
  userHome: "/nowhere",
  run: () => Promise.resolve({ code: 1, out: "" }),
  write: () => undefined,
  remove: () => undefined, read: () => undefined, list: () => [],
  exists: () => false,
};

const children: ReturnType<typeof Bun.spawn>[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await child.exited;
    }
  }
});

function operad(home: string, args: readonly string[], port?: number) {
  const command = [process.execPath, BIN, ...args, "--home", home];
  if (port !== undefined) command.push("--port", String(port));
  const child = Bun.spawn({
    cmd: command,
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

/** Starts a serve on port 0 and resolves with its child and the address it bound. */
async function startServe(home: string): Promise<{
  readonly child: ReturnType<typeof operad>;
  readonly url: string;
}> {
  const child = operad(home, ["serve"], 0);
  const reader = child.stderr.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`serve ended: ${seen}`);
      seen += decoder.decode(chunk.value, { stream: true });
      const match = /serving on (http:\/\/\S+)/.exec(seen);
      const url = match?.[1];
      if (url !== undefined) return { child, url };
    }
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
    await Bun.write(join(home, "agents.json"), JSON.stringify({ agents: { fake: {} } }));
    await Bun.write(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: join(root, "repo") } } }));
    const first = await startServe(home);
    const port = Number(new URL(first.url).port);
    expect(existsSync(join(home, "serve.json"))).toBe(true);

    // A second serve on the same home does not start.
    const second = await output(operad(home, ["serve"], 0));
    expect(second.code).toBe(1);
    expect(second.err).toContain("already runs");

    const made = await output(operad(home, ["serve", "token", "--project", "p"], port));
    expect(made.code).toBe(0);
    const token = made.out.trim();
    expect(token).toMatch(/^operad_/);
    const client = { server: { url: first.url }, token } as unknown as Fixture;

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
    expect(await first.child.exited).toBe(0);
    clock.advance(SERVE_STOP_POLL_MS);
    expect(await stopping).toBe(0);
    expect(stoppedOut).toContain("stopped");
    expect(stoppedErr).not.toContain("still stopping");
    expect(clock.pending).toBe(0);
    expect(existsSync(join(home, "serve.json"))).toBe(false);

    const again = await startServe(home);
    const againClient = { server: { url: again.url }, token } as unknown as Fixture;
    expect(await ok(againClient, "read_task", { task })).toMatchObject({ state: "done" });
    again.child.kill("SIGTERM");
    expect(await again.child.exited).toBe(0);
  });

  test("a task that runs while the service is restarted is taken up again by the next serve", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const repo = join(root, "repo");
    const [started, again, go] = [join(root, "check.started"), join(root, "check.again"), join(root, "go")];
    // The first run holds until the stop ends it; the next one says it runs and waits for the test.
    const check = `if [ -f '${started}' ]; then touch '${again}'; ${waitLine(go)}; else touch '${started}'; ${holdLine(root)}; fi`;
    makeProject(repo, { checks: [check], openerMayAccept: true });
    await Bun.write(join(home, "agents.json"), JSON.stringify({ agents: { fake: {} } }));
    await Bun.write(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: repo } } }));
    try {
      const first = await startServe(home);
      const made = await output(operad(home, ["serve", "token", "--project", "p"], Number(new URL(first.url).port)));
      const token = made.out.trim();
      const receipt = await ok({ server: { url: first.url }, token } as unknown as Fixture, "open_task", { project: "p", title: "one", text: "do one" });
      const task = String(receipt.task);
      await waitForFile(started);

      // The signal the service manager sends a service it unloads, as it does before loading the newer server.
      first.child.kill("SIGTERM");
      expect(await first.child.exited).toBe(0);
      const second = await startServe(home);
      const client = { server: { url: second.url }, token } as unknown as Fixture;
      await waitForFile(again);
      const events = await listen(client);
      writeFileSync(go, "");
      expect((await events.next())?.meta).toMatchObject({ id: task, reason: "waiting" });
      expect(await ok(client, "read_task", { task })).toMatchObject({ state: "pending", reason: "waiting for you to accept the task" });
    } finally {
      await killGroupsNaming(root);
    }
  });

  test("serve asks about a trigger's command in the bot's chat and runs it only after the yes", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const repo = join(root, "repo");
    const run = listing(root);
    makeProject(repo, triggerSettings({ run }));
    writeBriefs(repo);
    setEvents(root, [1]);
    await Bun.write(join(home, "agents.json"), JSON.stringify({ agents: { fake: {} } }));
    await Bun.write(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: repo } } }));
    await Bun.write(join(home, "bots.json"), JSON.stringify({ bots: { ada: { agent: "fake" } } }));
    const clock = manualClock();
    const serve = await openServe({ home, port: 0, clock, log: () => undefined });
    try {
      const [question] = await serve.runner.chats.pending("bot-ada");
      if (question === undefined) throw new Error("no question");
      expect(question.details?.[0]).toEqual({ label: "Command", value: run });
      await serve.runner.triggersSettled();
      expect(runsOf(root)).toBe(0);
      await serve.runner.chats.answerQuestion("bot-ada", question.id, { choices: [APPLY_CHOICE] });
      await serve.runner.triggersSettled();
      expect(runsOf(root)).toBe(1);
      // The server's own tick runs it again when it is due.
      clock.advance(600_000);
      await serve.runner.triggersSettled();
      expect(runsOf(root)).toBe(2);
    } finally {
      await serve.stop();
    }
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
      `(trap '' TERM; ${holdLine(root)}) &`,
      `echo $! > '${childPidFile}'`,
      `touch '${marker}'`,
      "wait",
    ].join("\n");
    makeProject(repo, { prepare: [script], checks: ["true"], doneBy: "checks" });
    await Bun.write(join(home, "agents.json"), JSON.stringify({ agents: { fake: {} } }));
    await Bun.write(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: repo } } }));
    const clock = manualClock();
    const serve = await openServe({ home, port: 0, clock, log: () => undefined });
    let commandPid: number | undefined;
    let childPid: number | undefined;
    try {
      const project = serve.runner.served.find((item) => item.id === "p")?.projects;
      if (project === undefined) throw new Error("no project p");
      project.openTask({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        title: "one",
        message: "do one",
        rules: {},
      });
      await waitForFile(marker);
      commandPid = await waitForPid(pidFile);
      childPid = await waitForPid(childPidFile);

      await serve.stop();
      expect(clock.now()).toBe(0);
      await waitForGone(commandPid);
      await waitForGone(childPid);
      expect(existsSync(join(home, "serve.json"))).toBe(false);
      expect(clock.pending).toBe(0);
    } finally {
      await killGroupsNaming(root);
      await serve.stop();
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
      `(trap '' TERM; ${holdLine(root)}) &`,
      `echo $! > '${childPidFile}'`,
      `touch '${marker}'`,
      "wait",
    ].join("\n");
    makeProject(repo, {
      checks: ["true"],
      mergedCheck: { commands: [script], batch: 1 },
      doneBy: "checks",
    });
    await Bun.write(join(home, "agents.json"), JSON.stringify({ agents: { fake: {} } }));
    await Bun.write(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: repo } } }));
    const clock = manualClock();
    const serve = await openServe({ home, port: 0, clock, log: () => undefined });
    let commandPid: number | undefined;
    let childPid: number | undefined;
    try {
      const project = serve.runner.served.find((item) => item.id === "p")?.projects;
      if (project === undefined) throw new Error("no project p");
      project.openTask({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        title: "one",
        message: "do one",
        rules: {},
      });
      await waitForFile(marker);
      commandPid = await waitForPid(pidFile);
      childPid = await waitForPid(childPidFile);

      await serve.stop();
      expect(clock.now()).toBe(0);
      await waitForGone(commandPid);
      await waitForGone(childPid);
      expect(existsSync(join(repo, ".operad-worktrees", ".gates", "merge-queue"))).toBe(false);
      expect(existsSync(join(home, "serve.json"))).toBe(false);
      expect(clock.pending).toBe(0);
    } finally {
      await killGroupsNaming(root);
      await serve.stop();
    }
  });

  test("a real serve process stops on SIGTERM, ends its prepare command and leaves no run file", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const repo = join(root, "repo");
    const pidFile = join(root, "command.pid");
    const childPidFile = join(root, "command-child.pid");
    const marker = join(root, "command.started");
    const script = [
      "trap '' TERM",
      "echo prepare-log-line",
      `echo $$ > '${pidFile}'`,
      `(trap '' TERM; ${holdLine(root)}) &`,
      `echo $! > '${childPidFile}'`,
      `touch '${marker}'`,
      "wait",
    ].join("\n");
    makeProject(repo, { prepare: [script], checks: ["true"], doneBy: "checks" });
    await Bun.write(join(home, "agents.json"), JSON.stringify({ agents: { fake: {} } }));
    await Bun.write(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: repo } } }));
    const first = await startServe(home);
    let commandPid: number | undefined;
    let childPid: number | undefined;
    try {
      const port = Number(new URL(first.url).port);
      const made = await output(operad(home, ["serve", "token", "--project", "p"], port));
      expect(made.code).toBe(0);
      const token = made.out.trim();
      const client = { server: { url: first.url }, token } as unknown as Fixture;
      const receipt = await ok(client, "open_task", { project: "p", title: "one", text: "do one" });
      const task = String(receipt.task);
      await waitForFile(marker);
      commandPid = await waitForPid(pidFile);
      childPid = await waitForPid(childPidFile);

      first.child.kill("SIGTERM");
      expect(await first.child.exited).toBe(0);
      await waitForGone(commandPid);
      await waitForGone(childPid);
      expect(existsSync(join(home, "serve.json"))).toBe(false);
      expect(
        readFileSync(join(home, "logs", "p", `task-${task}-prepare-r1.log`), "utf8"),
      ).toContain("prepare-log-line");
    } finally {
      await killGroupsNaming(root);
      if (first.child.exitCode === null) {
        first.child.kill("SIGKILL");
        await first.child.exited;
      }
    }
  });

  test("doctor lines on a home with a broken projects file", async () => {
    const root = await tempRoot();
    writeFileSync(join(root, "projects.json"), "{ nope");
    const done = await output(operad(root, ["doctor"], 0));
    expect(done.code).toBe(1);
    expect(done.out).toContain("FAIL projects settings");
    expect(done.out).toContain("ok   port");
  });
});
