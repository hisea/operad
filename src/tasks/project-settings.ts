/**
 * A project's settings, in `<project>/.operad/project.json` (ADR 0002 D9).
 * The file's shape and bounds are in `project.schema.json` beside this module.
 * An older `.operad/dev.json` in the same folder is read when the primary file
 * is missing, so settings copied from the old repository still load.
 */

import { isKeepRunsDays, KEEP_RUNS_DAYS } from "./retention.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, normalize, sep } from "node:path";
import { DEFAULT_AGENT_NAMES } from "../agents/settings.ts";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";
import type { TaskDoneRule } from "./types.ts";

/** A settings file that cannot be read or breaks the schema. */
export class ProjectSettingsError extends Error {
  readonly field: string;

  constructor(field: string, detail: string) {
    super(detail === "" ? field : `${field}: ${detail}`);
    this.name = "ProjectSettingsError";
    this.field = field;
  }
}

/** The file name of the project settings under a project folder. */
export const PROJECT_SETTINGS_FILE = ".operad/project.json";

/** The project settings file names read under a project folder. */
export const PROJECT_SETTINGS_CANDIDATES: readonly string[] = [PROJECT_SETTINGS_FILE];

/** The `$id` of the shipped schema. */
export const PROJECT_SETTINGS_SCHEMA = "https://operad.io/schemas/project.schema.json";

/** The queue a project has when its settings do not name one. */
export const DEFAULT_PROJECT_QUEUE = "default";

/** How long one check command may run when the settings do not say. */
export const DEFAULT_COMMAND_TIMEOUT_SECS = 1800;

/** How many failed tests one command reruns alone before it just fails. */
export const DEFAULT_FAILED_RERUN_MAX = 10;

/** How a failed check command finds its failed tests and runs them again. */
export interface FailedRerun {
  /** A regex with exactly one capture group: the failed test's name. */
  readonly match: string;
  /** The command that runs one failed test; `{name}` and `{pattern}` are replaced. */
  readonly rerun: string;
  /** The most failed tests that are run again alone. */
  readonly max: number;
  /** The command that reproduces a flaky test; `{name}`, `{pattern}`, `{file}` are replaced. */
  readonly stress?: string | undefined;
  /** A path inside the project to its rule for flaky tests. */
  readonly rule?: string | undefined;
}

/** A check command: a shell line, or a line with a failed-test rerun. */
export type CheckCommand =
  | string
  | {
      readonly run: string;
      readonly failed?: FailedRerun | undefined;
      /** The queue this entry runs in, and so the machine; absent means the checks queue. */
      readonly queue?: string | undefined;
    };

/** One agent of a queue: an agent name, or the agent with the models its queue allows. */
export interface QueueAgent {
  readonly agent: string;
  /** The first is this agent's default for the queue; all are models a task may name. */
  readonly models?: readonly string[] | undefined;
}

/** A queue's agents entry: an agent name or an agent with its allowed models. */
export type QueueAgentEntry = string | QueueAgent;

/** A project's queues: the agents tried in order and how many tasks run at once. */
export interface QueueSettings {
  readonly agents: readonly QueueAgentEntry[];
  readonly places: number;
  /** The worker node this queue's checks, exec links and agents run on; absent means the server's machine. */
  readonly workerNode?: string | undefined;
}

/** A project's automatic review: its queue and rounds with majors. */
export interface ReviewSettings {
  readonly queue: string;
  readonly rounds: number;
}

/** The check of the merged main branch and how many tasks it covers at once. */
export interface MergedCheckSettings {
  readonly commands: readonly CheckCommand[];
  readonly batch: number;
}

/** How failed checks are retried and counted as flaky. */
export interface ProjectCheckSettings {
  /** How many times a plain failed command runs again; 0 turns it off. */
  readonly rerun: number;
  /** How many passes on rerun make a test flaky; 0 turns tracking off. */
  readonly flakyTask: number;
  /** The 1-minute load average below which a failed check is trusted. */
  readonly loadLimit?: number | undefined;
  /** The load above which a failure seen under load is not counted as flaky. */
  readonly flakyLoadLimit?: number | undefined;
}

/** The rules a project adds to the access profile of its tasks' agents. */
export interface ProjectAccess {
  readonly denyPaths?: readonly string[] | undefined;
  readonly denyCommands?: readonly string[] | undefined;
  readonly askCommands?: readonly string[] | undefined;
  readonly askPaths?: readonly string[] | undefined;
  readonly readPaths?: readonly string[] | undefined;
  readonly allowMcp?: readonly string[] | undefined;
}

const ACCESS_LISTS = [
  "denyPaths",
  "denyCommands",
  "askCommands",
  "askPaths",
  "readPaths",
  "allowMcp",
] as const;

/** Who a project kind hands work to: an agent, a command run, or a person. */
export type ProjectKindDoer = "agent" | "exec" | "person";

/** An agent kind: one agent in a queue works from a brief. */
export interface AgentKindSettings {
  readonly doer: "agent";
  readonly queue: string;
  readonly brief: string;
  /** False when the agent reads only; `reviews: true` also makes it false. */
  readonly changes: boolean;
  /** True when its result is a findings list and it may only read. */
  readonly reviews: boolean;
  /** When "server", the server commits what the agent leaves. */
  readonly commit?: "server" | undefined;
  readonly then?: string | undefined;
}

/** An exec kind: the server runs commands in a queue with no agents. */
export interface ExecKindSettings {
  readonly doer: "exec";
  readonly queue: string;
  readonly run: readonly CheckCommand[];
  readonly then?: string | undefined;
}

/** A person kind: the chain waits for the person. */
export interface PersonKindSettings {
  readonly doer: "person";
  readonly person: true;
  readonly then?: string | undefined;
}

/** One kind of link a project defines in its `kinds`. */
export type ProjectKind = AgentKindSettings | ExecKindSettings | PersonKindSettings;

