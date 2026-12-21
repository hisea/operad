/**
 * Measures a serve on a copy of a real home: what each kind of request costs
 * the serve process in CPU, its idle CPU, and its CPU and memory while tasks
 * change and the apps and leads read as they do.
 *
 * The copy is made by hand first (never point this at a live home): back up
 * the store with `sqlite3 <home>/store.sqlite ".backup <copy>/home/store.sqlite"`,
 * give the copy its own `projects.json` naming empty git repositories and an
 * `agents.json` with only the agent `fake`, so no real agent and no real
 * folder is touched.
 *
 * Run: bun scripts/measure/serve-copy.ts <copy root> [--profile]
 * `<copy root>/home` is the copied home and `<copy root>/user` the user home
 * the serve gets; with `--profile` the serve writes a CPU profile in
 * `<copy root>/prof`.
 */

import { join } from "node:path";
import { openStore } from "../../src/store/index.ts";
import { createClientToken, createSessionToken } from "../../src/connection/tokens.ts";
import { readTask, readTasks, saveTask } from "../../src/tasks/persistence.ts";
import {
  freePort,
  median,
  round,
  runMeasurement,
  sampleProcess,
  sleep,
  spawnServe,
  waitForServe,
  type ServeChild,
} from "./lib.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("usage: bun scripts/measure/serve-copy.ts <copy root> [--profile]");
const profile = process.argv.includes("--profile");
const home = join(root, "home");
const userHome = join(root, "user");
const IDLE_MS = 30_000;
const BUSY_MS = 60_000;
const REQUESTS = 30;

interface Setup {
  readonly client: string;
  readonly lead: string;
  readonly project: string;
  readonly task: string;
  readonly changing: readonly string[];
}

function prepare(): Setup {
  const store = openStore({ path: join(home, "store.sqlite") });
  try {
    const stamp = Date.now().toString(36);
    const client = createClientToken(store, { client: `measure-${stamp}` }).token;
    const tasks = readTasks(store);
    const project = tasks.find((task) => task.owner.type === "project")?.owner.id;
    if (project === undefined) throw new Error("the copy has no project task");
    const lead = createSessionToken(store, { session: `measure-${stamp}`, projects: [project] }).token;
    const done = tasks.filter((task) => task.state === "done" && task.owner.id === project);
    const biggest = [...tasks].sort((left, right) => JSON.stringify(right).length - JSON.stringify(left).length)[0];
    if (biggest === undefined) throw new Error("the copy has no task");
    return { client, lead, project, task: biggest.id, changing: done.slice(-5).map((task) => task.id) };
  } finally {
    store.close();
  }
}

async function get(port: number, token: string, path: string): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${token}` } });
  await response.arrayBuffer();
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
}

let rpcId = 1;
async function tool(port: number, token: string, name: string, args: Record<string, unknown>): Promise<void> {
  rpcId += 1;
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await response.text();
  if (!response.ok || text.includes('"isError":true')) throw new Error(`${name}: ${response.status} ${text.slice(0, 200)}`);
}

function cpu(serve: ServeChild): number {
  return sampleProcess(serve.pid).cpuSeconds;
}

async function perKind(serve: ServeChild, port: number, setup: Setup): Promise<void> {
  const kinds: [string, () => Promise<void>][] = [
    ["GET /v1/projects", () => get(port, setup.client, "/v1/projects")],
    ["GET /v1/tasks", () => get(port, setup.client, "/v1/tasks")],
    ["GET /v1/tasks?project=<p>", () => get(port, setup.client, `/v1/tasks?project=${setup.project}`)],
    ["GET /v1/inbox", () => get(port, setup.client, "/v1/inbox")],
    ["GET /v1/scheduled", () => get(port, setup.client, "/v1/scheduled")],
    ["GET /v1/bots", () => get(port, setup.client, "/v1/bots")],
    ["GET /v1/sessions", () => get(port, setup.client, "/v1/sessions")],
    ["GET /v1/tasks/<biggest>", () => get(port, setup.client, `/v1/tasks/${setup.task}`)],
    ["MCP list_tasks", () => tool(port, setup.lead, "list_tasks", {})],
    ["MCP list_inbox", () => tool(port, setup.lead, "list_inbox", {})],
    ["MCP read_task <biggest>", () => tool(port, setup.lead, "read_task", { task: setup.task })],
  ];
  console.log("| request | CPU ms per request | wall ms (median) |");
  console.log("|---|---:|---:|");
  for (const [name, send] of kinds) {
    await send();
    const walls: number[] = [];
    const before = cpu(serve);
    for (let at = 0; at < REQUESTS; at += 1) {
      const started = performance.now();
      await send();
      walls.push(performance.now() - started);
    }
    const spent = cpu(serve) - before;
    console.log(`| ${name} | ${round((spent * 1000) / REQUESTS, 1)} | ${round(median(walls), 1)} |`);
  }
}

/** An app following the change stream: each change reads the inbox and the project's tasks again, at most every 250 ms. */
function follower(port: number, setup: Setup, stop: AbortSignal, counts: { reads: number; events: number }): Promise<void> {
  let reading = false;
  let again = false;
  const read = async (): Promise<void> => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      do {
        again = false;
        await Promise.all([get(port, setup.client, "/v1/inbox"), get(port, setup.client, `/v1/tasks?project=${setup.project}`)]);
        counts.reads += 2;
        await sleep(250);
      } while (again && !stop.aborted);
    } finally {
      reading = false;
    }
  };
  return (async () => {
    const response = await fetch(`http://127.0.0.1:${port}/v1/events`, {
      headers: { authorization: `Bearer ${setup.client}`, accept: "text/event-stream" },
      signal: stop,
    });
    if (response.body === null) return;
    const decoder = new TextDecoder();
    try {
      for await (const chunk of response.body) {
        const text = decoder.decode(chunk, { stream: true });
        const events = text.split("\n").filter((line) => line.startsWith("data:")).length;
        if (events === 0) continue;
        counts.events += events;
        void read();
      }
    } catch {
      // Stopped.
    }
  })();
}

