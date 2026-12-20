/**
 * Adding a folder as a project, and taking a project out of the list, are
 * asked of the person first (ADR 0002 D9). The server looks at the folder and
 * works out what would be written; a request waits as a record until the
 * person answers; only their own answer writes `projects.json` and, for an
 * added folder with none, the repository's `.operad/project.json`. What is
 * written is what was shown: when the folder is no longer as it was at the
 * question, nothing is written and the bot is told to ask again.
 *
 * A request is in one state: `pending` (asked), `approved` (the person said
 * yes, nothing written), `writing` (stored right before the first write),
 * `applied`, or `declined`, `out-of-date` and `expired` (nothing more happens).
 * The answer is stored first, then `writing`, then the files, then `applied`.
 * At a restart nobody knows how far a write got, so:
 * - `pending`: nobody answered; it ends as `expired`, the question is closed.
 * - `approved`: nothing was written; it is checked as at first, and a project
 *   listed by hand since, also with the same id and path, writes nothing
 *   (`out-of-date`, the bot is told to ask again).
 * - `writing`: it is finished; a removal whose project is gone, or an adding
 *   whose project is listed with the same id and path, counts as done.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { writeFileAtomicSync } from "../platform/atomic-write.ts";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";
import type { JsonObject, NewFact, Store } from "../store/index.ts";
import {
  PROJECT_SETTINGS_FILE,
  projectSettingsFromText,
  projectSettingsPath,
  readProjectSettingsSync,
  schemaProblems,
  textHash,
  type CheckCommand,
  type ResolvedProjectSettings,
} from "../tasks/index.ts";
import { git } from "./git.ts";
import { HOME_PROJECTS_FILE, homeProjectsPath } from "./home-projects.ts";

export const PROJECT_REQUEST_OBJECT_TYPE = "project-request";

/** What the person is asked: to add a folder, or to take a project out of the list. */
export type ProjectRequestKind = "add" | "remove";

/** Where a request is: waiting, answered, written, or not written and why. */
export type ProjectRequestState = "pending" | "approved" | "writing" | "applied" | "declined" | "out-of-date" | "expired";

/** One request and what became of it. */
export interface ProjectRequest {
  /** The id of the question that asks the person; one request, one question. */
  readonly id: string;
  readonly kind: ProjectRequestKind;
  /** The chat the question was asked in. */
  readonly chat: string;
  /** The bot whose chat it is, which is told what became of it. */
  readonly bot: string;
  readonly project: string;
  /** The folder's real path, links resolved. */
  readonly path: string;
  /** The whole text of `.operad/project.json` to write, or null when there is none to write. */
  readonly settings: string | null;
  /** The hash of the text of `.operad/project.json` as the question showed it ("" when there was none). */
  readonly settingsHash: string;
  /** Device and inode of the folder and of its `.git` when it was shown; "" for a removal and for a request stored before this was kept. */
  readonly identity: string;
  readonly state: ProjectRequestState;
  readonly createdAt: number;
  readonly decidedAt?: number | undefined;
}

/** A request that is refused before anyone is asked, with the line its asker reads. */
export class ProjectRequestRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectRequestRefused";
  }
}

const STATES: readonly string[] = ["pending", "approved", "writing", "applied", "declined", "out-of-date", "expired"];

function decode(id: string, data: Readonly<Record<string, unknown>>): ProjectRequest | undefined {
  const { kind, chat, bot, project, path, settings, settingsHash, identity, state, createdAt, decidedAt } = data;
  if (
    (kind !== "add" && kind !== "remove") ||
    typeof chat !== "string" ||
    typeof bot !== "string" ||
    typeof project !== "string" ||
    typeof path !== "string" ||
    (settings !== null && typeof settings !== "string") ||
    typeof settingsHash !== "string" ||
    typeof state !== "string" ||
    !STATES.includes(state) ||
    typeof createdAt !== "number"
  ) {
    return undefined;
  }
  return {
    id,
    kind,
    chat,
    bot,
    project,
    path,
    settings,
    settingsHash,
    identity: typeof identity === "string" ? identity : "",
    state: state as ProjectRequestState,
    createdAt,
    ...(typeof decidedAt === "number" ? { decidedAt } : {}),
  };
}