/** The validated settings of one project, with every default filled. */
export interface ProjectSettings {
  readonly defaultQueue: string;
  readonly queues: Readonly<Record<string, QueueSettings>>;
  readonly name?: string | undefined;
  /** The remote task branches are fetched from; undefined means local main only. */
  readonly remote?: string | undefined;
  /** True when the file itself named `remote` (including null to turn it off). */
  readonly remoteSet?: boolean | undefined;
  readonly mainBranch?: string | undefined;
  readonly worktreeRoot?: string | undefined;
  readonly prepare?: readonly string[] | undefined;
  /** The default checks a task gets when it names none. */
  readonly checks?: readonly CheckCommand[] | undefined;
  /** The queue the check runs that name no queue of their own take a place in; absent means no bound. */
  readonly checksQueue?: string | undefined;
  /** The check of the merged main branch and how many tasks it covers at once. */
  readonly mergedCheck?: MergedCheckSettings | undefined;
  /** Automatic reviews: the queue and how many rounds with majors to try. */
  readonly review?: ReviewSettings | undefined;
  /** Whether a task becomes done by itself or waits to be accepted. */
  readonly doneBy?: TaskDoneRule | undefined;
  /** Whether a task's opener may accept it as done (ADR 0002 D4). */
  readonly openerMayAccept?: boolean | undefined;
  /** Globs of files, from the project root, whose changes only the person accepts. */
  readonly acceptByPerson?: readonly string[] | undefined;
  /** Added to the access profile of every task agent of the project. */
  readonly access?: ProjectAccess | undefined;
  /** The project's task kinds, when it defines a chain instead of the generated default. */
  readonly kinds?: Readonly<Record<string, ProjectKind>> | undefined;
  /** The kind a task starts with when it names none. */
  readonly defaultKind?: string | undefined;
  readonly commandTimeoutSecs?: number | undefined;
  readonly stallSecs?: number | undefined;
  readonly check?: ProjectCheckSettings | undefined;
  /** How many days the ended runs of a repeating task are kept (ADR 0002 D7). */
  readonly keepRunsDays?: number | undefined;
}

/** The full settings after reading or validating a project file. */
export interface ResolvedProjectSettings extends ProjectSettings {
  readonly remoteSet: boolean;
  readonly mainBranch: string;
  readonly worktreeRoot: string;
  readonly prepare: readonly string[];
  readonly checks: readonly CheckCommand[];
  readonly mergedCheck: MergedCheckSettings;
  readonly doneBy: TaskDoneRule;
  readonly acceptByPerson: readonly string[];
  readonly commandTimeoutSecs: number;
  readonly check: ProjectCheckSettings;
}

/** What reading a project's settings returned. */
export type ProjectSettingsRead =
  | {
      readonly ok: true;
      readonly settings: ResolvedProjectSettings;
      /** Settings the file has that the server no longer reads, as dotted names. */
      readonly ignored?: readonly string[] | undefined;
    }
  | {
      readonly ok: false;
      readonly settings: ResolvedProjectSettings;
      readonly message: string;
    };

/** The primary settings file of a project folder. */
export function projectSettingsPath(projectPath: string): string {
  return join(projectPath, PROJECT_SETTINGS_FILE);
}

/** The default settings of a project whose file sets nothing. */
export function defaultProjectSettings(): ResolvedProjectSettings {
  return {
    remote: "origin",
    remoteSet: false,
    mainBranch: "main",
    worktreeRoot: ".operad-worktrees",
    prepare: [],
    checks: [],
    mergedCheck: { commands: [], batch: 1 },
    queues: {
      [DEFAULT_PROJECT_QUEUE]: {
        agents: DEFAULT_AGENT_NAMES,
        places: 1,
      },
    },
    defaultQueue: DEFAULT_PROJECT_QUEUE,
    doneBy: "accept",
    acceptByPerson: [],
    commandTimeoutSecs: DEFAULT_COMMAND_TIMEOUT_SECS,
    check: { rerun: 0, flakyTask: 2 },
  };
}

/** The settings a missing or unreadable file falls back to. */
export function emptyProjectSettings(): ResolvedProjectSettings {
  return defaultProjectSettings();
}

/** The settings of one queue, or undefined when the project has no such queue. */
export function queueSettingsFor(
  settings: ProjectSettings,
  queue: string,
): QueueSettings | undefined {
  return settings.queues[queue];
}

/** A queue's agents as entries with their models, whether each was named plainly or with models. */
export function queueAgentEntries(queue: QueueSettings | undefined): readonly QueueAgent[] {
  if (queue === undefined) return [];
  return queue.agents.map((entry) =>
    typeof entry === "string"
      ? { agent: entry }
      : {
          agent: entry.agent,
          ...(entry.models === undefined ? {} : { models: entry.models }),
        },
  );
}

/** Every model a task of this queue may name, in the queue's order, without repeats. */
export function queueAllowedModels(queue: QueueSettings | undefined): readonly string[] {
  const models: string[] = [];
  const seen = new Set<string>();
  for (const entry of queueAgentEntries(queue)) {
    for (const model of entry.models ?? []) {
      if (seen.has(model)) continue;
      seen.add(model);
      models.push(model);
    }
  }
  return models;
}

/** The model an agent runs by default in this queue, when its entry names models. */
export function queueDefaultModelFor(
  queue: QueueSettings | undefined,
  agent: string,
): string | undefined {
  const entry = queueAgentEntries(queue).find((item) => item.agent === agent);
  return entry?.models?.[0];
}

/** The first model the queue's first agent runs by default, when it names one. */
export function queueFirstDefaultModel(queue: QueueSettings | undefined): string | undefined {
  return queueAgentEntries(queue)[0]?.models?.[0];
}

function normalizeMatchPath(value: string, field: string): string {
  let normalized = value;
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  if (normalized.split("/").includes("..")) {
    fail(field, 'must not contain ".." segments');
  }
  return normalized;
}

/** Whether a slash-separated project path matches one glob: `**` any depth, `*` one name. */
export function fileMatchesGlob(pattern: string, path: string): boolean {
  const normalizedPattern = normalizeMatchPath(pattern, "pattern");
  const normalizedPath = normalizeMatchPath(path, "path");
  let source = "^";
  for (let index = 0; index < normalizedPattern.length; ) {
    const char = normalizedPattern[index];
    if (char === "*") {
      if (normalizedPattern[index + 1] === "*") {
        while (normalizedPattern[index] === "*") index += 1;
        if (normalizedPattern[index] === "/") {
          source += "(?:.*/)?";
          index += 1;
        } else {
          source += ".*";
        }
        continue;
      }
      while (normalizedPattern[index] === "*") index += 1;
      source += "[^/]*";
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      index += 1;
      continue;
    }
    source += (char ?? "").replace(/[.+^${}()|[\]\\]/g, "\\$&");
    index += 1;
  }
  return new RegExp(`${source}$`).test(normalizedPath);
}

