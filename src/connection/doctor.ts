/** `operad doctor`: one line per check, saying why the server does not start or answer. */

import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { lstat, readFile, readdir, stat, statfs } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROGRAMS, readAgentsSettings, defaultAgentNames, readClaudeSdkFailure } from "../agents/index.ts";
import { allMcpSecretValues, memoryReadProblem, readHomeBots } from "../bots/index.ts";
import { findProgramPath } from "../platform/command-program.ts";
import { isAlive } from "../platform/file-lock.ts";
import { earlierHomeRefusal, readRunFile, runFilePath, storePath, type RunFile } from "../platform/home.ts";
import { systemClock, type Clock } from "../platform/process-group.ts";
import {
  realServiceHost,
  serviceFilePath,
  serviceSpecFor,
  serviceStatus,
  type ServiceHost,
  type ServiceSpec,
} from "../platform/service.ts";
import { isBusy } from "../platform/sqlite-open.ts";
import { readSchemaVersion } from "../platform/sqlite-schema.ts";
import { messageOf } from "../platform/support.ts";
import { checkProjectBriefs } from "../projects/brief.ts";
import { countKeptTrees, keptTreeRecords } from "../projects/cleanup.ts";
import { readHomeProjects } from "../projects/home-projects.ts";
import { projectLogDirectory } from "../projects/log.ts";
import { workerNodeRefusal } from "../projects/worker-nodes.ts";
import { openStoreReadOnly, SCHEMA_VERSION, SchemaVersionError } from "../store/index.ts";
import { expandChain } from "../tasks/chain.ts";
import { linkProblem } from "../tasks/link-check.ts";
import { readTasks } from "../tasks/persistence.ts";
import { projectSettingsPath, readProjectSettings } from "../tasks/project-settings.ts";
import { triggerLine } from "./doctor-triggers.ts";
import { checkListenAddresses, readListenSettings, type Interfaces } from "./listen.ts";
import { NODE_KEY_OBJECT_TYPE } from "./node-keys.ts";
import { sourceCommitAsync } from "./node-version.ts";
import { readTelegramSettings } from "./telegram/settings.ts";
import { telegramStatus } from "./telegram/status.ts";
import { findLibraryPath } from "./tailnet/ffi.ts";
import { tailnetReport } from "./tailnet/report.ts";
import { readTailnetSettings } from "./tailnet/settings.ts";
import { NODE_ID, NODE_TYPE, nodeDataOf } from "./tailnet/status.ts";

/** A check's state: all is well, it is off or not needed, or it failed. */
export type DoctorState = "ok" | "off" | "failed";

export interface DoctorLine {
  readonly ok: boolean;
  readonly check: string;
  readonly detail: string;
}

/** One check as the server answers it, with the fields an app words in its language. */
export interface DoctorCheck {
  readonly code: string;
  readonly state: DoctorState;
  /** The check's label, as the command prints it. */
  readonly check: string;
  /** The English detail, as the command prints it after the check's label. */
  readonly text: string;
  /** The whole line the command prints. */
  readonly line: string;
  /** Why a failed check failed, for the ones an app words with what to do. */
  readonly problem?: string;
  readonly path?: string;
  readonly name?: string;
  readonly bot?: string;
  readonly agent?: string;
  readonly project?: string;
  readonly program?: string;
  readonly address?: string;
  readonly port?: number;
  readonly pid?: number;
  readonly version?: string;
  readonly since?: number;
  readonly uptimeMs?: number;
  readonly running?: boolean;
  readonly installed?: boolean;
  readonly on?: boolean;
  readonly connected?: boolean;
  readonly schemaVersion?: number;
  readonly expectedVersion?: number;
  readonly storeBytes?: number;
  readonly logsBytes?: number;
  readonly workTreesBytes?: number;
  readonly usedBytes?: number;
  readonly freeBytes?: number;
}

/** What the server was told of itself when it runs the checks. */
export interface DoctorSelf {
  readonly pid: number;
  readonly port: number;
  readonly startedAt: number;
  readonly version?: string | undefined;
}

/** Replaces the reads of the disk sizes, for a test. */
export interface DoctorSizes {
  readonly store?: (() => Promise<number> | number) | undefined;
  readonly logs?: (() => Promise<number> | number) | undefined;
  readonly workTrees?: (() => Promise<number> | number) | undefined;
  readonly free?: (() => Promise<number> | number) | undefined;
}

/** Keeps directory sizes for a short time, so a request does not walk big folders. */
export interface DoctorSizeCache {
  read(key: string, compute: () => Promise<number>): Promise<number>;
}

