/** Shared helpers for the measurement scripts: temporary homes, a serve process, ps samples and MCP calls. */

import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSessionToken, openProjects, openStore } from "../../src/index.ts";
import {
  killProcessGroup,
  listEnvCarriers,
  processTree,
  readProcessTable,
  type ProcessRow,
} from "../../src/platform/index.ts";

export const REPO_ROOT = resolve(import.meta.dir, "../..");
export const BIN = join(REPO_ROOT, "bin/operad.ts");
export const BUN = process.execPath;

/** The environment variable that marks every process started for one serve measurement. */
export const MEASURE_CHILD_ENV = "OPERAD_MEASURE_CHILD";

const tempRoots = new Set<string>();
const activeServes = new Set<ServeChild>();
let handlersInstalled = false;
let stoppingProcess = false;
let cleaning: Promise<void> | undefined;
let nextServerId = 1;

export function makeTempRoot(prefix = "operad-measure-"): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempRoots.add(root);
  return root;
}

export function removePath(path: string): void {
  rmSync(path, { recursive: true, force: true });
  tempRoots.delete(path);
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
      const project = openProjects({ store, projectPath: repo, home });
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
export function childEnv(
  userHome: string,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) env[name] = value;
  }
  env["HOME"] = userHome;
  delete env["OPERAD_HOME"];
  delete env["OPERAD_PORT"];
  delete env["BUN_RUNTIME_TRANSPILER_CACHE_PATH"];
  for (const [name, value] of Object.entries(extra)) env[name] = value;
  return env;
}

function rowIdentity(row: Pick<ProcessRow, "pid" | "startSec">): string {
  return `${row.pid}@${row.startSec}`;
}

/** Every live process of one serve: its tree, the marker carriers and any earlier tracked row. */
async function relatedRows(
  serve: ServeChild,
  rows: readonly ProcessRow[],
  tracked: ReadonlyMap<string, ProcessRow> = new Map(),
): Promise<readonly ProcessRow[]> {
  const found = new Map<string, ProcessRow>();
  const addTree = (root: number): void => {
    const rootRow = rows.find((row) => row.pid === root);
    if (rootRow !== undefined) found.set(rowIdentity(rootRow), rootRow);
    for (const row of processTree(rows, root)) found.set(rowIdentity(row), row);
  };
  if (rows.some((row) => row.pid === serve.pid)) addTree(serve.pid);
  let carriers: readonly number[] = [];
  try {
    carriers = await listEnvCarriers(MEASURE_CHILD_ENV, serve.marker);
  } catch {
    carriers = [];
  }
  for (const pid of carriers) {
    if (rows.some((row) => row.pid === pid)) addTree(pid);
  }
  for (const [key, saved] of tracked) {
    const live = rows.find((row) => rowIdentity(row) === key && row.startSec === saved.startSec);
    if (live !== undefined) found.set(key, live);
  }
  return [...found.values()].filter((row) => row.pid !== process.pid);
}

export class ServeChild {
  readonly pid: number;
  readonly marker: string;
  readonly exited: Promise<number | null>;
  private readonly child: ChildProcess;
  private stderrBuffer = "";
  private code: number | null = null;
  private finishedFlag = false;
  private stopping: Promise<void> | undefined;