/** Whether any of a project's acceptByPerson globs matches the path. */
export function fileMatchesAcceptByPerson(
  patterns: readonly string[],
  path: string,
): boolean {
  return patterns.some((pattern) => fileMatchesGlob(pattern, path));
}

/** The queue a task belongs to when it names none. */
export function defaultQueueOf(settings: ProjectSettings): string {
  return settings.defaultQueue;
}

/** Resolves a possibly partial project settings value with all defaults. */
export function resolveProjectSettings(settings: ProjectSettings): ResolvedProjectSettings {
  const defaults = defaultProjectSettings();
  const hasRemote = Object.prototype.hasOwnProperty.call(settings, "remote");
  const remote =
    settings.remoteSet === true
      ? settings.remote
      : hasRemote
        ? settings.remote
        : defaults.remote;
  const queues =
    settings.queues === undefined || Object.keys(settings.queues).length === 0
      ? defaults.queues
      : settings.queues;
  const defaultQueue =
    settings.defaultQueue === undefined || settings.defaultQueue.length === 0
      ? defaults.defaultQueue
      : settings.defaultQueue;
  return {
    ...(settings.name === undefined ? {} : { name: settings.name }),
    ...(remote === undefined ? {} : { remote }),
    remoteSet: settings.remoteSet ?? defaults.remoteSet,
    mainBranch: settings.mainBranch ?? defaults.mainBranch,
    worktreeRoot: settings.worktreeRoot ?? defaults.worktreeRoot,
    prepare: settings.prepare ?? defaults.prepare,
    checks: settings.checks ?? defaults.checks,
    mergedCheck: settings.mergedCheck ?? defaults.mergedCheck,
    queues,
    defaultQueue,
    ...(settings.checksQueue === undefined ? {} : { checksQueue: settings.checksQueue }),
    ...(settings.review === undefined
      ? {}
      : {
          review: {
            queue: settings.review.queue,
            rounds: settings.review.rounds,
          },
        }),
    doneBy: settings.doneBy ?? defaults.doneBy,
    ...(settings.openerMayAccept === true ? { openerMayAccept: true } : {}),
    acceptByPerson: settings.acceptByPerson ?? defaults.acceptByPerson,
    ...(settings.access === undefined ? {} : { access: settings.access }),
    ...(settings.kinds === undefined ? {} : { kinds: settings.kinds }),
    ...(settings.defaultKind === undefined ? {} : { defaultKind: settings.defaultKind }),
    commandTimeoutSecs: settings.commandTimeoutSecs ?? defaults.commandTimeoutSecs,
    ...(settings.stallSecs === undefined ? {} : { stallSecs: settings.stallSecs }),
    check: settings.check ?? defaults.check,
    ...(settings.keepRunsDays === undefined ? {} : { keepRunsDays: settings.keepRunsDays }),
  };
}

/** The default settings as a value. */
export const DEFAULT_PROJECT_SETTINGS: ResolvedProjectSettings = defaultProjectSettings();

/** The schema file name beside the module. */
export const PROJECT_SCHEMA_FILE = "project.schema.json";

/** The folder under a project that holds the brief files kinds name. */
export const PROJECT_BRIEF_FOLDER = ".operad/brief";

function fail(field: string, detail: string): never {
  throw new ProjectSettingsError(field, detail);
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(field, "must be a non-empty string");
  }
  return value;
}

function positiveNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    fail(field, "must be a positive number");
  }
  return value;
}

function nonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    fail(field, "must be a whole number of 0 or more");
  }
  return value;
}

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    fail(field, "must be a whole number of 1 or more");
  }
  return value;
}

function relativePath(value: unknown, field: string): string {
  const path = nonEmpty(value, field);
  if (isAbsolute(path)) fail(field, "must be relative to the project");
  const normalized = normalize(path);
  if (normalized === ".." || normalized.startsWith(`..${sep}`)) {
    fail(field, "must stay inside the project");
  }
  return path;
}

function hasOneCaptureGroup(pattern: RegExp): boolean {
  // `pattern.source` has exactly one unescaped opening capture group; groups
  // inside escaped or character-class text do not count.
  let groups = 0;
  let inClass = false;
  for (let index = 0; index < pattern.source.length; index += 1) {
    const char = pattern.source[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "[") {
      inClass = true;
      continue;
    }
    if (char === "]") {
      inClass = false;
      continue;
    }
    if (inClass || char !== "(") continue;
    if (pattern.source[index + 1] === "?") {
      const rest = pattern.source.slice(index + 2);
      // Named groups capture too; lookarounds and non-capturing groups do not.
      if (rest.startsWith("<") && !rest.startsWith("<=") && !rest.startsWith("<!")) {
        groups += 1;
      }
      continue;
    }
    groups += 1;
  }
  return groups === 1;
}

function failedRerun(value: unknown, field: string): FailedRerun {
  if (!isRecord(value)) fail(field, "must be an object");
  const raw = value;
  for (const key of Object.keys(raw)) {
    if (
      key !== "match" &&
      key !== "rerun" &&
      key !== "max" &&
      key !== "stress" &&
      key !== "rule"
    ) {
      fail(`${field}.${key}`, "is not a failed-test setting");
    }
  }
  const match = nonEmpty(raw["match"], `${field}.match`);
  let pattern: RegExp;
  try {
    pattern = new RegExp(match);
  } catch {
    fail(`${field}.match`, "must be a valid regular expression");
  }
  if (!hasOneCaptureGroup(pattern)) {
    fail(`${field}.match`, "must have exactly one capture group");
  }
  const rerun = nonEmpty(raw["rerun"], `${field}.rerun`);
  let max = DEFAULT_FAILED_RERUN_MAX;
  if (raw["max"] !== undefined) max = positiveInteger(raw["max"], `${field}.max`);
  let stress: string | undefined;
  if (raw["stress"] !== undefined) stress = nonEmpty(raw["stress"], `${field}.stress`);
  let rule: string | undefined;
  if (raw["rule"] !== undefined) rule = relativePath(raw["rule"], `${field}.rule`);
  return {
    match,
    rerun,
    max,
    ...(stress === undefined ? {} : { stress }),
    ...(rule === undefined ? {} : { rule }),
  };
}

