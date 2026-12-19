/** `operad doctor`: one line per check, saying why the server does not start or answer. */

import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { readAgentsSettings, defaultAgentNames } from "../agents/index.ts";
import { memoryReadProblem, readHomeBots } from "../bots/index.ts";
import {
  checkListenAddresses,
  findLibraryPath,
  libraryMissingMessage,
  NODE_ID,
  NODE_TYPE,
  nodeDataOf,
  readListenSettings,
  readTailnetSettings,
  telegramStatus,
  type Interfaces,
} from "../connection/index.ts";
import { findProgramPath } from "../platform/command-program.ts";
import { isAlive } from "../platform/file-lock.ts";
import { isBusy } from "../platform/sqlite-open.ts";
import { readSchemaVersion } from "../platform/sqlite-schema.ts";
import { messageOf } from "../platform/support.ts";
import { openStoreReadOnly, SCHEMA_VERSION, SchemaVersionError } from "../store/index.ts";
import { expandChain } from "../tasks/chain.ts";
import { linkProblem } from "../tasks/link-check.ts";
import { readTasks } from "../tasks/persistence.ts";
import { projectSettingsPath, readProjectSettings } from "../tasks/project-settings.ts";
import { countKeptTrees } from "../projects/cleanup.ts";
import { checkProjectBriefs } from "../projects/brief.ts";
import { projectLogDirectory } from "../projects/log.ts";
import {
  queuesUsingNode,
  readWorkerNodes,
  workerNodeRefusal,
  type WorkerNode,
} from "../projects/worker-nodes.ts";
import { sshNodeHost, type NodeProbe } from "../projects/node-session.ts";
import { AGENT_PROGRAMS } from "./adapters.ts";
import { readHomeProjects } from "./home-projects.ts";
import { runFilePath, storePath } from "./home.ts";
import { readRunFile } from "./serve.ts";
import { serviceStatus, type ServiceHost, type ServiceSpec } from "./service.ts";

export interface DoctorLine {
  readonly ok: boolean;
  readonly check: string;
  readonly detail: string;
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
  /** Replaces the question whether a worker node answers. */
  readonly nodeProbe?: ((node: WorkerNode) => Promise<NodeProbe>) | undefined;
}