export interface DoctorOptions {
  readonly home: string;
  readonly port: number;
  readonly service: ServiceSpec;
  readonly host: ServiceHost;
  /** The PATH agent programs are looked up on. */
  readonly path?: string | undefined;
  /** Replaces the check that the port can be listened on. */
  readonly portFree?: ((port: number) => Promise<boolean>) | undefined;
  /** Replaces the question whether this home's serve answers. */
  readonly serveAnswers?: ((url: string) => Promise<boolean>) | undefined;
  /** The host platform, for a test; defaults to the running one. */
  readonly platform?: NodeJS.Platform | undefined;
  /** Replaces the check for the built tailnet library. */
  readonly tailnetLibrary?: (() => string | undefined) | undefined;
  /** The interfaces listen addresses are checked against; defaults to this machine. */
  readonly interfaces?: Interfaces | undefined;
  /** The person's own home folder, for `~`; defaults to the host's or the machine's. */
  readonly userHome?: string | undefined;
  /** The clock timers and ages use; a test injects its own. */
  readonly clock?: Clock | undefined;
  /** The time now in milliseconds; defaults to the clock's or `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** How long a check that starts a program may take. */
  readonly checkTimeoutMs?: number | undefined;
  /** Reads which version this build runs; defaults to this source folder's commit. */
  readonly version?: (() => Promise<string | undefined>) | undefined;
  /** Replaces the reads of the disk sizes, for a test. */
  readonly sizes?: DoctorSizes | undefined;
  /** Keeps directory sizes for a short time; the server gives one to its checks. */
  readonly sizeCache?: DoctorSizeCache | undefined;
  /** How long a directory size is kept; defaults to five minutes. */
  readonly sizeCacheMs?: number | undefined;
  /** The server's own knowledge of itself, when the checks run inside it. */
  readonly self?: DoctorSelf | undefined;
}

/** The checks as GET /v1/doctor and the `doctor` tool answer them. */
export interface DoctorAnswer {
  /** When the checks ran, in milliseconds. */
  readonly checkedAt: number;
  /** How old the answer is now, in milliseconds. */
  readonly ageMs: number;
  readonly checks: readonly DoctorCheck[];
}

/** How long a check that starts a program may take. */
export const DOCTOR_CHECK_TIMEOUT_MS = 5_000;
/** How long the server keeps its last doctor answer. */
export const DOCTOR_CACHE_MS = 5_000;
/** How long the server keeps a folder's measured size. */
export const DOCTOR_SIZE_CACHE_MS = 5 * 60_000;

export function formatDoctorLine(line: DoctorLine): string {
  return `${line.ok ? "ok  " : "FAIL"} ${line.check}: ${line.detail}`;
}

function check(
  code: string,
  label: string,
  state: DoctorState,
  detail: string,
  values: Partial<Omit<DoctorCheck, "code" | "state" | "check" | "text" | "line">> = {},
): DoctorCheck {
  const line = formatDoctorLine({ ok: state !== "failed", check: label, detail });
  return { code, state, check: label, text: detail, line, ...values };
}

function linesOf(checks: readonly DoctorCheck[]): readonly DoctorLine[] {
  return checks.map((item) => ({ ok: item.state !== "failed", check: item.check, detail: item.text }));
}

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

/** True when something answers the MCP url, even with a refusal for a missing token. */
async function answers(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { method: "POST", signal: AbortSignal.timeout(2000) });
    return response.status === 401;
  } catch {
    return false;
  }
}

/** The name of the bot Telegram's chats are bound to, when the home has it. The setting holds the bot's id. */
async function defaultTelegramBot(home: string, bots: readonly { readonly id: string; readonly name: string }[]): Promise<string | undefined> {
  const read = await readTelegramSettings(home);
  return read.ok ? bots.find((bot) => bot.id === read.settings.bot)?.name : undefined;
}

function checkStore(home: string): DoctorCheck {
  const path = storePath(home);
  if (!existsSync(path)) {
    return check("store", "store", "off", "none yet; the first serve makes it", { path });
  }
  let database: Database | undefined;
  try {
    database = new Database(path, { readonly: true });
    const version = readSchemaVersion(database);
    if (version === undefined) {
      return check("store", "store", "failed", `${path} has no schema version`, { path });
    }
    if (version !== SCHEMA_VERSION) {
      return check(
        "store",
        "store",
        version < SCHEMA_VERSION ? "off" : "failed",
        version < SCHEMA_VERSION
          ? `schema ${version}, the next serve moves it to ${SCHEMA_VERSION}`
          : `schema ${version} is newer than this build's ${SCHEMA_VERSION}`,
        { path, schemaVersion: version, expectedVersion: SCHEMA_VERSION },
      );
    }
    return check("store", "store", "ok", `schema ${version}`, {
      path,
      schemaVersion: version,
      expectedVersion: SCHEMA_VERSION,
    });
  } catch (error) {
    return check("store", "store", "failed", `${path} cannot be opened: ${messageOf(error)}`, { path });
  } finally {
    database?.close();
  }
}

