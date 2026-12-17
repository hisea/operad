/** Shared helpers for the measurement scripts: temporary homes, a serve process, ps samples and MCP calls. */

import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSessionToken, openProjects, openStore } from "../../src/index.ts";

export const REPO_ROOT = resolve(import.meta.dir, "../..");
export const BIN = join(REPO_ROOT, "bin/operad.ts");
export const BUN = process.execPath;

export function makeTempRoot(prefix = "operad-measure-"): string {
  return mkdtempSync(join(realpathSync(tmpdir()), prefix));
}

export function removePath(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

export function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("no port was given"));
        return;
      }
      const port = address.port;
      server.close(() => resolvePort(port));
    });
  });
}

export function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, ...args],
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

export function makeProjectRepo(repo: string, settings: Record<string, unknown>): void {
  mkdirSync(join(repo, ".operad"), { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "measure"]);
  git(repo, ["config", "user.email", "measure@example.com"]);
  writeFileSync(join(repo, ".gitignore"), ".operad/\n.operad-worktrees/\n");
  writeFileSync(
    join(repo, ".operad", "project.json"),
    JSON.stringify({ remote: null, ...settings }),
  );
  git(repo, ["add", ".gitignore"]);
  git(repo, ["commit", "-qm", "start"]);
}

export interface HomeSeed {
  /** How many closed tasks to store in the home's project. */
  readonly tasks: number;
  readonly projectSettings: Record<string, unknown>;
  readonly agents: Record<string, Record<string, unknown>>;
  /** Make a session token for the seed session; its value is returned. */
  readonly token: boolean;
}

export interface SeededHome {
  readonly home: string;
  readonly repo: string;
  readonly token: string | undefined;
}

/** Makes a temporary operad home with one git project, optional closed tasks and an optional token. */
export function seedHome(home: string, seed: HomeSeed): SeededHome {
  mkdirSync(home, { recursive: true });
  const repo = join(home, "repo");
  makeProjectRepo(repo, seed.projectSettings);
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: "repo" } } }));
  writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: seed.agents }));
  const store = openStore({ path: join(home, "store.sqlite") });
  let token: string | undefined;
  try {
    if (seed.token) {
      token = createSessionToken(store, { session: "lead", projects: ["p"] }).token;
    }
    if (seed.tasks > 0) {
      const project = openProjects({ store, projectPath: repo });
      for (let index = 0; index < seed.tasks; index += 1) {
        const task = project.openTask({
          owner: { type: "project", id: "p" },
          opener: { type: "session", id: "lead" },
          title: `stored task ${index + 1}`,
          message: `stored task ${index + 1}`,
        });
        project.tasks.close(task.id);
      }
    }
  } finally {
    store.close();
  }
  return token === undefined ? { home, repo, token: undefined } : { home, repo, token };
}

export function copyHome(source: string, destination: string): void {
  cpSync(source, destination, { recursive: true });
}

/** A child environment that keeps every home path inside the temporary measurement root. */
export function childEnv(userHome: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) env[name] = value;
  }
  env["HOME"] = userHome;
  delete env["OPERAD_HOME"];
  delete env["OPERAD_PORT"];
  return env;
}

export type ServeChild = Bun.Subprocess<"ignore", "ignore", "pipe">;

export function spawnServe(home: string, port: number, userHome: string): ServeChild {
  return Bun.spawn({
    cmd: [BUN, BIN, "serve", "--home", home, "--port", String(port)],
    env: childEnv(userHome),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
}

/** Waits until the server answers an HTTP request on its port, returning elapsed milliseconds. */
export async function waitForServe(
  child: ServeChild,
  port: number,
  timeoutMs = 15_000,
): Promise<number> {
  const url = `http://127.0.0.1:${port}/mcp`;
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      const stderr = await new Response(child.stderr).text();
      throw new Error(`serve exited (${child.exitCode}): ${stderr}`);
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        signal: AbortSignal.timeout(1000),
      });
      await response.body?.cancel();
      if (response.status === 401) return performance.now() - started;
    } catch {
      // Not listening yet.
    }
    await sleep(1);
  }
  throw new Error(`serve did not answer on port ${port} in ${timeoutMs} ms`);
}

export async function stopServe(child: ServeChild): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  const exited = await Promise.race([
    child.exited.then(() => true),
    sleep(5000).then(() => false),
  ]);
  if (!exited) {
    child.kill("SIGKILL");
    await child.exited;
  }
}

export async function startServe(
  home: string,
  userHome: string,
  timeoutMs = 15_000,
): Promise<{ readonly child: ServeChild; readonly port: number; readonly startMs: number }> {
  const port = await freePort();
  const child = spawnServe(home, port, userHome);
  try {
    const startMs = await waitForServe(child, port, timeoutMs);
    return { child, port, startMs };
  } catch (error) {
    await stopServe(child);
    throw error;
  }
}

function parseCpuTime(text: string): number {
  const trimmed = text.trim();
  const withHours = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (withHours !== null) {
    return Number(withHours[1]) * 3600 + Number(withHours[2]) * 60 + Number(withHours[3]);
  }
  const withMinutes = /^(\d+):(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (withMinutes !== null) {
    return Number(withMinutes[1]) * 60 + Number(withMinutes[2]);
  }
  return Number(trimmed);
}

export interface ProcessSample {
  readonly rssBytes: number;
  readonly cpuSeconds: number;
}

/** One ps sample of a process: resident set size and cumulative CPU time. */
export function sampleProcess(pid: number): ProcessSample {
  const result = Bun.spawnSync({
    cmd: ["ps", "-o", "rss=", "-o", "time=", "-p", String(pid)],
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });
  if (result.exitCode !== 0) {
    throw new Error(`ps failed for pid ${pid}: ${result.stderr.toString()}`);
  }
  const text = result.stdout.toString().trim();
  const match = /^(\d+)\s+(.+)$/.exec(text);
  if (match === null) throw new Error(`ps gave no row for pid ${pid}: ${JSON.stringify(text)}`);
  const rssKiB = Number(match[1]);
  const timeText = match[2];
  if (timeText === undefined) throw new Error(`ps gave no cpu time for pid ${pid}`);
  return { rssBytes: rssKiB * 1024, cpuSeconds: parseCpuTime(timeText) };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function mcpCall(
  port: number,
  token: string,
  id: number,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error("MCP answer is not an object");
  if (body["error"] !== undefined) throw new Error(`MCP error: ${JSON.stringify(body["error"])}`);
  const result = body["result"];
  if (!isRecord(result)) throw new Error("MCP result is not an object");
  return result;
}

export async function callTool(
  port: number,
  token: string,
  id: number,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await mcpCall(port, token, id, "tools/call", { name, arguments: args });
  if (Array.isArray(result["content"])) {
    const first = result["content"][0];
    if (isRecord(first) && typeof first["text"] === "string" && result["isError"] === true) {
      throw new Error(`tool ${name} refused: ${first["text"]}`);
    }
  }
  const structured = result["structuredContent"];
  if (!isRecord(structured)) throw new Error(`tool ${name} gave no structured result`);
  return structured;
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    const value = sorted[middle];
    if (value === undefined) throw new Error("median of an empty list");
    return value;
  }
  const left = sorted[middle - 1];
  const right = sorted[middle];
  if (left === undefined || right === undefined) throw new Error("median of an empty list");
  return (left + right) / 2;
}

export function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
