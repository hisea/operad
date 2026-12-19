/**
 * The home's worker nodes, in `$OPERAD_HOME/worker-nodes.json` (ADR 0002 D8).
 * A worker node is a machine other than the server's. Its address stays here;
 * a project's queue names it. The file's shape is in `worker-nodes.schema.json`.
 */

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";

/** The file name of the worker nodes under the operad home. */
export const WORKER_NODES_FILE = "worker-nodes.json";

/** The `$id` of the shipped schema. */
export const WORKER_NODES_SCHEMA = "https://operad.io/schemas/worker-nodes.schema.json";

/** How long a check waits before it looks at a worker node again. */
export const WORKER_NODE_LOOK_AGAIN_MS = 5000;

/** One worker node: a name, where to reach it, and the folder it may use. */
export interface WorkerNode {
  readonly name: string;
  readonly ssh: string;
  /** An absolute folder on the worker node. */
  readonly folder: string;
  /** The path of bun on the worker node, when it is not on the PATH. */
  readonly bun?: string | undefined;
}

/** The validated worker nodes of one home. */
export interface WorkerNodesSettings {
  readonly nodes: readonly WorkerNode[];
}

/** What reading the home's worker nodes returned. */
export type WorkerNodesRead =
  | { readonly ok: true; readonly settings: WorkerNodesSettings }
  | { readonly ok: false; readonly settings: WorkerNodesSettings; readonly message: string };

/** The file of the worker nodes in an operad home. */
export function workerNodesSettingsPath(home: string): string {
  return join(home, WORKER_NODES_FILE);
}

/** The one line a task shows while its check waits because the worker node does not answer. */
export function workerNodeDoesNotAnswer(name: string): string {
  return `worker node "${name}" does not answer`;
}

/** The one line a task shows while its check waits because the folder is missing. */
export function workerNodeHasNoFolder(name: string): string {
  return `worker node "${name}" has no folder`;
}

/** The one line a task shows while its check waits because bun is missing. */
export function workerNodeHasNoBun(name: string): string {
  return `worker node "${name}" has no bun`;
}

/** The one line that refuses a queue naming a worker node the home does not know. */
export function unknownWorkerNodeReason(queue: string, name: string): string {
  return `queue "${queue}" names worker node "${name}", which the home does not know`;
}

/** The one line when a worker node could not take the content to check. */
export function workerNodeCouldNotTake(name: string): string {
  return `worker node "${name}" could not take the content`;
}

const EMPTY: WorkerNodesSettings = { nodes: [] };

function invalid(path: string, detail: string): WorkerNodesRead {
  return {
    ok: false,
    settings: EMPTY,
    message: `the worker nodes settings file "${path}" ${detail}`,
  };
}

function isNodeFolder(value: string): boolean {
  return isAbsolute(value) || value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

function readNode(value: unknown, index: number, seen: Set<string>): WorkerNode | string {
  const at = `nodes[${index}]`;
  if (!isRecord(value)) return `${at} must be an object`;
  for (const key of Object.keys(value)) {
    if (key !== "name" && key !== "ssh" && key !== "folder" && key !== "bun") {
      return `${at} has unknown field "${key}"`;
    }
  }
  const name = value["name"];
  if (typeof name !== "string" || name.trim().length === 0) {
    return `${at}.name must be a non-empty string`;
  }
  if (seen.has(name)) return `${at}.name names "${name}" more than once`;
  seen.add(name);
  const ssh = value["ssh"];
  if (typeof ssh !== "string" || ssh.trim().length === 0) {
    return `${at}.ssh must be a non-empty string`;
  }
  if (/\s/.test(ssh) || ssh.startsWith("-") || ssh.includes(":") || ssh.includes("'")) {
    return `${at}.ssh must be a host, user@host, or an ssh config name, with no colon`;
  }
  const folder = value["folder"];
  if (typeof folder !== "string" || folder.trim().length === 0) {
    return `${at}.folder must be a non-empty string`;
  }
  if (!isNodeFolder(folder) || folder.includes("\n")) {
    return `${at}.folder must be an absolute folder`;
  }
  const bun = value["bun"];
  if (bun !== undefined) {
    if (typeof bun !== "string" || bun.trim().length === 0) {
      return `${at}.bun must be a non-empty string`;
    }
    if (!isNodeFolder(bun) || bun.includes("\n")) {
      return `${at}.bun must be an absolute path`;
    }
  }
  return {
    name,
    ssh,
    folder,
    ...(typeof bun === "string" ? { bun } : {}),
  };
}

function readSettings(text: string, path: string): WorkerNodesRead {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return invalid(path, `is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) return invalid(path, "must be a JSON object");
  for (const key of Object.keys(raw)) {
    if (key !== "nodes" && key !== "$schema") {
      return invalid(path, `has unknown field "${key}"`);
    }
  }
  if (raw["nodes"] === undefined) return { ok: true, settings: EMPTY };
  if (!Array.isArray(raw["nodes"])) return invalid(path, "nodes must be a list");
  const nodes: WorkerNode[] = [];
  const seen = new Set<string>();
  for (const [index, value] of raw["nodes"].entries()) {
    const node = readNode(value, index, seen);
    if (typeof node === "string") return invalid(path, node);
    nodes.push(node);
  }
  return { ok: true, settings: { nodes } };
}

/** Reads `worker-nodes.json`. A missing file is no worker nodes. */
export async function readWorkerNodes(home: string): Promise<WorkerNodesRead> {
  const path = workerNodesSettingsPath(home);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, settings: EMPTY };
    return invalid(path, `cannot be read: ${messageOf(error)}`);
  }
  return readSettings(text, path);
}

/** Reads `worker-nodes.json` synchronously. A missing file is no worker nodes. */
export function readWorkerNodesSync(home: string): WorkerNodesRead {
  const path = workerNodesSettingsPath(home);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, settings: EMPTY };
    return invalid(path, `cannot be read: ${messageOf(error)}`);
  }
  return readSettings(text, path);
}

/** The worker node of that name, if the home knows it. */
export function workerNodeNamed(
  settings: WorkerNodesSettings,
  name: string,
): WorkerNode | undefined {
  return settings.nodes.find((node) => node.name === name);
}

export interface NamedWorkerNode {
  readonly queue: string;
  readonly name: string;
}

/** Every queue that names a worker node, in the order the settings list them. */
export function namedWorkerNodes(settings: ProjectSettings): readonly NamedWorkerNode[] {
  const named: NamedWorkerNode[] = [];
  for (const [queue, value] of Object.entries(settings.queues)) {
    if (value.workerNode !== undefined) named.push({ queue, name: value.workerNode });
  }
  return named;
}

/**
 * The line that refuses the project settings when a queue names a worker node
 * the home does not know, or the home file itself cannot be read. Undefined
 * when every named worker node is known.
 */
export function workerNodeRefusal(
  settings: ProjectSettings,
  nodes: WorkerNodesRead,
): string | undefined {
  const named = namedWorkerNodes(settings);
  if (named.length === 0) return undefined;
  if (!nodes.ok) return nodes.message;
  const known = new Set(nodes.settings.nodes.map((node) => node.name));
  for (const entry of named) {
    if (!known.has(entry.name)) return unknownWorkerNodeReason(entry.queue, entry.name);
  }
  return undefined;
}

/** The queues of one project that name this worker node. */
export function queuesUsingNode(settings: ProjectSettings, name: string): readonly string[] {
  return namedWorkerNodes(settings)
    .filter((entry) => entry.name === name)
    .map((entry) => entry.queue);
}