function storedTailnetNode(home: string): unknown {
  const path = storePath(home);
  if (!existsSync(path)) return undefined;
  let database: Database | undefined;
  try {
    database = new Database(path, { readonly: true });
    const row = database
      .query<{ readonly data: string }, [string, string]>(
        "SELECT data FROM objects WHERE type = ? AND id = ?",
      )
      .get(NODE_TYPE, NODE_ID);
    if (row === null) return undefined;
    const parsed: unknown = JSON.parse(row.data);
    return parsed;
  } catch {
    return undefined;
  } finally {
    database?.close();
  }
}

/** The names of the worker nodes that joined, from the store; none when it cannot be read. */
function joinedNodes(home: string): readonly string[] {
  const path = storePath(home);
  if (!existsSync(path)) return [];
  let database: Database | undefined;
  try {
    database = new Database(path, { readonly: true });
    return database
      .query<{ readonly id: string }, [string]>("SELECT id FROM objects WHERE type = ?")
      .all(NODE_KEY_OBJECT_TYPE)
      .map((row) => row.id);
  } catch {
    return [];
  } finally {
    database?.close();
  }
}

async function tailnetCheck(
  home: string,
  platform: NodeJS.Platform,
  library: () => string | undefined,
): Promise<DoctorCheck> {
  const read = await readTailnetSettings(home);
  const data = nodeDataOf(storedTailnetNode(home));
  const report = tailnetReport({ read, data, platform, library });
  const state: DoctorState = !report.ok
    ? "failed"
    : report.detail.startsWith("off") || report.detail.startsWith("not available")
      ? "off"
      : "ok";
  return check("tailnet", "tailnet", state, report.detail, {
    on: report.view.enabled,
    connected: report.view.state === "running",
    ...(report.view.address === undefined ? {} : { address: report.view.address }),
  });
}

function checkTaskLinks(home: string): DoctorCheck {
  const path = storePath(home);
  if (!existsSync(path)) {
    return check("tasks", "tasks", "off", "none yet; the first serve makes it", { path });
  }
  let store: ReturnType<typeof openStoreReadOnly> | undefined;
  try {
    store = openStoreReadOnly({ path });
    const open = readTasks(store).filter((task) => task.state !== "done" && task.state !== "closed");
    for (const task of open) {
      const problem = linkProblem(task);
      if (problem !== undefined) {
        return check("tasks", "tasks", "failed", `task ${task.id}: ${problem}`, { name: task.id });
      }
    }
    return check(
      "tasks",
      "tasks",
      "ok",
      open.length === 0 ? "no open tasks" : `${open.length} open task(s) consistent`,
      { name: String(open.length) },
    );
  } catch (error) {
    if (error instanceof SchemaVersionError) {
      const stored = checkStore(home);
      return check("tasks", "tasks", "off", `task links not read: ${stored.text}`, { path });
    }
    if (isBusy(error)) {
      return check("tasks", "tasks", "off", `task links cannot be read: ${messageOf(error)}`, { path });
    }
    return check("tasks", "tasks", "failed", `task links cannot be read: ${messageOf(error)}`, { path });
  } finally {
    store?.close();
  }
}

function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  clock: Clock,
  onTimeout: () => T,
): Promise<{ readonly value: T; readonly timedOut: boolean }> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: unknown;
    const finish = (value: T, timedOut: boolean): void => {
      if (settled) return;
      settled = true;
      clock.clearTimeout(timer);
      resolve({ value, timedOut });
    };
    timer = clock.setTimeout(() => finish(onTimeout(), true), ms);
    work.then(
      (value) => finish(value, false),
      () => finish(onTimeout(), false),
    );
  });
}

async function serviceCheck(options: DoctorOptions): Promise<DoctorCheck> {
  const timeoutMs = options.checkTimeoutMs ?? DOCTOR_CHECK_TIMEOUT_MS;
  const clock = options.clock ?? systemClock;
  const path = serviceFilePath(options.service, options.host.userHome);
  const controller = new AbortController();
  const result = await withTimeout(
    serviceStatus(options.service, options.host, controller.signal),
    timeoutMs,
    clock,
    () => {
      controller.abort();
      return { installed: false, running: false };
    },
  );
  if (result.timedOut) {
    return check("service", "service", "failed", "the service could not be checked in time", {
      installed: path !== undefined && options.host.exists(path),
      running: false,
    });
  }
  const status = result.value;
  const state: DoctorState = !status.installed ? "off" : status.running ? "ok" : "failed";
  return check(
    "service",
    "service",
    state,
    `${status.installed ? "installed" : "not installed"}, ${status.running ? "running" : "not running"}`,
    { installed: status.installed, running: status.running },
  );
}