function checkCommand(value: unknown, field: string): CheckCommand {
  if (typeof value === "string") return nonEmpty(value, field);
  if (!isRecord(value)) fail(field, "must be a command string or an object");
  const raw = value;
  for (const key of Object.keys(raw)) {
    if (key !== "run" && key !== "failed" && key !== "queue") {
      fail(`${field}.${key}`, "is not a check command setting");
    }
  }
  const run = nonEmpty(raw["run"], `${field}.run`);
  const queue = raw["queue"] === undefined ? undefined : nonEmpty(raw["queue"], `${field}.queue`);
  const failed =
    raw["failed"] === undefined ? undefined : failedRerun(raw["failed"], `${field}.failed`);
  return {
    run,
    ...(failed === undefined ? {} : { failed }),
    ...(queue === undefined ? {} : { queue }),
  };
}

function checkCommands(value: unknown, field: string): readonly CheckCommand[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(field, "must be an array of check commands");
  return value.map((item, index) => checkCommand(item, `${field}[${index}]`));
}

function accessOf(value: unknown): ProjectAccess {
  if (!isRecord(value)) fail("access", "must be an object");
  const access: Record<string, readonly string[]> = {};
  for (const [key, list] of Object.entries(value)) {
    if (!(ACCESS_LISTS as readonly string[]).includes(key)) {
      fail(`access.${key}`, "is not an access rule");
    }
    if (!Array.isArray(list)) fail(`access.${key}`, "must be an array");
    access[key] = list.map((item, index) => nonEmpty(item, `access.${key}[${index}]`));
  }
  return access;
}

function mergedCheckOf(raw: Record<string, unknown>): MergedCheckSettings {
  const integration = isRecord(raw["integration"]) ? raw["integration"] : undefined;
  const rawMerged =
    raw["mergedCheck"] ??
    raw["mergeCheck"] ??
    raw["mergedMainCheck"] ??
    raw["merged"] ??
    raw["merge"] ??
    raw["mainCheck"] ??
    raw["mainBranchCheck"] ??
    raw["integrationCheck"];
  let commands: readonly CheckCommand[] = [];
  let batch = 1;
  if (rawMerged !== undefined) {
    if (Array.isArray(rawMerged)) {
      commands = checkCommands(rawMerged, "mergedCheck");
    } else if (isRecord(rawMerged)) {
      const merged = rawMerged;
      for (const key of Object.keys(merged)) {
        if (
          key !== "commands" &&
          key !== "checks" &&
          key !== "keyCommands" &&
          key !== "run" &&
          key !== "batch" &&
          key !== "tasks" &&
          key !== "tasksAtOnce" &&
          key !== "maxTasks" &&
          key !== "commandTimeoutSecs" &&
          key !== "stallSecs"
        ) {
          fail(`mergedCheck.${key}`, "is not a merged check setting");
        }
      }
      const listed = merged["commands"] ?? merged["checks"] ?? merged["keyCommands"];
      const single = merged["run"];
      commands =
        listed === undefined && typeof single === "string"
          ? [single]
          : checkCommands(listed, "mergedCheck.commands");
      const rawBatch =
        merged["batch"] ?? merged["tasks"] ?? merged["tasksAtOnce"] ?? merged["maxTasks"];
      if (rawBatch !== undefined) batch = positiveInteger(rawBatch, "mergedCheck.batch");
    } else {
      fail("mergedCheck", "must be an object or an array of check commands");
    }
  } else if (integration !== undefined) {
    commands = checkCommands(integration["keyCommands"], "integration.keyCommands");
    if (integration["batch"] !== undefined) {
      batch = positiveInteger(integration["batch"], "integration.batch");
    }
  }
  return { commands, batch };
}