function encode(record: ProjectRequest): JsonObject {
  return {
    kind: record.kind,
    chat: record.chat,
    bot: record.bot,
    project: record.project,
    path: record.path,
    settings: record.settings,
    settingsHash: record.settingsHash,
    identity: record.identity,
    state: record.state,
    createdAt: record.createdAt,
    ...(record.decidedAt === undefined ? {} : { decidedAt: record.decidedAt }),
  };
}

/** Stores a request that waits for the person. */
export function recordProjectRequest(
  store: Store,
  input: Omit<ProjectRequest, "state" | "createdAt" | "decidedAt">,
  clock: () => number = Date.now,
): ProjectRequest {
  const record: ProjectRequest = { ...input, state: "pending", createdAt: clock() };
  store.insert(PROJECT_REQUEST_OBJECT_TYPE, record.id, encode(record), "projects:project-request-asked");
  return record;
}

/** One request by its question id, or undefined. */
export function getProjectRequest(store: Store, id: string): ProjectRequest | undefined {
  const stored = store.get(PROJECT_REQUEST_OBJECT_TYPE, id);
  return stored === undefined ? undefined : decode(id, stored.data);
}

/** The request a question of a chat asks about, while it waits for the person. */
export function pendingProjectRequest(store: Store, chat: string, questionId: string): ProjectRequest | undefined {
  const record = getProjectRequest(store, questionId);
  return record?.state === "pending" && record.chat === chat ? record : undefined;
}

function move(
  store: Store,
  id: string,
  from: ProjectRequestState,
  to: ProjectRequestState,
  clock: () => number,
  alongside: readonly NewFact[] = [],
): boolean {
  return store.update(
    PROJECT_REQUEST_OBJECT_TYPE,
    id,
    (data) => (data["state"] === from ? { ...data, state: to, decidedAt: clock() } : undefined),
    `projects:project-request-${to}`,
    alongside,
  );
}

// --- looking at a folder --------------------------------------------------

/** A project as the checks see it: its id, its real folder and the folder of its worktrees. */
export interface KnownProject {
  readonly id: string;
  readonly path: string;
  readonly worktrees: string;
}

/** What the checks need to know of the server. */
export interface ProjectRequestWorld {
  readonly home: string;
  /** The projects served now. */
  readonly served: () => readonly KnownProject[];
  /** How many tasks of a project have not ended. */
  readonly unended: (project: string) => number;
  /** The agents this server can run. */
  readonly agentNames: readonly string[];
}

export function realPath(path: string): string {
  return realpathSync(path);
}

function isInside(folder: string, parent: string): boolean {
  const from = relative(parent, folder);
  return from === "" || (from !== ".." && !from.startsWith(`..${sep}`) && !isAbsolute(from));
}

function realOrSame(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The id a folder is given when the asker names none: its folder's name, cleaned. */
export function defaultProjectId(path: string): string {
  const cleaned = basename(path).replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/^[^A-Za-z0-9]+/u, "");
  return cleaned;
}

/** Which folder this is, not only where: device and inode of the folder and of its `.git`. Another repository put at the same path has another one. */
export function folderIdentity(path: string): string {
  try {
    const folder = lstatSync(path);
    const repository = lstatSync(join(path, ".git"));
    return `${folder.dev}:${folder.ino}:${repository.dev}:${repository.ino}`;
  } catch {
    return "";
  }
}

function currentText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return "";
    throw error;
  }
}