  constructor(child: ChildProcess, marker: string) {
    if (child.pid === undefined) throw new Error("the serve process has no pid");
    this.child = child;
    this.pid = child.pid;
    this.marker = marker;
    if (child.stderr !== null) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        this.stderrBuffer += chunk;
      });
    }
    this.exited = new Promise((resolveExited) => {
      let settled = false;
      const finish = (code: number | null): void => {
        if (settled) return;
        settled = true;
        this.code = code ?? this.code;
        this.finishedFlag = true;
        resolveExited(this.code);
      };
      child.once("error", (error) => {
        this.stderrBuffer += `\n${error.message}`;
        finish(this.code);
      });
      child.once("exit", (code) => {
        this.code = code;
        this.finishedFlag = true;
      });
      child.once("close", (code) => finish(code ?? this.code));
    });
  }

  get finished(): boolean {
    return this.finishedFlag;
  }

  get exitCode(): number | null {
    return this.code;
  }

  stderrText(): string {
    return this.stderrBuffer;
  }

  /** Stops the serve group and every process it started, then checks that none is left. */
  stop(graceMs = 2000): Promise<void> {
    this.stopping ??= this.stopNow(graceMs);
    return this.stopping;
  }

  private async stopNow(graceMs: number): Promise<void> {
    try {
      const selfRows = await readProcessTable().catch(() => []);
      const selfPgids = new Set(
        selfRows.filter((row) => row.pid === process.pid).map((row) => row.pgid),
      );
      const initialRows = await relatedRows(this, selfRows);
      const tracked = new Map(initialRows.map((row) => [rowIdentity(row), row]));
      const groups = new Set<number>();
      if (!this.finished && !selfPgids.has(this.pid)) groups.add(this.pid);
      for (const row of initialRows) {
        if (row.pgid > 1 && !selfPgids.has(row.pgid)) groups.add(row.pgid);
      }
      const signalGroups = (signal: NodeJS.Signals): void => {
        for (const pgid of groups) killProcessGroup(pgid, signal);
      };
      const liveRelated = async (): Promise<readonly ProcessRow[]> => {
        const rows = await readProcessTable().catch(() => selfRows);
        return relatedRows(this, rows, tracked);
      };

      if (!this.finished || initialRows.length > 0) signalGroups("SIGTERM");
      if (!this.finished) {
        const exited = await Promise.race([
          this.exited.then(() => true),
          sleep(graceMs).then(() => false),
        ]);
        if (!exited) {
          signalGroups("SIGKILL");
          await Promise.race([this.exited, sleep(graceMs)]);
        }
      }

      let live = await liveRelated();
      if (live.length > 0) {
        for (const row of live) {
          if (row.pgid > 1 && row.pgid !== this.pid && !selfPgids.has(row.pgid)) {
            groups.add(row.pgid);
          }
        }
        signalGroups("SIGKILL");
        const deadline = performance.now() + 2000;
        while (performance.now() < deadline) {
          await sleep(50);
          const rows = await readProcessTable().catch(() => []);
          live = await relatedRows(this, rows, tracked);
          if (live.length === 0) break;
          for (const row of live) {
            if (row.pgid > 1 && !selfPgids.has(row.pgid)) {
              killProcessGroup(row.pgid, "SIGKILL");
            }
          }
        }
      }
      if (live.length > 0) {
        const names = live.map((row) => `${row.pid}: ${row.command}`).join("; ");
        throw new Error(`cleanup left processes: ${names}`);
      }
    } finally {
      activeServes.delete(this);
    }
  }
}

export function spawnServe(
  home: string,
  port: number,
  userHome: string,
  extraEnv: Readonly<Record<string, string>> = {},
  bunArgs: readonly string[] = [],
): ServeChild {
  installHandlers();
  // A home with no agents of its own gets one with no model question: a server started to be
  // measured asks no agent program of this computer.
  if (!existsSync(join(home, "agents.json"))) {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { radian: {} } }));
  }
  const marker = `${process.pid}-${nextServerId}`;
  nextServerId += 1;
  const env = childEnv(userHome, extraEnv);
  env[MEASURE_CHILD_ENV] = marker;
  const child = spawn(BUN, [...bunArgs, BIN, "serve", "--home", home, "--port", String(port)], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
    detached: true,
  });
  const serve = new ServeChild(child, marker);
  activeServes.add(serve);
  void serve.exited.then(
    () => undefined,
    () => undefined,
  );
  return serve;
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
    if (child.finished) {
      throw new Error(`serve exited (${child.exitCode}): ${child.stderrText()}`);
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
  await child.stop();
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

function errorText(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}

function cleanupAll(): Promise<void> {
  if (cleaning !== undefined) return cleaning;
  cleaning = (async () => {
    const errors: string[] = [];
    for (const serve of [...activeServes]) {
      try {
        await serve.stop(1500);
      } catch (error) {
        errors.push(errorText(error));
      }
    }
    for (const root of [...tempRoots]) {
      try {
        removePath(root);
      } catch (error) {
        errors.push(errorText(error));
      }
    }
    if (errors.length > 0) throw new Error(errors.join("; "));
  })().finally(() => {
    cleaning = undefined;
  });
  return cleaning;
}

function installHandlers(): void {
  if (handlersInstalled) return;
  handlersInstalled = true;
  const stopWith = (code: number, detail: unknown): void => {
    if (stoppingProcess) return;
    stoppingProcess = true;
    void (async () => {
      try {
        await cleanupAll();
      } catch (error) {
        process.stderr.write(`measurement cleanup failed: ${errorText(error)}\n`);
      }
      if (detail !== undefined) process.stderr.write(`${errorText(detail)}\n`);
      process.exit(code);
    })();
  };
  process.once("SIGINT", () => stopWith(130, undefined));
  process.once("SIGTERM", () => stopWith(143, undefined));
  process.on("uncaughtException", (error) => stopWith(1, error));
  process.on("unhandledRejection", (reason) => stopWith(1, reason));
}

/** Runs one measurement, cleaning every server/process and temporary root on success, error or signal. */
export async function runMeasurement(name: string, run: () => Promise<void>): Promise<void> {
  installHandlers();
  let failed: unknown;
  try {
    await run();
  } catch (error) {
    failed = error;
  }
  try {
    await cleanupAll();
  } catch (error) {
    if (failed === undefined) failed = error;
    else process.stderr.write(`${name}: cleanup failed: ${errorText(error)}\n`);
  }
  if (failed !== undefined) {
    process.stderr.write(`${name}: ${errorText(failed)}\n`);
    process.exitCode = 1;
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

export { parseCpuTime };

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