async function portCheck(options: DoctorOptions, run: RunFile | undefined): Promise<DoctorCheck> {
  if (options.self !== undefined) {
    return check(
      "port",
      "port",
      "ok",
      `${options.self.port} is held by this serve (pid ${options.self.pid})`,
      { port: options.self.port, pid: options.self.pid, running: true },
    );
  }
  let mine: RunFile | undefined;
  if (run !== undefined && isAlive(run.pid)) mine = run;
  const heldBySelf = mine !== undefined && (await (options.serveAnswers ?? answers)(mine.url));
  if (heldBySelf && mine !== undefined) {
    return check(
      "port",
      "port",
      "ok",
      `${options.port} is held by this serve (pid ${mine.pid})`,
      { port: options.port, pid: mine.pid, running: true },
    );
  }
  const free = await (options.portFree ?? canListen)(options.port);
  return check(
    "port",
    "port",
    free ? "ok" : "failed",
    free ? `${options.port} is free` : `${options.port} is held by another program`,
    { port: options.port, running: false },
  );
}

function durationText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

async function versionCheck(
  options: DoctorOptions,
  run: RunFile | undefined,
  now: () => number,
): Promise<DoctorCheck> {
  const timeoutMs = options.checkTimeoutMs ?? DOCTOR_CHECK_TIMEOUT_MS;
  const clock = options.clock ?? systemClock;
  const liveRun = run !== undefined && isAlive(run.pid) ? run : undefined;
  const known = options.self?.version ?? liveRun?.version;
  let bound: { readonly value: string | undefined; readonly timedOut: boolean } = {
    value: known,
    timedOut: false,
  };
  if (known === undefined) {
    const controller = new AbortController();
    const readVersion =
      options.version ??
      (() => sourceCommitAsync(undefined, controller.signal));
    bound = await withTimeout(readVersion(), timeoutMs, clock, () => undefined);
    if (bound.timedOut) controller.abort();
  }
  const buildVersion = bound.timedOut ? undefined : bound.value;
  if (options.self !== undefined) {
    const version = options.self.version ?? buildVersion ?? "unknown";
    const since = options.self.startedAt;
    const elapsed = now() - since;
    return check(
      "server",
      "server",
      "ok",
      `version ${version.slice(0, 12)}, since ${new Date(since).toISOString()} (${durationText(elapsed)})`,
      {
        version,
        since,
        uptimeMs: elapsed,
        running: true,
        pid: options.self.pid,
      },
    );
  }
  if (liveRun !== undefined) {
    const version = liveRun.version ?? buildVersion ?? "unknown";
    const since = liveRun.startedAt;
    if (since !== undefined) {
      const elapsed = now() - since;
      return check(
        "server",
        "server",
        "ok",
        `version ${version.slice(0, 12)}, since ${new Date(since).toISOString()} (${durationText(elapsed)})`,
        { version, since, uptimeMs: elapsed, running: true, pid: liveRun.pid },
      );
    }
    return check("server", "server", "ok", `version ${version.slice(0, 12)}, running`, {
      version,
      running: true,
      pid: liveRun.pid,
    });
  }
  if (bound.timedOut) {
    return check("server", "server", "failed", "the version could not be told in time", {
      running: false,
    });
  }
  const version = buildVersion ?? "unknown";
  return check("server", "server", "off", `version ${version.slice(0, 12)}, not running`, {
    version,
    running: false,
  });
}

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = unit === 0 || value >= 100 ? String(Math.round(value)) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
  return `${text} ${units[unit] ?? "B"}`;
}