async function busy(serve: ServeChild, port: number, setup: Setup): Promise<void> {
  const stop = new AbortController();
  const counts = { reads: 0, events: 0, writes: 0, leads: 0 };
  const followers = [follower(port, setup, stop.signal, counts), follower(port, setup, stop.signal, counts)];
  const writer = openStore({ path: join(home, "store.sqlite") });
  const rss: number[] = [];
  const before = cpu(serve);
  const started = performance.now();
  let tick = 0;
  try {
    while (performance.now() - started < BUSY_MS) {
      // One task changes every second, as the tasks of several agents do.
      const id = setup.changing[tick % setup.changing.length];
      const task = id === undefined ? undefined : readTask(writer, id);
      if (task !== undefined) {
        saveTask(writer, { ...task, title: `${(task.title ?? task.id).replace(/ #\d+$/, "")} #${tick}` }, "tasks:rename");
        counts.writes += 1;
      }
      // Two leads ask for the task list every 5 seconds.
      if (tick % 5 === 0) {
        await Promise.all([tool(port, setup.lead, "list_tasks", {}), tool(port, setup.lead, "list_tasks", {})]);
        counts.leads += 2;
      }
      rss.push(sampleProcess(serve.pid).rssBytes);
      tick += 1;
      await sleep(1000);
    }
  } finally {
    stop.abort();
    await Promise.all(followers);
    writer.close();
  }
  const seconds = (performance.now() - started) / 1000;
  const spent = cpu(serve) - before;
  console.log(
    `busy ${round(seconds, 1)} s: ${counts.writes} task changes, ${counts.events} change events, ` +
      `${counts.reads} list reads, ${counts.leads} list_tasks; CPU ${round((100 * spent) / seconds, 1)}% of a core; ` +
      `RSS median ${round(median(rss) / 1024 / 1024)} MiB, max ${round(Math.max(...rss) / 1024 / 1024)} MiB`,
  );
}

await runMeasurement("serve-copy", async () => {
  const setup = prepare();
  const port = await freePort();
  const bunArgs = profile ? ["--cpu-prof", "--cpu-prof-md", `--cpu-prof-dir=${join(root, "prof")}`] : [];
  const serve = spawnServe(home, port, userHome, {}, bunArgs);
  const startedAt = performance.now();
  await waitForServe(serve, port, 120_000);
  console.log(`answers after ${round(performance.now() - startedAt)} ms; CPU ${cpu(serve)} s; RSS ${round(sampleProcess(serve.pid).rssBytes / 1024 / 1024)} MiB`);
  await get(port, setup.client, "/v1/projects");
  // The first window holds the work a start does after it answers (the sweep of ended tasks' folders); the second is idle.
  for (const window of ["after the start", "idle"]) {
    const idleBefore = cpu(serve);
    await sleep(IDLE_MS);
    const idle = cpu(serve) - idleBefore;
    console.log(`${window}, ${IDLE_MS / 1000} s: CPU ${round((100 * idle * 1000) / IDLE_MS, 2)}% of a core; RSS ${round(sampleProcess(serve.pid).rssBytes / 1024 / 1024)} MiB`);
  }
  await perKind(serve, port, setup);
  await busy(serve, port, setup);
  await serve.stop(30_000);
});