export function formatDoctorLine(line: DoctorLine): string {
  return `${line.ok ? "ok  " : "FAIL"} ${line.check}: ${line.detail}`;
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

function checkStore(home: string): DoctorLine {
  const path = storePath(home);
  if (!existsSync(path)) return { ok: true, check: "store", detail: "none yet; the first serve makes it" };
  let database: Database | undefined;
  try {
    database = new Database(path, { readonly: true });
    const version = readSchemaVersion(database);
    if (version === undefined) return { ok: false, check: "store", detail: `${path} has no schema version` };
    if (version !== SCHEMA_VERSION) {
      return {
        ok: version < SCHEMA_VERSION,
        check: "store",
        detail:
          version < SCHEMA_VERSION
            ? `schema ${version}, the next serve moves it to ${SCHEMA_VERSION}`
            : `schema ${version} is newer than this build's ${SCHEMA_VERSION}`,
      };
    }
    return { ok: true, check: "store", detail: `schema ${version}` };
  } catch (error) {
    return { ok: false, check: "store", detail: `${path} cannot be opened: ${messageOf(error)}` };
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

async function tailnetLine(
  home: string,
  platform: NodeJS.Platform,
  library: () => string | undefined,
): Promise<DoctorLine> {
  const read = await readTailnetSettings(home);
  if (!read.ok) return { ok: false, check: "tailnet", detail: read.message };
  if (platform !== "darwin" && platform !== "linux") {
    const name = platform === "win32" ? "Windows" : platform;
    return {
      ok: !read.settings.enabled,
      check: "tailnet",
      detail:
        read.settings.enabled
          ? `on, but not available on ${name} yet; it runs on macOS and Linux`
          : `not available on ${name} yet; it runs on macOS and Linux`,
    };
  }
  const data = nodeDataOf(storedTailnetNode(home));
  if (data.state === "needs login") {
    return { ok: true, check: "tailnet", detail: "waiting for login" };
  }
  if (data.state === "running") {
    const address = data.selfAddress ?? data.selfName ?? data.url;
    return {
      ok: true,
      check: "tailnet",
      detail: address === undefined ? "connected" : `connected, ${address}`,
    };
  }
  if (library() === undefined) {
    return {
      ok: true,
      check: "tailnet",
      detail: `off; ${libraryMissingMessage()}`,
    };
  }
  return { ok: true, check: "tailnet", detail: "off" };
}


function checkTaskLinks(home: string): DoctorLine {
  const path = storePath(home);
  if (!existsSync(path)) return { ok: true, check: "tasks", detail: "none yet; the first serve makes it" };
  let store: ReturnType<typeof openStoreReadOnly> | undefined;
  try {
    store = openStoreReadOnly({ path });
    const open = readTasks(store).filter((task) => task.state !== "done" && task.state !== "closed");
    for (const task of open) {
      const problem = linkProblem(task);
      if (problem !== undefined) {
        return { ok: false, check: "tasks", detail: `task ${task.id}: ${problem}` };
      }
    }
    return {
      ok: true,
      check: "tasks",
      detail: open.length === 0 ? "no open tasks" : `${open.length} open task(s) consistent`,
    };
  } catch (error) {
    if (error instanceof SchemaVersionError) {
      return { ok: true, check: "tasks", detail: `task links not read: ${checkStore(home).detail}` };
    }
    if (isBusy(error)) {
      return { ok: true, check: "tasks", detail: `task links cannot be read: ${messageOf(error)}` };
    }
    return { ok: false, check: "tasks", detail: `task links cannot be read: ${messageOf(error)}` };
  } finally {
    store?.close();
  }
}

export async function runDoctor(options: DoctorOptions): Promise<readonly DoctorLine[]> {
  const { home } = options;
  const lines: DoctorLine[] = [];
  const add = (ok: boolean, check: string, detail: string): void => void lines.push({ ok, check, detail });

  const isFolder = existsSync(home) && statSync(home).isDirectory();
  add(true, "home", isFolder ? home : `${home} does not exist yet; serve makes it`);

  lines.push(checkStore(home));
  lines.push(checkTaskLinks(home));

  const agents = await readAgentsSettings(home);
  add(agents.ok, "agents settings", agents.ok ? "valid" : agents.message);
  const projects = await readHomeProjects(home);
  add(projects.ok, "projects settings", projects.ok ? `valid, ${projects.projects.length} project(s)` : projects.message);
  const listen = await readListenSettings(home);
  if (!listen.ok) {
    add(false, "listen settings", listen.message);
  } else {
    const listening = checkListenAddresses(listen.addresses, options.interfaces);
    add(listening.ok, "listen settings", listening.ok ? "valid" : listening.message);
  }
  lines.push(
    await tailnetLine(
      home,
      options.platform ?? process.platform,
      options.tailnetLibrary ?? findLibraryPath,
    ),
  );

  const bots = await readHomeBots(home);
  add(bots.ok, "bots settings", bots.ok ? `valid, ${bots.bots.length} bot(s)` : bots.message);
  const telegram = await telegramStatus(home);
  add(telegram.ok, "telegram", telegram.detail);
  for (const bot of bots.bots) {
    const check = `bot ${bot.name}`;
    if (!existsSync(bot.folder) || !statSync(bot.folder).isDirectory()) {
      add(false, check, `${bot.folder} is not a folder`);
      continue;
    }
    const memoryProblem = memoryReadProblem(bot);
    add(
      memoryProblem === undefined,
      check,
      memoryProblem === undefined
        ? `${bot.folder}, agent ${bot.agent}, memory readable`
        : `${bot.folder}, agent ${bot.agent}, ${memoryProblem}`,
    );
  }

  for (const name of defaultAgentNames(agents.settings)) {
    if (!(name in AGENT_PROGRAMS)) {
      add(false, `agent ${name}`, "no agent has this name");
      continue;
    }
    const program = AGENT_PROGRAMS[name];
    if (program === undefined) {
      add(true, `agent ${name}`, "runs inside the server");
      continue;
    }
    const found = findProgramPath(program, options.path === undefined ? {} : { path: options.path });
    add(found !== undefined, `agent ${name}`, found ?? `${program} is not on the PATH`);
  }

  const nodes = await readWorkerNodes(home);
  const nodeUses = new Map<string, string[]>();
  for (const project of projects.projects) {
    const check = `project ${project.id}`;
    if (!existsSync(project.path) || !statSync(project.path).isDirectory()) {
      add(false, check, `${project.path} is not a folder`);
      continue;
    }
    if (!existsSync(`${project.path}/.git`)) {
      add(false, check, `${project.path} is not a git repository`);
      continue;
    }
    const settings = await readProjectSettings(project.path);
    const refusal = settings.ok ? workerNodeRefusal(settings.settings, nodes) : undefined;
    if (settings.ok) {
      for (const node of nodes.ok ? nodes.settings.nodes : []) {
        for (const queue of queuesUsingNode(settings.settings, node.name)) {
          const list = nodeUses.get(node.name) ?? [];
          list.push(`project ${project.id} queue "${queue}"`);
          nodeUses.set(node.name, list);
        }
      }
    }
    const keptTrees = countKeptTrees(storePath(home), project.id);
    add(
      settings.ok && refusal === undefined,
      check,
      refusal !== undefined
        ? refusal
        : settings.ok
          ? `${project.path}, settings ${existsSync(projectSettingsPath(project.path)) ? projectSettingsPath(project.path) : "default"}, tasks ${expandChain(settings.settings)
              .map((link) => link.kind)
              .join(" → ")}${keptTrees > 0 ? `, ${keptTrees} work ${keptTrees === 1 ? "tree" : "trees"} kept with changes` : ""}`
          : settings.message,
    );
    const briefs = checkProjectBriefs(project.path);
    add(briefs.ok, `project ${project.id} brief`, briefs.detail);
    const logs = projectLogDirectory(home, project.id);
    const oldLogs = join(project.path, ".operad", "logs");
    add(
      true,
      `project ${project.id} logs`,
      existsSync(oldLogs)
        ? `${logs}; old ${oldLogs} can be removed by hand`
        : logs,
    );
  }

  if (!nodes.ok) {
    add(false, "worker nodes", nodes.message);
  } else {
    const probe =
      options.nodeProbe ??
      ((node: WorkerNode): Promise<NodeProbe> =>
        sshNodeHost().open(node).probe(AbortSignal.timeout(10_000)));
    for (const node of nodes.settings.nodes) {
      const result = await probe(node);
      const used = nodeUses.get(node.name) ?? [];
      const who = used.length === 0 ? "no queue uses it" : used.join(", ");
      const state = result.ok
        ? "answers"
        : result.kind === "folder"
          ? "has no folder"
          : result.kind === "bun"
            ? "has no bun"
            : "does not answer";
      add(result.ok, `worker node ${node.name}`, `${state}; ${who}`);
    }
  }

  let mine: { readonly url: string; readonly pid: number } | undefined;
  try {
    const run = readRunFile(await readFile(runFilePath(home), "utf8"));
    if (run !== undefined && isAlive(run.pid)) mine = run;
  } catch {
    // No run file: no serve.
  }
  const heldBySelf = mine !== undefined && (await (options.serveAnswers ?? answers)(mine.url));
  if (heldBySelf && mine !== undefined) {
    add(true, "port", `${options.port} is held by this serve (pid ${mine.pid})`);
  } else {
    const free = await (options.portFree ?? canListen)(options.port);
    add(free, "port", free ? `${options.port} is free` : `${options.port} is held by another program`);
  }

  const status = await serviceStatus(options.service, options.host);
  add(
    !status.installed || status.running,
    "service",
    `${status.installed ? "installed" : "not installed"}, ${status.running ? "running" : "not running"}`,
  );

  return lines;
}