async function directoryBytes(path: string): Promise<number> {
  let total = 0;
  const stack = [path];
  const workers = Array.from({ length: 8 }, async () => {
    for (;;) {
      const next = stack.pop();
      if (next === undefined) return;
      let info;
      try {
        info = await lstat(next);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) continue;
      if (info.isFile()) {
        total += info.size;
        continue;
      }
      if (!info.isDirectory()) continue;
      let entries;
      try {
        entries = await readdir(next, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const child = join(next, entry.name);
        if (entry.isDirectory()) stack.push(child);
        else if (entry.isFile()) {
          try {
            total += (await lstat(child)).size;
          } catch {
            // The file went away or cannot be read.
          }
        }
      }
    }
  });
  await Promise.all(workers);
  return total;
}

async function fileBytes(paths: readonly string[]): Promise<number> {
  let total = 0;
  for (const path of paths) {
    try {
      total += (await stat(path)).size;
    } catch {
      // The file is not there.
    }
  }
  return total;
}

async function freeBytesOf(path: string): Promise<number> {
  let current = resolve(path);
  for (;;) {
    try {
      const fs = await statfs(current);
      return fs.bavail * fs.bsize;
    } catch {
      const parent = resolve(current, "..");
      if (parent === current) return 0;
      current = parent;
    }
  }
}

function sizeCacheOf(options: DoctorOptions, now: () => number): DoctorSizeCache {
  if (options.sizeCache !== undefined) return options.sizeCache;
  const ttl = options.sizeCacheMs ?? DOCTOR_SIZE_CACHE_MS;
  const kept = new Map<string, { readonly bytes: number; readonly at: number }>();
  return {
    async read(key, compute) {
      const at = now();
      const found = kept.get(key);
      if (found !== undefined && at - found.at < ttl) return found.bytes;
      const bytes = await compute();
      kept.set(key, { bytes, at });
      return bytes;
    },
  };
}

async function diskCheck(options: DoctorOptions, now: () => number): Promise<DoctorCheck> {
  const { home } = options;
  const sizes = options.sizes ?? {};
  const cache = sizeCacheOf(options, now);
  try {
    const storeBytes = await cache.read(`${home}:store`, async () =>
      await (sizes.store === undefined
        ? fileBytes([storePath(home), `${storePath(home)}-wal`, `${storePath(home)}-shm`])
        : Promise.resolve(sizes.store())),
    );
    const logsBytes = await cache.read(`${home}:logs`, async () =>
      await (sizes.logs === undefined ? directoryBytes(join(home, "logs")) : Promise.resolve(sizes.logs())),
    );
    const workTreesBytes = await cache.read(`${home}:worktrees`, async () => {
      if (sizes.workTrees !== undefined) return await Promise.resolve(sizes.workTrees());
      const trees = keptTreeRecords(storePath(home));
      let total = 0;
      for (const tree of trees) {
        if (existsSync(tree.path)) total += await directoryBytes(tree.path);
      }
      return total;
    });
    const freeBytes = await Promise.resolve(sizes.free === undefined ? freeBytesOf(home) : sizes.free());
    const usedBytes = storeBytes + logsBytes + workTreesBytes;
    return check(
      "disk",
      "disk",
      "ok",
      `store ${formatBytes(storeBytes)}, logs ${formatBytes(logsBytes)}, work trees ${formatBytes(workTreesBytes)}; ${formatBytes(freeBytes)} free`,
      { storeBytes, logsBytes, workTreesBytes, usedBytes, freeBytes },
    );
  } catch (error) {
    return check("disk", "disk", "failed", `the disk cannot be read: ${messageOf(error)}`);
  }
}

function sensitiveKey(key: string): boolean {
  return /(pass(word)?|secret|token|api[_-]?key|private|credential|auth|allowUsers|login|email|account|sign|controlUrl)/i.test(key);
}

async function walkJsonStrings(
  value: unknown,
  key: string,
  add: (text: string) => void,
  allStrings: boolean,
  underSensitive = false,
): Promise<void> {
  const sensitive = allStrings || underSensitive || sensitiveKey(key);
  if (typeof value === "string") {
    if (sensitive && value.length >= 4) add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) await walkJsonStrings(item, key, add, allStrings, sensitive);
    return;
  }
  if (typeof value !== "object" || value === null) {
    if (sensitive && (typeof value === "number" || typeof value === "boolean")) add(String(value));
    return;
  }
  for (const [childKey, child] of Object.entries(value)) {
    await walkJsonStrings(child, childKey, add, allStrings, sensitive);
  }
}

async function secretTexts(home: string, projectPaths: readonly string[]): Promise<readonly string[]> {
  const found = new Set<string>(allMcpSecretValues(home));
  const add = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed.length >= 4) found.add(trimmed);
  };
  const readJsonFile = async (path: string, allStrings: boolean): Promise<void> => {
    try {
      const text = await readFile(path, "utf8");
      const parsed: unknown = JSON.parse(text);
      await walkJsonStrings(parsed, "", add, allStrings);
    } catch {
      // A missing or broken file has no secrets to mask.
    }
  };
  const files: string[] = [];
  try {
    for (const entry of await readdir(home, { withFileTypes: true })) {
      if (
        entry.isFile() &&
        entry.name.endsWith(".json") &&
        entry.name !== "serve.json" &&
        entry.name !== "serve-stop.json" &&
        entry.name !== "serve-stopping.json"
      ) {
        files.push(join(home, entry.name));
      }
    }
  } catch {
    // The home does not exist yet.
  }
  for (const entry of files) await readJsonFile(entry, entry.endsWith("mcp-secrets.json"));
  const secretsFolder = join(home, "secrets");
  try {
    for (const entry of await readdir(secretsFolder, { withFileTypes: true })) {
      const path = join(secretsFolder, entry.name);
      if (!entry.isFile()) continue;
      try {
        const text = await readFile(path, "utf8");
        add(text);
        for (const line of text.split(/\r?\n/)) add(line);
        try {
          await walkJsonStrings(JSON.parse(text), "", add, true);
        } catch {
          // Not JSON: its lines above are the secret.
        }
      } catch {
        // A secret file that cannot be read is not shown anyway.
      }
    }
  } catch {
    // No secrets folder.
  }
  for (const path of projectPaths) {
    await readJsonFile(join(path, ".operad", "project.json"), false);
  }
  return [...found].filter((text) => text.length > 0).sort((left, right) => right.length - left.length);
}