function queuesOf(raw: Record<string, unknown>): {
  readonly queues: Readonly<Record<string, QueueSettings>>;
  readonly defaultQueue: string;
} {
  const rawQueues = raw["queues"];
  const queues: Record<string, QueueSettings> = {};
  let defaultQueue = DEFAULT_PROJECT_QUEUE;
  if (raw["defaultQueue"] !== undefined) {
    defaultQueue = nonEmpty(raw["defaultQueue"], "defaultQueue");
  }
  if (rawQueues === undefined) {
    queues[DEFAULT_PROJECT_QUEUE] = {
      agents: DEFAULT_AGENT_NAMES,
      places: 1,
    };
    if (defaultQueue !== DEFAULT_PROJECT_QUEUE) {
      fail(`defaultQueue "${defaultQueue}"`, "is not one of the project's queues");
    }
    return { queues, defaultQueue };
  }
  if (!isRecord(rawQueues)) fail("queues", "must be an object");
  const names = Object.keys(rawQueues);
  if (names.length === 0) fail("queues", "must name at least one queue");
  for (const [name, value] of Object.entries(rawQueues)) {
    if (name.trim().length === 0) fail("queues", "a queue name must be a non-empty string");
    const at = `queues.${name}`;
    if (!isRecord(value)) fail(at, "must be an object");
    const queue = value;
    for (const key of Object.keys(queue)) {
      if (key !== "agents" && key !== "places" && key !== "workerNode") {
        fail(`${at}.${key} is not a queue setting`, "not allowed");
      }
    }
    const rawAgents = queue["agents"];
    let agents: QueueAgentEntry[] = [];
    if (rawAgents !== undefined) {
      if (!Array.isArray(rawAgents)) {
        fail(`${at}.agents`, "must be a list of agent names");
      }
      const seen = new Set<string>();
      for (const [index, item] of rawAgents.entries()) {
        const itemAt = `${at}.agents[${index}]`;
        if (typeof item === "string") {
          const agent = nonEmpty(item, itemAt);
          if (seen.has(agent)) fail(`${at}.agents`, `names "${agent}" more than once`);
          seen.add(agent);
          agents.push(agent);
          continue;
        }
        if (!isRecord(item)) {
          fail(itemAt, "must be an agent name or an object with agent and models");
        }
        for (const key of Object.keys(item)) {
          if (key !== "agent" && key !== "models") {
            fail(`${itemAt}.${key}`, "is not a queue agent setting");
          }
        }
        const agent = nonEmpty(item["agent"], `${itemAt}.agent`);
        if (seen.has(agent)) fail(`${at}.agents`, `names "${agent}" more than once`);
        seen.add(agent);
        const rawModels = item["models"];
        if (!Array.isArray(rawModels) || rawModels.length === 0) {
          fail(`${itemAt}.models`, "must be a non-empty list of models");
        }
        const models: string[] = [];
        const seenModels = new Set<string>();
        for (const [modelIndex, rawModel] of rawModels.entries()) {
          const model = nonEmpty(rawModel, `${itemAt}.models[${modelIndex}]`);
          if (seenModels.has(model)) {
            fail(`${itemAt}.models`, `names "${model}" more than once`);
          }
          seenModels.add(model);
          models.push(model);
        }
        agents.push({ agent, models });
      }
    }
    const rawPlaces = queue["places"];
    let places = 1;
    if (rawPlaces !== undefined) {
      if (typeof rawPlaces !== "number" || !Number.isInteger(rawPlaces) || rawPlaces < 1) {
        fail(`${at}.places`, "places must be an integer of 1 or more");
      }
      places = rawPlaces;
    }
    let workerNode: string | undefined;
    if (queue["workerNode"] !== undefined) {
      workerNode = nonEmpty(queue["workerNode"], `${at}.workerNode`);
    }
    queues[name] = {
      agents,
      places,
      ...(workerNode === undefined ? {} : { workerNode }),
    };
  }
  if (queues[defaultQueue] === undefined) {
    fail(`defaultQueue "${defaultQueue}"`, "is not one of the project's queues");
  }
  return { queues, defaultQueue };
}

/** Options for reading a settings value. */
export interface ValidateProjectSettingsOptions {
  /** The project folder, when brief files can be checked on disk. */
  readonly projectPath?: string | undefined;
}

function kindOf(
  value: unknown,
  name: string,
  queues: Readonly<Record<string, QueueSettings>>,
  projectPath: string | undefined,
): ProjectKind {
  const at = `kinds.${name}`;
  if (!isRecord(value)) fail(at, "must be an object");
  const raw = value;
  if ("person" in raw && raw["person"] !== true) {
    fail(`${at}.person`, "must be true for a person kind");
  }
  const hasBrief = "brief" in raw;
  const hasRun = "run" in raw;
  const isPerson = raw["person"] === true;
  const doers = (hasBrief ? 1 : 0) + (hasRun ? 1 : 0) + (isPerson ? 1 : 0);
  if (doers === 0) {
    fail(
      at,
      "must have one doer: queue and brief for an agent kind, run and queue for an exec kind, or person: true for a person kind",
    );
  }
  if (doers > 1) fail(at, "must have exactly one doer (agent, exec or person)");
  const doer: ProjectKindDoer = hasBrief ? "agent" : hasRun ? "exec" : "person";
  if (doer !== "agent") {
    for (const key of ["changes", "reviews", "commit"]) {
      if (key in raw) fail(`${at}.${key}`, "is only for an agent kind");
    }
  }
  const allowed =
    doer === "agent"
      ? new Set(["queue", "brief", "changes", "reviews", "commit", "then"])
      : doer === "exec"
        ? new Set(["queue", "run", "then"])
        : new Set(["person", "then"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) fail(`${at}.${key}`, "is not a kind setting");
  }
  let then: string | undefined;
  if (raw["then"] !== undefined) then = nonEmpty(raw["then"], `${at}.then`);
  if (doer === "agent") {
    const queue = nonEmpty(raw["queue"], `${at}.queue`);
    const configured = queues[queue];
    if (configured === undefined) {
      fail(`${at}.queue`, `"${queue}" is not one of the project's queues`);
    }
    if (configured.agents.length === 0) {
      fail(`${at}.queue`, `queue "${queue}" has no agents`);
    }
    const brief = nonEmpty(raw["brief"], `${at}.brief`);
    const briefFile = relativePath(brief, `${at}.brief`);
    if (projectPath !== undefined) {
      const full = join(projectPath, ...PROJECT_BRIEF_FOLDER.split("/"), briefFile);
      if (!existsSync(full) || !statSync(full).isFile()) {
        fail(
          `${at}.brief`,
          `brief file "${PROJECT_BRIEF_FOLDER}/${briefFile}" does not exist`,
        );
      }
    }
    let changes = true;
    if (raw["changes"] !== undefined) {
      if (typeof raw["changes"] !== "boolean") {
        fail(`${at}.changes`, "must be true or false");
      }
      changes = raw["changes"];
    }
    let reviews = false;
    if (raw["reviews"] !== undefined) {
      if (typeof raw["reviews"] !== "boolean") {
        fail(`${at}.reviews`, "must be true or false");
      }
      reviews = raw["reviews"];
    }
    let commit: "server" | undefined;
    if (raw["commit"] !== undefined) {
      if (raw["commit"] !== "server") fail(`${at}.commit`, 'must be "server"');
      commit = "server";
    }
    if (reviews) changes = false;
    return {
      doer: "agent",
      queue,
      brief,
      changes,
      reviews,
      ...(commit === undefined ? {} : { commit }),
      ...(then === undefined ? {} : { then }),
    };
  }
  if (doer === "exec") {
    const queue = nonEmpty(raw["queue"], `${at}.queue`);
    const configured = queues[queue];
    if (configured === undefined) {
      fail(`${at}.queue`, `"${queue}" is not one of the project's queues`);
    }
    if (configured.agents.length > 0) {
      fail(
        `${at}.queue`,
        `queue "${queue}" has agents; an exec kind needs a queue with no agents`,
      );
    }
    const rawRun = raw["run"];
    if (!Array.isArray(rawRun) || rawRun.length === 0) {
      fail(`${at}.run`, "must name one or more commands");
    }
    const run = rawRun.map((item, index) => checkCommand(item, `${at}.run[${index}]`));
    return {
      doer: "exec",
      queue,
      run,
      ...(then === undefined ? {} : { then }),
    };
  }
  return {
    doer: "person",
    person: true,
    ...(then === undefined ? {} : { then }),
  };
}