/** The ids and real folders `projects.json` lists, or a refusal when the file cannot be read. */
function listedProjects(home: string): { readonly text: string; readonly entries: Readonly<Record<string, unknown>>; readonly raw: Record<string, unknown> } {
  const file = homeProjectsPath(home);
  const text = currentText(file);
  if (text.trim().length === 0) return { text, entries: {}, raw: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ProjectRequestRefused(`${HOME_PROJECTS_FILE} is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) throw new ProjectRequestRefused(`${HOME_PROJECTS_FILE} must be a JSON object`);
  const entries = raw["projects"];
  if (entries !== undefined && !isRecord(entries)) {
    throw new ProjectRequestRefused(`${HOME_PROJECTS_FILE}: projects must be an object`);
  }
  return { text, entries: entries ?? {}, raw };
}

/** The refusal for a folder that cannot become a project, or undefined. Looks at the folder and the lists only. */
export function addRefusal(path: string, id: string, world: ProjectRequestWorld): string | undefined {
  if (!NAME.test(id)) return `"${id}" is not a project name: letters, digits, . _ - only, starting with a letter or digit`;
  const home = realOrSame(world.home);
  if (isInside(path, home)) return `${path} is inside operad's own folder`;
  let listed: ReturnType<typeof listedProjects>;
  try {
    listed = listedProjects(world.home);
  } catch (error) {
    return error instanceof ProjectRequestRefused ? error.message : messageOf(error);
  }
  for (const known of world.served()) {
    if (known.id === id) return `there is a project named "${id}" already`;
    if (realOrSame(known.path) === path) return `${path} is a project already, named "${known.id}"`;
    if (isInside(path, realOrSame(known.worktrees))) return `${path} is inside the worktrees of project "${known.id}"`;
  }
  for (const [name, entry] of Object.entries(listed.entries)) {
    if (name === id) return `there is a project named "${id}" already`;
    const where = isRecord(entry) && typeof entry["path"] === "string" ? entry["path"] : undefined;
    if (where !== undefined && realOrSame(resolve(world.home, where)) === path) {
      return `${path} is a project already, named "${name}"`;
    }
  }
  return undefined;
}

/** The refusal for a folder that is not a git repository of its own with a commit, or undefined. */
export function repositoryRefusal(path: string): string | undefined {
  let info;
  try {
    info = lstatSync(join(path, ".git"));
  } catch {
    return `${path} is not a git repository`;
  }
  if (!info.isDirectory()) return `${path} is a linked worktree or a submodule, not a repository of its own`;
  const top = git(path, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || realOrSame(top.out) !== path) return `${path} is not the top folder of a git repository`;
  if (!git(path, ["rev-parse", "--verify", "--quiet", "HEAD"]).ok) return `${path} has no commit yet`;
  return undefined;
}

/** The branch the repository is on, which becomes its main branch when it is not `main`. */
function branchOf(path: string): string | undefined {
  const result = git(path, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return result.ok && result.out.length > 0 ? result.out : undefined;
}

/** What the person is shown and what will be written for a folder to add. */
export interface AddPlan {
  readonly id: string;
  readonly path: string;
  /** The whole text to write to `.operad/project.json`; null when the folder has its own, which is kept. */
  readonly settings: string | null;
  /** Whether `.operad/project.json` was already in the folder and is kept as it is, also when it is empty. */
  readonly kept: boolean;
  /** The text of `.operad/project.json` as the question shows it. */
  readonly shown: string;
  readonly settingsHash: string;
  readonly identity: string;
  readonly testCommands: readonly string[];
  /** The agent and model of the project's default queue, as the person reads them. */
  readonly agent: string | undefined;
}

/** What the asker proposes for a folder that has no settings file. */
export interface ProposedSettings {
  readonly testCommand?: string | undefined;
  readonly agent?: string | undefined;
  readonly model?: string | undefined;
}

function commandText(command: CheckCommand): string {
  return typeof command === "string" ? command : command.run;
}

function agentOf(settings: ResolvedProjectSettings): string | undefined {
  const entry = settings.queues[settings.defaultQueue]?.agents[0];
  if (entry === undefined) return undefined;
  if (typeof entry === "string") return entry;
  const model = entry.models?.[0];
  return model === undefined ? entry.agent : `${entry.agent} · ${model}`;
}

/** The text of a settings file made for a folder: its test command, its default agent and model, and its branch when it is not `main`. */
export function generatedSettings(path: string, proposed: Required<Pick<ProposedSettings, "agent" | "model">> & ProposedSettings): string {
  const branch = branchOf(path);
  const file: Record<string, unknown> = {
    ...(branch === undefined || branch === "main" ? {} : { mainBranch: branch }),
    ...(proposed.testCommand === undefined ? {} : { checks: [proposed.testCommand] }),
    queues: {
      default: { agents: [{ agent: proposed.agent, models: [proposed.model] }], places: 1 },
    },
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Looks at a folder and works out what adding it would write: the checks of
 * the folder and its lists, then the settings file (the folder's own, kept, or
 * one made from what the asker proposes), read by the reader that loads it and
 * checked against `project.schema.json`.
 */
export function planAdd(
  folder: string,
  name: string | undefined,
  proposed: ProposedSettings,
  world: ProjectRequestWorld,
): AddPlan {
  let path: string;
  try {
    path = realPath(folder);
  } catch {
    throw new ProjectRequestRefused(`${folder} does not exist`);
  }
  if (!lstatSync(path).isDirectory()) throw new ProjectRequestRefused(`${path} is not a folder`);
  const id = name ?? defaultProjectId(path);
  const refused = addRefusal(path, id, world) ?? repositoryRefusal(path);
  if (refused !== undefined) throw new ProjectRequestRefused(refused);
  const file = projectSettingsPath(path);
  const own = currentText(file);
  const kept = existsSync(file);
  let text = own;
  if (!kept) {
    const { agent, model } = proposed;
    if (agent === undefined || model === undefined || model.trim().length === 0) {
      throw new ProjectRequestRefused(`${path} has no ${PROJECT_SETTINGS_FILE}: name the agent and the model to write one`);
    }
    if (!world.agentNames.includes(agent)) {
      throw new ProjectRequestRefused(`the agent is one of: ${world.agentNames.join(", ")}`);
    }
    text = generatedSettings(path, { ...proposed, agent, model });
  }
  let settings: ResolvedProjectSettings;
  try {
    const empty = text.trim().length === 0;
    let parsed: unknown;
    try {
      parsed = JSON.parse(empty ? "{}" : text);
    } catch (error) {
      throw new ProjectRequestRefused(`${PROJECT_SETTINGS_FILE} in the folder is not valid JSON: ${messageOf(error)}`);
    }
    const problems = schemaProblems(parsed);
    // The folder's own file too: the person is asked to agree to what passes the schema, so the bot can say what does not.
    // An empty file is the settings with every default, as the reader loads it.
    if (!empty && problems.length > 0) {
      throw new ProjectRequestRefused(
        `${PROJECT_SETTINGS_FILE} in the folder breaks project.schema.json: ${problems.join("; ")}`,
      );
    }
    settings = projectSettingsFromText(empty ? "{}" : text, PROJECT_SETTINGS_FILE, path);
  } catch (error) {
    if (error instanceof ProjectRequestRefused) throw error;
    throw new ProjectRequestRefused(`${PROJECT_SETTINGS_FILE} in the folder is refused: ${messageOf(error)}`);
  }
  return {
    id,
    path,
    settings: kept ? null : text,
    kept,
    shown: text,
    settingsHash: kept ? textHash(own) : "",
    identity: folderIdentity(path),
    testCommands: settings.checks.map(commandText),
    agent: agentOf(settings),
  };
}

/** What taking a project out of the list would do. */
export interface RemovePlan {
  readonly id: string;
  readonly path: string;
  /** Whether `.operad/project.json` is in the folder and stays as it is, also when it is empty. */
  readonly kept: boolean;
  /** What the project's own settings say, for the question to show: its test commands, default agent and the file's text. */
  readonly testCommands: readonly string[];
  readonly agent: string | undefined;
  readonly shown: string;
}

/** Looks at a project to remove: it is in `projects.json` and no task of it is waiting or running. */
export function planRemove(id: string, world: ProjectRequestWorld): RemovePlan {
  const listed = listedProjects(world.home);
  const entry = listed.entries[id];
  const where = isRecord(entry) && typeof entry["path"] === "string" ? entry["path"] : undefined;
  if (where === undefined) throw new ProjectRequestRefused(`there is no project "${id}" in ${HOME_PROJECTS_FILE}`);
  if (world.unended(id) > 0) {
    throw new ProjectRequestRefused(`project "${id}" has a task that has not ended; wait until every task of it is done or closed`);
  }
  const path = realOrSame(resolve(world.home, where));
  const read = readProjectSettingsSync(path);
  const file = projectSettingsPath(path);
  return {
    id,
    path,
    kept: existsSync(file),
    testCommands: read.settings.checks.map(commandText),
    agent: agentOf(read.settings),
    shown: currentText(file).trimEnd(),
  };
}

// --- answering ------------------------------------------------------------

/** What deciding a request may be given. */
export interface ProjectRequestDeps {
  readonly store: Store;
  readonly world: ProjectRequestWorld;
  readonly clock?: (() => number) | undefined;
  /** Runs after the answer is stored and before the request is checked and moved to "writing". A test kills the process here. */
  readonly afterAnswer?: (() => void) | undefined;
  /** Runs after "writing" is stored and before a file is written. A test kills the process here. */
  readonly beforeWrite?: (() => void) | undefined;
  /** Runs after the settings file is written and before `projects.json` is. A test kills the process here. */
  readonly betweenWrites?: (() => void) | undefined;
  /** Runs after `projects.json` is written and before the request is marked applied. A test kills the process here. */
  readonly afterWrites?: (() => void) | undefined;
}

/** What a request came to. */
export type ProjectRequestOutcome =
  | { readonly outcome: "applied"; readonly wroteSettings: boolean }
  | { readonly outcome: "out-of-date"; readonly why: string };

/**
 * The answer and the facts that record it in the chat, in one write: a server
 * killed between the two never leaves an answer the chat does not show. False
 * when the request was no longer waiting, and nothing is written.
 */
export function answerProjectRequestWith(
  deps: ProjectRequestDeps,
  record: ProjectRequest,
  accept: boolean,
  alongside: readonly NewFact[],
): boolean {
  return move(deps.store, record.id, "pending", accept ? "approved" : "declined", deps.clock ?? Date.now, alongside);
}

function writeProjectsFile(home: string, change: (projects: Record<string, unknown>) => boolean): boolean {
  const listed = listedProjects(home);
  const projects: Record<string, unknown> = { ...listed.entries };
  if (!change(projects)) return false;
  mkdirSync(home, { recursive: true });
  writeFileAtomicSync(homeProjectsPath(home), `${JSON.stringify({ ...listed.raw, projects }, null, 2)}\n`);
  return true;
}

function stillAsShown(deps: ProjectRequestDeps, record: ProjectRequest): string | undefined {
  const { world } = deps;
  if (record.kind === "remove") {
    if (world.unended(record.project) > 0) return `project "${record.project}" has a task that has not ended`;
    const listed = listedProjects(world.home).entries[record.project];
    return isRecord(listed) ? undefined : `project "${record.project}" is not in ${HOME_PROJECTS_FILE} any more`;
  }
  let path: string;
  try {
    path = realPath(record.path);
  } catch {
    return `${record.path} is gone`;
  }
  if (path !== record.path) return `${record.path} is not the same folder any more`;
  if (record.identity !== "" && folderIdentity(path) !== record.identity) {
    return `${record.path} is not the folder that was shown: another repository is there now`;
  }
  // A project listed by hand since the question, even with this id and path, is a project already: nothing is written.
  const refused = addRefusal(path, record.project, world) ?? repositoryRefusal(path);
  if (refused !== undefined) return refused;
  const text = currentText(projectSettingsPath(path));
  if (record.settings !== null && text === record.settings) return undefined;
  if (record.settings === null && textHash(text) === record.settingsHash) return undefined;
  if (record.settings !== null && text === "" && record.settingsHash === "") return undefined;
  return `${PROJECT_SETTINGS_FILE} in the folder changed after it was shown`;
}

/** Whether the list already is as the request would leave it: a project taken out, or added with this id and path. */
function alreadyDone(deps: ProjectRequestDeps, record: ProjectRequest): boolean {
  const listed = listedProjects(deps.world.home).entries[record.project];
  if (record.kind === "remove") return listed === undefined;
  return isRecord(listed) && typeof listed["path"] === "string" && realOrSame(resolve(deps.world.home, listed["path"])) === record.path;
}

/**
 * Writes an answered request, unless the folder is no longer as it was shown.
 * A request that only had been answered is checked as at first. One that had
 * begun to write ("writing") is finished: a restart cannot tell how far it
 * got, so a list that already is as the request leaves it counts as done.
 */
export function finishProjectRequest(deps: ProjectRequestDeps, record: ProjectRequest): ProjectRequestOutcome {
  const clock = deps.clock ?? Date.now;
  const from = record.state === "writing" ? "writing" : "approved";
  const notDone = (why: string): ProjectRequestOutcome => {
    // The request may have moved on to "writing" since the record was read.
    move(deps.store, record.id, from, "out-of-date", clock);
    move(deps.store, record.id, "writing", "out-of-date", clock);
    return { outcome: "out-of-date", why };
  };
  try {
    if (from === "approved") {
      deps.afterAnswer?.();
      const why = stillAsShown(deps, record);
      if (why !== undefined) return notDone(why);
      if (!move(deps.store, record.id, "approved", "writing", clock)) return notDone("the request was answered already");
    } else if (alreadyDone(deps, record)) {
      move(deps.store, record.id, "writing", "applied", clock);
      return { outcome: "applied", wroteSettings: record.kind === "add" && record.settings !== null };
    }
    return write(deps, record, clock);
  } catch (error) {
    // `projects.json` broken since the question: nothing is written.
    if (error instanceof ProjectRequestRefused) return notDone(error.message);
    throw error;
  }
}

function write(deps: ProjectRequestDeps, record: ProjectRequest, clock: () => number): ProjectRequestOutcome {
  deps.beforeWrite?.();
  let wroteSettings = false;
  if (record.kind === "add") {
    const file = projectSettingsPath(record.path);
    if (record.settings !== null && currentText(file) !== record.settings) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileAtomicSync(file, record.settings);
    }
    wroteSettings = record.settings !== null;
    deps.betweenWrites?.();
    writeProjectsFile(deps.world.home, (projects) => {
      const listed = projects[record.project];
      if (isRecord(listed) && listed["path"] === record.path) return false;
      projects[record.project] = { path: record.path };
      return true;
    });
  } else {
    writeProjectsFile(deps.world.home, (projects) => {
      if (projects[record.project] === undefined) return false;
      delete projects[record.project];
      return true;
    });
  }
  deps.afterWrites?.();
  move(deps.store, record.id, "writing", "applied", clock);
  return { outcome: "applied", wroteSettings };
}

/** One approved request finished after a restart, and what came of it. */
export interface RecoveredProjectRequest {
  readonly record: ProjectRequest;
  readonly result: ProjectRequestOutcome;
}

/** Every request in a state, oldest id first. */
export function listProjectRequests(store: Store, state: ProjectRequestState): readonly ProjectRequest[] {
  const found: ProjectRequest[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(PROJECT_REQUEST_OBJECT_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 500 });
    for (const object of page.objects) {
      const record = decode(object.id, object.data);
      if (record?.state === state) found.push(record);
    }
    if (page.next === undefined) break;
    cursor = page.next;
  }
  return found.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

function finishOrGiveUp(deps: ProjectRequestDeps, record: ProjectRequest): ProjectRequestOutcome {
  try {
    return finishProjectRequest(deps, record);
  } catch (error) {
    const from = record.state === "writing" ? "writing" : "approved";
    move(deps.store, record.id, from, "out-of-date", deps.clock ?? Date.now);
    move(deps.store, record.id, "writing", "out-of-date", deps.clock ?? Date.now);
    return { outcome: "out-of-date", why: messageOf(error) };
  }
}

/**
 * Run when the server starts. Finishes every approved request and drops every
 * request nobody answered: its question is closed with the restart.
 */
export function recoverProjectRequests(deps: ProjectRequestDeps): {
  readonly finished: readonly RecoveredProjectRequest[];
  readonly expired: readonly ProjectRequest[];
} {
  const clock = deps.clock ?? Date.now;
  const expired = listProjectRequests(deps.store, "pending").filter((record) =>
    move(deps.store, record.id, "pending", "expired", clock),
  );
  // One request that cannot be finished ends as not done; it does not stop the others.
  const finished = [...listProjectRequests(deps.store, "writing"), ...listProjectRequests(deps.store, "approved")].map((record) => ({
    record,
    result: finishOrGiveUp(deps, record),
  }));
  return { finished, expired };
}

/** Marks a declined answer's request as it is: used when the question cannot be asked. */
export function dropProjectRequest(store: Store, id: string, clock: () => number = Date.now): void {
  move(store, id, "pending", "declined", clock);
}