function masker(secrets: readonly string[]): (text: string) => string {
  return (text: string): string => {
    let hidden = text;
    for (const secret of secrets) {
      if (hidden.includes(secret)) hidden = hidden.split(secret).join("***");
    }
    return hidden;
  };
}

function shortenHome(text: string, homes: readonly string[]): string {
  let shortened = text;
  const roots = [...new Set(homes.map((home) => resolve(home)))]
    .filter((home) => home.length > 1)
    .sort((left, right) => left.length - right.length);
  for (const root of roots) {
    const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`${escaped}(?=$|[\\\\/]|[^A-Za-z0-9._-])`, "g");
    shortened = shortened.replace(pattern, "~");
  }
  return shortened;
}

/** Masks secrets, then shortens the home, over every string field of every finished check. */
function finishChecks(
  checks: readonly DoctorCheck[],
  secrets: readonly string[],
  homes: readonly string[],
): readonly DoctorCheck[] {
  const mask = masker(secrets);
  // Before the home is shortened, for a secret that holds its path; after it, for one written with `~`.
  const finish = (text: string): string => mask(shortenHome(mask(text), homes));
  return checks.map((item) => {
    const fields: [string, unknown][] = Object.entries(item).map(([key, value]) => [
      key,
      typeof value === "string" ? finish(value) : value,
    ]);
    return Object.fromEntries(fields) as unknown as DoctorCheck;
  });
}