function kindsOf(
  raw: Record<string, unknown>,
  queues: Readonly<Record<string, QueueSettings>>,
  projectPath: string | undefined,
): {
  readonly kinds: Readonly<Record<string, ProjectKind>> | undefined;
  readonly defaultKind: string | undefined;
} {
  if (raw["kinds"] === undefined) {
    if (raw["defaultKind"] !== undefined) {
      const given = nonEmpty(raw["defaultKind"], "defaultKind");
      fail("defaultKind", `"${given}" is not a kind`);
    }
    return { kinds: undefined, defaultKind: undefined };
  }
  if (!isRecord(raw["kinds"])) fail("kinds", "must be an object");
  const entries = Object.entries(raw["kinds"]);
  if (entries.length === 0) fail("kinds", "must name at least one kind");
  const kinds: Record<string, ProjectKind> = {};
  for (const [name, value] of entries) {
    if (name.trim().length === 0) fail("kinds", "a kind name must be a non-empty string");
    kinds[name] = kindOf(value, name, queues, projectPath);
  }
  for (const [name, kind] of Object.entries(kinds)) {
    if (kind.then !== undefined && kinds[kind.then] === undefined) {
      fail(`kinds.${name}.then`, `"${kind.then}" is not a kind`);
    }
  }
  for (const start of Object.keys(kinds)) {
    const seen: string[] = [];
    let current: string | undefined = start;
    let previous: string | undefined;
    while (current !== undefined) {
      const repeated = seen.indexOf(current);
      if (repeated >= 0) {
        const cycle = [...seen.slice(repeated), current];
        fail(
          `kinds.${previous ?? start}.then`,
          `chain meets kind "${current}" twice: ${cycle.join(" -> ")}`,
        );
      }
      seen.push(current);
      previous = current;
      current = kinds[current]?.then;
    }
  }
  let defaultKind: string | undefined;
  if (raw["defaultKind"] === undefined) {
    fail("defaultKind", "must name the kind a task starts with when it names none");
  }
  defaultKind = nonEmpty(raw["defaultKind"], "defaultKind");
  if (kinds[defaultKind] === undefined) {
    fail("defaultKind", `"${defaultKind}" is not a kind`);
  }
  return { kinds, defaultKind };
}

