/**
 * A project's settings for queues, in the project folder (ADR 0002 D8, D9).
 * The file's shape and bounds are in `project.schema.json` beside this module.
 */

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";

/** The file name of the project settings under a project folder. */
export const PROJECT_SETTINGS_FILE = ".operad/project.json";

/** Other file names read when the primary one is missing. */
export const PROJECT_SETTINGS_CANDIDATES: readonly string[] = [
  PROJECT_SETTINGS_FILE,
  ".operad/settings.json",
  ".operad/queues.json",
  "project.json",
  "settings.json",
  "queues.json",
];

/** The queue a project has when its settings do not name one. */
export const DEFAULT_PROJECT_QUEUE = "default";

/** One queue of a project: the agents tried in order and how many tasks run at once. */
export interface QueueSettings {
  readonly agents: readonly string[];
  readonly places: number;
}

/** The validated project settings: its queues and which one is the default. */
export interface ProjectSettings {
  readonly defaultQueue: string;
  readonly queues: Readonly<Record<string, QueueSettings>>;
}

/** What reading the project settings returned. */
export type ProjectSettingsRead =
  | { readonly ok: true; readonly settings: ProjectSettings }
  | { readonly ok: false; readonly settings: ProjectSettings; readonly message: string };

/** The primary settings file of a project folder. */
export function projectSettingsPath(projectDir: string): string {
  return join(projectDir, PROJECT_SETTINGS_FILE);
}

/** The settings a missing or unreadable file falls back to. */
export function emptyProjectSettings(): ProjectSettings {
  return { defaultQueue: DEFAULT_PROJECT_QUEUE, queues: {} };
}

/** The settings of one queue, or undefined when the project has no such queue. */
export function queueSettingsFor(
  settings: ProjectSettings,
  queue: string,
): QueueSettings | undefined {
  return settings.queues[queue];
}

/** The queue a task belongs to when it names none. */
export function defaultQueueOf(settings: ProjectSettings): string {
  return settings.defaultQueue;
}

function invalid(path: string, detail: string): ProjectSettingsRead {
  return {
    ok: false,
    settings: emptyProjectSettings(),
    message: `the project settings file "${path}" ${detail}`,
  };
}

function readAgentsList(value: unknown, at: string): readonly string[] | string {
  if (!Array.isArray(value) || value.length === 0) {
    return `${at} must be a non-empty list of agent names`;
  }
  const seen = new Set<string>();
  const agents: string[] = [];
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || item.trim().length === 0) {
      return `${at}[${index}] must be a non-empty string`;
    }
    if (seen.has(item)) return `${at} names "${item}" more than once`;
    seen.add(item);
    agents.push(item);
  }
  return agents;
}

function readQueue(value: unknown, at: string): QueueSettings | string {
  if (!isRecord(value)) return `${at} must be an object`;
  const allowed = new Set([
    "agents",
    "workers",
    "places",
    "tasks",
    "concurrency",
    "maxTasks",
    "atOnce",
  ]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return `${at}.${key} is not a queue setting`;
  }
  const rawAgents = value["agents"] ?? value["workers"];
  if (rawAgents === undefined) return `${at}.agents must be a list of agent names`;
  const agents = readAgentsList(rawAgents, `${at}.agents`);
  if (typeof agents === "string") return agents;
  const rawPlaces =
    value["places"] ?? value["tasks"] ?? value["concurrency"] ?? value["maxTasks"] ?? value["atOnce"];
  let places = 1;
  if (rawPlaces !== undefined) {
    if (typeof rawPlaces !== "number" || !Number.isInteger(rawPlaces) || rawPlaces < 1) {
      return `${at}.places must be an integer of 1 or more`;
    }
    places = rawPlaces;
  }
  return { agents, places };
}

/**
 * Validates a project's queue settings. A missing file is empty settings; a
 * file that cannot be read, is not valid JSON or breaks the schema is reported
 * with the file's path and treated as empty.
 */
export async function readProjectSettings(projectPath: string): Promise<ProjectSettingsRead> {
  let path = projectPath;
  let isFile = projectPath.endsWith(".json");
  if (!isFile) {
    try {
      isFile = (await stat(projectPath)).isFile();
    } catch {
      isFile = false;
    }
  }
  if (!isFile) {
    let found: string | undefined;
    for (const candidate of PROJECT_SETTINGS_CANDIDATES) {
      const candidatePath = join(projectPath, candidate);
      try {
        const info = await stat(candidatePath);
        if (info.isFile()) {
          found = candidatePath;
          break;
        }
      } catch (error) {
        if (!isMissingFile(error)) {
          return invalid(candidatePath, `cannot be read: ${messageOf(error)}`);
        }
      }
    }
    if (found === undefined) return { ok: true, settings: emptyProjectSettings() };
    path = found;
  }
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, settings: emptyProjectSettings() };
    return invalid(path, `cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return invalid(path, `is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) return invalid(path, "must be a JSON object");
  for (const key of Object.keys(raw)) {
    if (key !== "defaultQueue" && key !== "queues") {
      return invalid(path, `has unknown field "${key}"`);
    }
  }
  const rawQueues = raw["queues"];
  if (!isRecord(rawQueues)) return invalid(path, "queues must be an object");
  const names = Object.keys(rawQueues);
  if (names.length === 0) return invalid(path, "queues must name at least one queue");
  const queues: Record<string, QueueSettings> = {};
  for (const [name, value] of Object.entries(rawQueues)) {
    if (name.trim().length === 0) return invalid(path, "a queue name must be a non-empty string");
    const queue = readQueue(value, `queues.${name}`);
    if (typeof queue === "string") return invalid(path, queue);
    queues[name] = queue;
  }
  let defaultQueue = DEFAULT_PROJECT_QUEUE;
  if (raw["defaultQueue"] !== undefined) {
    if (typeof raw["defaultQueue"] !== "string" || raw["defaultQueue"].trim().length === 0) {
      return invalid(path, "defaultQueue must be a non-empty string");
    }
    defaultQueue = raw["defaultQueue"];
  }
  if (queues[defaultQueue] === undefined) {
    return invalid(path, `defaultQueue "${defaultQueue}" is not one of its queues`);
  }
  return { ok: true, settings: { defaultQueue, queues } };
}

/** Reads a home or project settings file path when the caller already has one. */
export const readQueuesSettings = readProjectSettings;