/** Runs every check once, in the command's order, and answers them as the HTTP interface and tool do. */
export async function runDoctorChecks(options: DoctorOptions): Promise<readonly DoctorCheck[]> {
  const { home } = options;
  const userHome = options.userHome ?? options.host.userHome ?? homedir();
  const now = options.now ?? options.clock?.now?.bind(options.clock) ?? Date.now;

  const homes = [userHome, home];
  const refusal = earlierHomeRefusal(home);
  if (refusal !== undefined) {
    return finishChecks([check("home", "home", "failed", refusal, { path: home })], [], homes);
  }

  const run: RunFile | undefined = await (async () => {
    try {
      return readRunFile(await readFile(runFilePath(home), "utf8"));
    } catch {
      return undefined;
    }
  })();

  // Independent reads and program checks start side by side.
  const storeTask = Promise.resolve(checkStore(home));
  const linksTask = Promise.resolve(checkTaskLinks(home));
  const agentsTask = readAgentsSettings(home);
  const projectsTask = readHomeProjects(home);
  const listenTask = readListenSettings(home);
  const tailnetTask = tailnetCheck(
    home,
    options.platform ?? process.platform,
    options.tailnetLibrary ?? findLibraryPath,
  );
  const botsTask = readHomeBots(home);
  const telegramTask = telegramStatus(home);
  const portTask = portCheck(options, run);
  const serviceTask = serviceCheck(options);
  const versionTask = versionCheck(options, run, now);
  const diskTask = diskCheck(options, now);

  const [store, tasks, agents, projects, listen, tailnet, bots, telegram, port, service, version, disk] =
    await Promise.all([
      storeTask,
      linksTask,
      agentsTask,
      projectsTask,
      listenTask,
      tailnetTask,
      botsTask,
      telegramTask,
      portTask,
      serviceTask,
      versionTask,
      diskTask,
    ]);

  const checks: DoctorCheck[] = [];
  const isFolder = existsSync(home) && statSync(home).isDirectory();
  checks.push(
    check(
      "home",
      "home",
      isFolder ? "ok" : "off",
      isFolder ? home : `${home} does not exist yet; serve makes it`,
      { path: home },
    ),
  );
  checks.push(store);
  checks.push(tasks);

  const old = agents.ok ? agents.oldSessions : undefined;
  const unused = old === undefined ? "" : `; "sessions" has no effect, so it can be removed (${old.join(", ")})`;
  checks.push(
    check(
      "agents-settings",
      "agents settings",
      agents.ok ? "ok" : "failed",
      agents.ok ? `valid${unused}` : agents.message,
    ),
  );
  checks.push(
    check(
      "projects-settings",
      "projects settings",
      projects.ok ? "ok" : "failed",
      projects.ok ? `valid, ${projects.projects.length} project(s)` : projects.message,
      { name: String(projects.projects.length) },
    ),
  );
  if (!listen.ok) {
    checks.push(check("listen-settings", "listen settings", "failed", listen.message));
  } else {
    const listening = checkListenAddresses(listen.addresses, options.interfaces);
    checks.push(
      check(
        "listen-settings",
        "listen settings",
        listening.ok ? "ok" : "failed",
        // The entry, not its text: what was typed there is not repeated in an answer.
        listening.ok ? "valid" : `cannot listen on addresses[${listening.index}]: ${listening.reason}`,
      ),
    );
  }
  checks.push(tailnet);
  checks.push(
    check(
      "bots-settings",
      "bots settings",
      bots.ok ? "ok" : "failed",
      bots.ok ? `valid, ${bots.bots.length} bot(s)` : bots.message,
      { name: String(bots.bots.length) },
    ),
  );
  const telegramBot = telegram.refused === true ? await defaultTelegramBot(home, bots.ok ? bots.bots : []) : undefined;
  const telegramState: DoctorState = !telegram.ok ? "failed" : telegram.on ? "ok" : "off";
  checks.push(
    check("telegram", "telegram", telegramState, telegram.detail, {
      on: telegram.on,
      connected: telegram.connected,
      ...(telegram.refused === true && telegramBot !== undefined ? { problem: "token-refused" as const, bot: telegramBot } : {}),
    }),
  );
  for (const bot of bots.bots) {
    const label = `bot ${bot.name}`;
    if (!existsSync(bot.folder) || !statSync(bot.folder).isDirectory()) {
      checks.push(
        check("bot", label, "failed", `${bot.folder} is not a folder`, {
          bot: bot.name,
          agent: bot.agent,
          path: bot.folder,
        }),
      );
      continue;
    }
    const memoryProblem = memoryReadProblem(bot);
    checks.push(
      check(
        "bot",
        label,
        memoryProblem === undefined ? "ok" : "failed",
        memoryProblem === undefined
          ? `${bot.folder}, agent ${bot.agent}, memory readable`
          : `${bot.folder}, agent ${bot.agent}, ${memoryProblem}`,
        { bot: bot.name, agent: bot.agent, path: bot.folder },
      ),
    );
  }

  for (const name of defaultAgentNames(agents.settings)) {
    const label = `agent ${name}`;
    if (!(name in AGENT_PROGRAMS)) {
      checks.push(check("agent", label, "failed", "no agent has this name", { agent: name }));
      continue;
    }
    const program = AGENT_PROGRAMS[name];
    if (program === undefined) {
      checks.push(check("agent", label, "ok", "runs inside the server", { agent: name }));
      continue;
    }
    const found = findProgramPath(program, options.path === undefined ? {} : { path: options.path });
    // An agent that is there only by default may well not be installed: nothing has failed.
    if (found === undefined && agents.settings.noFile === true) {
      checks.push(check("agent", label, "off", "not installed", { agent: name, program }));
      continue;
    }
    const failure = name === "claude" && found !== undefined ? readClaudeSdkFailure(home) : undefined;
    checks.push(
      check(
        "agent",
        label,
        found !== undefined && failure === undefined ? "ok" : "failed",
        failure ?? found ?? `${program} is not on the PATH`,
        { agent: name, program, ...(found === undefined ? {} : { path: found }) },
      ),
    );
  }

  const joined = joinedNodes(home);
  for (const project of projects.projects) {
    const label = `project ${project.id}`;
    if (!existsSync(project.path) || !statSync(project.path).isDirectory()) {
      checks.push(
        check("project", label, "failed", `${project.path} is not a folder`, {
          // A file in its place is not a missing folder.
          ...(existsSync(project.path) ? {} : { problem: "no-folder" as const }),
          project: project.id,
          path: project.path,
        }),
      );
      continue;
    }
    if (!existsSync(`${project.path}/.git`)) {
      checks.push(
        check("project", label, "failed", `${project.path} is not a git repository`, {
          project: project.id,
          path: project.path,
        }),
      );
      continue;
    }
    const settings = await readProjectSettings(project.path);
    const refusal = settings.ok ? workerNodeRefusal(settings.settings, joined) : undefined;
    const keptTrees = countKeptTrees(storePath(home), project.id);
    const settingsFile = projectSettingsPath(project.path);
    const settingsShown = existsSync(settingsFile) ? settingsFile : "default";
    const chain = settings.ok
      ? expandChain(settings.settings)
          .map((link) => link.kind)
          .join(" → ")
      : "";
    checks.push(
      check(
        "project",
        label,
        settings.ok && refusal === undefined ? "ok" : "failed",
        refusal !== undefined
          ? refusal
          : settings.ok
            ? `${project.path}, settings ${settingsShown}, tasks ${chain}${keptTrees > 0 ? `, ${keptTrees} work ${keptTrees === 1 ? "tree" : "trees"} kept with changes` : ""}`
            : settings.message,
        {
          project: project.id,
          path: project.path,
          ...(keptTrees === 0 ? {} : { name: String(keptTrees) }),
        },
      ),
    );
    const briefs = checkProjectBriefs(project.path);
    checks.push(
      check("project-brief", `project ${project.id} brief`, briefs.ok ? "ok" : "failed", briefs.detail, {
        project: project.id,
      }),
    );
    for (const [name, trigger] of Object.entries(settings.ok ? (settings.settings.triggers ?? {}) : {})) {
      const line = triggerLine({
        storePath: storePath(home),
        project: project.id,
        projectPath: project.path,
        name,
        trigger,
        hasBot: bots.bots.length > 0,
        ago: (time) => durationText(now() - time),
      });
      checks.push(
        check("trigger", `project ${project.id} trigger ${name}`, line.state, line.detail, { project: project.id, name }),
      );
    }
    const logs = projectLogDirectory(home, project.id);
    const oldLogs = join(project.path, ".operad", "logs");
    checks.push(
      check(
        "project-logs",
        `project ${project.id} logs`,
        "ok",
        existsSync(oldLogs) ? `${logs}; old ${oldLogs} can be removed by hand` : logs,
        { project: project.id, path: logs },
      ),
    );
  }

  checks.push(port);
  checks.push(service);
  checks.push(version);
  checks.push(disk);

  const secrets = await secretTexts(home, projects.projects.map((project) => project.path));
  return finishChecks(checks, secrets, homes);
}