/** Validates a project settings value, filling every default. */
export function validateProjectSettings(
  value: unknown,
  options: ValidateProjectSettingsOptions = {},
): ResolvedProjectSettings {
  if (!isRecord(value)) fail("settings", "must be a JSON object");
  const raw = value;
  const defaults = defaultProjectSettings();
  const known = new Set([
    "$schema",
    "name",
    "remote",
    "mainBranch",
    "worktreeRoot",
    "worktrees",
    "prepare",
    "checks",
    "checkCommands",
    "commands",
    "gate",
    "check",
    "checksConfig",
    "mergedCheck",
    "mergeCheck",
    "mergedMainCheck",
    "merged",
    "merge",
    "mainCheck",
    "mainBranchCheck",
    "integrationCheck",
    "integration",
    "queues",
    "defaultQueue",
    "checksQueue",
    "review",
    "doneBy",
    "done",
    "doneRule",
    "defaultDoneBy",
    "openerMayAccept",
    "acceptByPerson",
    "access",
    "kinds",
    "defaultKind",
    "commandTimeoutSecs",
    "timeoutSecs",
    "stallSecs",
    "keepRunsDays",
    "flakyTask",
    "flakyLoadLimit",
    "loadLimit",
    // Older dev.json keys that the rewrite does not use; ignored so copied
    // settings still load.
    "sandbox",
    "concurrency",
    "workIn",
    "worker",
    "workers",
    "pools",
    "workerBrief",
    "skills",
    "work",
    "reviewer",
    "hooks",
    "maxAutoRework",
    "autoDefault",
    "retry",
    "flows",
    "testHost",
    "testSlots",
  ]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) fail(`unknown field "${key}"`, "is not a project setting");
  }

  let name: string | undefined;
  if (raw["name"] !== undefined) name = nonEmpty(raw["name"], "name");

  let remote = defaults.remote;
  let remoteSet = false;
  if (raw["remote"] !== undefined) {
    remoteSet = true;
    if (raw["remote"] === null || raw["remote"] === "") remote = undefined;
    else remote = nonEmpty(raw["remote"], "remote");
  }

  const mainBranch =
    raw["mainBranch"] === undefined
      ? defaults.mainBranch
      : nonEmpty(raw["mainBranch"], "mainBranch");
  const worktreeRoot =
    raw["worktreeRoot"] !== undefined
      ? relativePath(raw["worktreeRoot"], "worktreeRoot")
      : raw["worktrees"] !== undefined
        ? relativePath(raw["worktrees"], "worktrees")
        : defaults.worktreeRoot;

  let prepare: readonly string[] = [];
  if (raw["prepare"] !== undefined) {
    if (!Array.isArray(raw["prepare"])) fail("prepare", "must be an array of commands");
    prepare = raw["prepare"].map((line, index) => nonEmpty(line, `prepare[${index}]`));
  }

  const gate = isRecord(raw["gate"]) ? raw["gate"] : undefined;
  const rawChecks = raw["checks"] ?? raw["checkCommands"] ?? gate?.["commands"] ?? raw["commands"];
  const checks = checkCommands(
    rawChecks,
    raw["checks"] === undefined ? "gate.commands" : "checks",
  );

  let commandTimeoutSecs = defaults.commandTimeoutSecs;
  const rawTimeout =
    raw["commandTimeoutSecs"] ?? raw["timeoutSecs"] ?? gate?.["commandTimeoutSecs"];
  if (rawTimeout !== undefined) {
    commandTimeoutSecs = positiveNumber(rawTimeout, "commandTimeoutSecs");
  }
  let stallSecs: number | undefined;
  const rawStall = raw["stallSecs"] ?? gate?.["stallSecs"];
  if (rawStall !== undefined) stallSecs = positiveNumber(rawStall, "stallSecs");

  const checkRaw = isRecord(raw["check"])
    ? raw["check"]
    : isRecord(raw["checksConfig"])
      ? raw["checksConfig"]
      : {};
  let rerun = defaults.check.rerun;
  if (checkRaw["rerun"] !== undefined) {
    rerun = nonNegativeInteger(checkRaw["rerun"], "check.rerun");
  }
  let flakyTask = defaults.check.flakyTask;
  const rawFlakyTask = checkRaw["flakyTask"] ?? raw["flakyTask"];
  if (rawFlakyTask !== undefined) {
    flakyTask = nonNegativeInteger(rawFlakyTask, "check.flakyTask");
  }
  let loadLimit: number | undefined;
  const rawLoadLimit = checkRaw["loadLimit"] ?? raw["loadLimit"];
  if (rawLoadLimit !== undefined) loadLimit = positiveNumber(rawLoadLimit, "check.loadLimit");
  let flakyLoadLimit: number | undefined;
  const rawFlakyLoad = checkRaw["flakyLoadLimit"] ?? raw["flakyLoadLimit"];
  if (rawFlakyLoad !== undefined) {
    flakyLoadLimit = positiveNumber(rawFlakyLoad, "check.flakyLoadLimit");
  }

  let doneBy: TaskDoneRule = defaults.doneBy;
  const rawDoneBy = raw["doneBy"] ?? raw["done"] ?? raw["doneRule"] ?? raw["defaultDoneBy"];
  if (rawDoneBy !== undefined) {
    if (rawDoneBy !== "checks" && rawDoneBy !== "accept") {
      fail("doneBy", 'must be "checks" or "accept"');
    }
    doneBy = rawDoneBy;
  }

  const openerMayAccept = raw["openerMayAccept"] ?? false;
  if (typeof openerMayAccept !== "boolean") fail("openerMayAccept", "must be true or false");

  let acceptByPerson: readonly string[] = [];
  if (raw["acceptByPerson"] !== undefined) {
    if (!Array.isArray(raw["acceptByPerson"])) {
      fail("acceptByPerson", "must be an array of glob patterns");
    }
    acceptByPerson = raw["acceptByPerson"].map((item, index) => {
      const field = `acceptByPerson[${index}]`;
      return normalizeMatchPath(nonEmpty(item, field), field);
    });
  }

  const { queues, defaultQueue } = queuesOf(raw);
  const defaultQueueConfig = queues[defaultQueue];
  if (defaultQueueConfig !== undefined && defaultQueueConfig.agents.length === 0) {
    fail("defaultQueue", `"${defaultQueue}" is a queue with no agents`);
  }
  let checksQueue: string | undefined;
  if (raw["checksQueue"] !== undefined) {
    checksQueue = nonEmpty(raw["checksQueue"], "checksQueue");
    if (queues[checksQueue] === undefined) {
      fail("checksQueue", `"${checksQueue}" is not one of the project's queues`);
    }
  }
  const merged = mergedCheckOf(raw);
  const named: ReadonlyArray<readonly [string, readonly CheckCommand[]]> = [
    ["checks", checks],
    ["mergedCheck.commands", merged.commands],
  ];
  for (const [field, list] of named) {
    list.forEach((command, index) => {
      const queue = typeof command === "string" ? undefined : command.queue;
      if (queue === undefined) return;
      const found = queues[queue];
      if (found === undefined) {
        fail(`${field}[${index}].queue`, `"${queue}" is not one of the project's queues`);
      }
      if (found.agents.length > 0) {
        fail(
          `${field}[${index}].queue`,
          `"${queue}" is a queue with agents; a check needs one without`,
        );
      }
    });
  }
  let review: ReviewSettings | undefined;
  if (raw["review"] !== undefined) {
    if (!isRecord(raw["review"])) fail("review", "must be an object");
    const given = raw["review"];
    for (const key of Object.keys(given)) {
      if (key !== "queue" && key !== "rounds" && key !== "acceptWhenClean") {
        fail(`review.${key}`, "is not a review setting");
      }
    }
    const queue = nonEmpty(given["queue"], "review.queue");
    const rounds =
      given["rounds"] === undefined
        ? 2
        : positiveInteger(given["rounds"], "review.rounds");
    if (queues[queue] === undefined) {
      fail("review.queue", `"${queue}" is not one of the project's queues`);
    }
    if (queues[queue]?.agents.length === 0) {
      fail("review.queue", `"${queue}" is a queue with no agents`);
    }
    // Read by nobody any more; an old file that has it still loads (`ignoredSettings` names it).
    if (given["acceptWhenClean"] !== undefined && typeof given["acceptWhenClean"] !== "boolean") {
      fail("review.acceptWhenClean", "must be true or false");
    }
    review = { queue, rounds };
  }
  const { kinds, defaultKind } = kindsOf(raw, queues, options.projectPath);
  const keepRunsDays = raw["keepRunsDays"];
  if (keepRunsDays !== undefined && !isKeepRunsDays(keepRunsDays)) {
    fail("keepRunsDays", `must be a whole number from ${KEEP_RUNS_DAYS.min} to ${KEEP_RUNS_DAYS.max}`);
  }
  return {
    ...(name === undefined ? {} : { name }),
    ...(remote === undefined ? {} : { remote }),
    remoteSet,
    mainBranch,
    worktreeRoot,
    prepare,
    checks,
    mergedCheck: merged,
    queues,
    defaultQueue,
    ...(checksQueue === undefined ? {} : { checksQueue }),
    ...(review === undefined ? {} : { review }),
    doneBy,
    ...(openerMayAccept ? { openerMayAccept: true } : {}),
    acceptByPerson,
    ...(raw["access"] === undefined ? {} : { access: accessOf(raw["access"]) }),
    ...(kinds === undefined ? {} : { kinds }),
    ...(defaultKind === undefined ? {} : { defaultKind }),
    commandTimeoutSecs,
    ...(stallSecs === undefined ? {} : { stallSecs }),
    ...(keepRunsDays === undefined ? {} : { keepRunsDays }),
    check: {
      rerun,
      flakyTask,
      ...(loadLimit === undefined ? {} : { loadLimit }),
      ...(flakyLoadLimit === undefined ? {} : { flakyLoadLimit }),
    },
  };
}