/** Runs the checks for `operad doctor`; the command prints these lines as before. */
export async function runDoctor(options: DoctorOptions): Promise<readonly DoctorLine[]> {
  return linesOf(await runDoctorChecks(options));
}

export interface DoctorServiceOptions extends DoctorOptions {
  /** How long the last answer is kept; defaults to `DOCTOR_CACHE_MS`. */
  readonly cacheMs?: number | undefined;
}

export interface DoctorService {
  answer(): Promise<DoctorAnswer>;
}

/** One cached run for the server's HTTP route and its doctor tool. */
export function createDoctorService(options: DoctorServiceOptions): DoctorService {
  const now = options.now ?? options.clock?.now?.bind(options.clock) ?? Date.now;
  const cacheMs = options.cacheMs ?? DOCTOR_CACHE_MS;
  const sizeCache = sizeCacheOf(options, now);
  let cached: DoctorAnswer | undefined;
  let running: Promise<DoctorAnswer> | undefined;

  const build = async (): Promise<DoctorAnswer> => {
    const checkedAt = now();
    const checks = await runDoctorChecks({ ...options, now, sizeCache });
    return { checkedAt, ageMs: 0, checks };
  };
  const at = (answer: DoctorAnswer, time: number): DoctorAnswer => ({
    ...answer,
    ageMs: Math.max(0, time - answer.checkedAt),
  });
  return {
    async answer() {
      const time = now();
      if (cached !== undefined && time - cached.checkedAt < cacheMs) return at(cached, time);
      if (running !== undefined) return at(await running, now());
      const started = build();
      running = started;
      try {
        const answer = await started;
        cached = answer;
        return at(answer, now());
      } finally {
        if (running === started) running = undefined;
      }
    },
  };
}

/** A service for a running server, with the server's own port, pid and start time. */
export function createServerDoctorService(options: {
  readonly home: string;
  readonly port: number;
  readonly startedAt: number;
  readonly version?: string | undefined;
  readonly service?: ServiceSpec | undefined;
  readonly host?: ServiceHost | undefined;
  readonly path?: string | undefined;
  readonly userHome?: string | undefined;
  readonly clock?: Clock | undefined;
  readonly now?: (() => number) | undefined;
  readonly cacheMs?: number | undefined;
  readonly sizeCacheMs?: number | undefined;
  readonly sizes?: DoctorSizes | undefined;
}): DoctorService {
  const env = process.env;
  const service = options.service ?? serviceSpecFor({ home: options.home, port: options.port }, env);
  const host = options.host ?? realServiceHost();
  return createDoctorService({
    home: options.home,
    port: options.port,
    service,
    host,
    ...(options.path === undefined ? {} : { path: options.path }),
    ...(options.userHome === undefined ? {} : { userHome: options.userHome }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.cacheMs === undefined ? {} : { cacheMs: options.cacheMs }),
    ...(options.sizeCacheMs === undefined ? {} : { sizeCacheMs: options.sizeCacheMs }),
    ...(options.sizes === undefined ? {} : { sizes: options.sizes }),
    self: {
      pid: process.pid,
      port: options.port,
      startedAt: options.startedAt,
      ...(options.version === undefined ? {} : { version: options.version }),
    },
  });
}