/** Parses settings text. A problem is thrown as ProjectSettingsError. */
export function projectSettingsFromText(
  text: string,
  source = "settings",
  projectPath?: string,
): ResolvedProjectSettings {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ProjectSettingsError(source, `is not valid JSON: ${messageOf(error)}`);
  }
  return validateProjectSettings(
    raw,
    projectPath === undefined ? {} : { projectPath },
  );
}

/** The settings of a valid file that the server no longer reads. */
function ignoredSettings(text: string): readonly string[] {
  const raw: unknown = JSON.parse(text);
  const review = isRecord(raw) ? raw["review"] : undefined;
  return isRecord(review) && review["acceptWhenClean"] !== undefined ? ["review.acceptWhenClean"] : [];
}

function validRead(text: string, path: string, projectPath: string): ProjectSettingsRead {
  const settings = projectSettingsFromText(text, path, projectPath);
  const ignored = ignoredSettings(text);
  return { ok: true, settings, ...(ignored.length === 0 ? {} : { ignored }) };
}

function invalid(path: string, detail: string): ProjectSettingsRead {
  return {
    ok: false,
    settings: defaultProjectSettings(),
    message: `the project settings file "${path}" ${detail}`,
  };
}

/**
 * Reads a project's settings file. A missing file means the documented
 * defaults; a file that cannot be read, is not JSON or breaks the schema is
 * reported with its path and treated as the defaults.
 */
export async function readProjectSettings(projectPath: string): Promise<ProjectSettingsRead> {
  let path: string | undefined;
  let text = "";
  for (const candidate of PROJECT_SETTINGS_CANDIDATES) {
    const full = join(projectPath, candidate);
    try {
      text = await readFile(full, "utf8");
      path = full;
      break;
    } catch (error) {
      if (isMissingFile(error)) continue;
      return invalid(full, `cannot be read: ${messageOf(error)}`);
    }
  }
  if (path === undefined) {
    return { ok: true, settings: defaultProjectSettings() };
  }
  try {
    return validRead(text, path, projectPath);
  } catch (error) {
    return invalid(path, messageOf(error).replace(`${path}: `, ""));
  }
}

/** Reads a project's settings synchronously, reporting an invalid file with its path. */
export function readProjectSettingsSync(projectPath: string): ProjectSettingsRead {
  let path: string | undefined;
  let text = "";
  for (const candidate of PROJECT_SETTINGS_CANDIDATES) {
    const full = join(projectPath, candidate);
    try {
      text = readFileSync(full, "utf8");
      path = full;
      break;
    } catch (error) {
      if (isMissingFile(error)) continue;
      return invalid(full, `cannot be read: ${messageOf(error)}`);
    }
  }
  if (path === undefined) {
    return { ok: true, settings: defaultProjectSettings() };
  }
  try {
    return validRead(text, path, projectPath);
  } catch (error) {
    return invalid(path, messageOf(error).replace(`${path}: `, ""));
  }
}

/** Reads settings synchronously and throws when the file is invalid. */
export function loadProjectSettingsSync(projectPath: string): ResolvedProjectSettings {
  for (const candidate of PROJECT_SETTINGS_CANDIDATES) {
    const full = join(projectPath, candidate);
    let text: string;
    try {
      text = readFileSync(full, "utf8");
    } catch (error) {
      if (isMissingFile(error)) continue;
      throw new ProjectSettingsError(full, `cannot be read: ${messageOf(error)}`);
    }
    return projectSettingsFromText(text, full, projectPath);
  }
  return defaultProjectSettings();
}

/** Reads settings and throws when the file is invalid. */
export async function loadProjectSettings(projectPath: string): Promise<ResolvedProjectSettings> {
  const read = await readProjectSettings(projectPath);
  if (!read.ok) throw new ProjectSettingsError("settings", read.message);
  return read.settings;
}

/** Older names kept as aliases. */
export const validateDevSettings = validateProjectSettings;
export const readDevSettings = loadProjectSettings;

/** The check definitions a task gets: its command strings matched to the project's rerun settings. */
export function taskCheckDefinitions(
  task: { readonly rules: { readonly checks: readonly string[] } },
  settings: { readonly checks: readonly CheckCommand[] },
): readonly CheckCommand[] {
  // A command the task names twice takes the settings entries of that command in
  // order, so each keeps its own queue and rerun; one more than the settings
  // have, or one the settings do not have, stays as the task wrote it.
  const entries = new Map<string, CheckCommand[]>();
  for (const candidate of settings.checks) {
    const run = typeof candidate === "string" ? candidate : candidate.run;
    entries.set(run, [...(entries.get(run) ?? []), candidate]);
  }
  const taken = new Map<string, number>();
  return task.rules.checks.map((command) => {
    const seen = taken.get(command) ?? 0;
    taken.set(command, seen + 1);
    return entries.get(command)?.[seen] ?? command;
  });
}

/**
 * Whether every check command of a task runs in a place of its own queue
 * (ADR 0002 D8): its entry names one, or the project has a checks queue. A check
 * with no commands still runs the prepare commands, in the checks queue.
 */
export function checksHavePlaces(
  task: { readonly rules: { readonly checks: readonly string[] } },
  settings: {
    readonly checks?: readonly CheckCommand[] | undefined;
    readonly checksQueue?: string | undefined;
    readonly queues: Readonly<Record<string, unknown>>;
  },
): boolean {
  const placed = (name: string | undefined): boolean => name !== undefined && settings.queues[name] !== undefined;
  const definitions = taskCheckDefinitions(task, { checks: settings.checks ?? [] });
  if (definitions.length === 0) return placed(settings.checksQueue);
  return definitions.every((entry) =>
    placed((typeof entry === "string" ? undefined : entry.queue) ?? settings.checksQueue),
  );
}
