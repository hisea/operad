/**
 * `operad serve rename-project <old> <new> [--path <new folder>]`: a
 * maintenance command, run once with the server stopped. It moves what the
 * home keeps under a project's id, and with `--path` what it keeps under the
 * project's folder, to the new id and folder:
 *
 * - in the store, in one transaction, after a consistent copy of it is made
 *   beside it: the tasks' owner and opener, the senders of task and chat
 *   messages, the chat a project had and its history, the folders of chats under
 *   the project's folder, the kept work trees, the tokens and what the server
 *   noted for their sessions, the settings changes, the check records, check
 *   runs, command runs and flaky test history filed by the folder, the notes of
 *   expired tasks' logs and the paths into the project's log folder;
 * - in the home: the key and path in `projects.json`, the log folder, the
 *   project chat's attachments folder (and the paths to it in its messages),
 *   `desktop-updates.json`, the folders of bots in `bots.json`, and what
 *   names the project in `worker-nodes.json`.
 *
 * It does not move the folder itself, git's work trees, the GitHub remote, the
 * lead skill's link or Claude's MCP settings; it prints those steps. A second
 * run finds nothing to move and changes nothing.
 */

import { Database } from "bun:sqlite";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { expandMemoryPath } from "../bots/memory.ts";
import { safeFileName } from "../chats/attachments.ts";
import { botsSettingsPath } from "../bots/settings.ts";
import { DESKTOP_UPDATES_SETTINGS_FILE } from "../connection/desktop-updates.ts";
import { LockTimeoutError, isAlive, withLockFile } from "../platform/file-lock.ts";
import { homePaths, isPathField, type HomePaths } from "../platform/home-paths.ts";
import { setBusyTimeout, writeImmediate } from "../platform/sqlite-open.ts";
import { readSchemaVersion } from "../platform/sqlite-schema.ts";
import { writeFileAtomicSync } from "../platform/atomic-write.ts";
import { isRecord } from "../platform/support.ts";
import { homeProjectsPath } from "../projects/home-projects.ts";
import { projectLogDirectory } from "../projects/log.ts";
import { SCHEMA_VERSION, toldId } from "../store/schema.ts";
import { lockPath, runFilePath, storePath } from "./home.ts";
import { readRunFile, readServeStopping } from "./serve.ts";

/** The home's file of worker nodes; nothing else reads it yet. */
const WORKER_NODES_FILE = "worker-nodes.json";

/** The cause of every object this command writes. */
export const RENAME_PROJECT_CAUSE = "projects:rename-project";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** What the command moves, in the order it prints them. */
export const RENAME_KINDS = [
  "task owners",
  "task openers",
  "task message senders",
  "chat message senders",
  "chat attachments",
  "project chat",
  "project chat history",
  "chat folders",
  "kept work trees",
  "kept work tree folders",
  "tokens",
  "token projects",
  "session notes",
  "settings changes",
  "check records",
  "check runs",
  "command runs",
  "flaky test records",
  "triggers",
  "expired task logs",
  "log paths",
  "bots",
  "projects.json",
  "log folder",
  "desktop-updates.json",
  "bots.json",
  "worker-nodes.json",
  "attachment folder",
] as const;

export type RenameKind = (typeof RENAME_KINDS)[number];

export interface RenameProjectInput {
  readonly home: string;
  readonly from: string;
  readonly to: string;
  /** The project's new folder; without it the folder's records stay. */
  readonly path?: string | undefined;
  readonly now?: (() => number) | undefined;
  /** Whether a pid is alive; tests replace the process table. */
  readonly alive?: ((pid: number) => boolean) | undefined;
}

export interface RenameProjectResult {
  /** The copy of the store made before the change; absent when nothing changed. */
  readonly backup?: string | undefined;
  readonly counts: ReadonlyMap<RenameKind, number>;
  readonly from: string;
  readonly to: string;
  readonly oldFolder: string | undefined;
  readonly newFolder: string;
}

/** A refusal: nothing was changed. */
export class RenameRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RenameRefused";
  }
}

interface Context {
  readonly from: string;
  readonly to: string;
  readonly home: string;
  readonly paths: HomePaths;
  /** Both set and different only when the folder moves. */
  readonly oldFolder: string | undefined;
  readonly newFolder: string | undefined;
  readonly oldLogs: string;
  readonly newLogs: string;
  /** The project chat's attachments folder, old and new; the same when the id stays. */
  readonly oldAttachments: string;
  readonly newAttachments: string;
}

/** The folder a chat's attached files are kept in, as the server keeps them. */
function attachmentsFolder(home: string, chat: string): string {
  return join(home, "attachments", safeFileName(chat));
}

/** A message's attachments with the paths under the project chat's old folder moved, and how many moved. */
function movedAttachments(context: Context, value: unknown): { readonly list: unknown[]; readonly moved: number } | undefined {
  if (!Array.isArray(value) || context.oldAttachments === context.newAttachments) return undefined;
  let moved = 0;
  const list = value.map((item: unknown) => {
    if (!isRecord(item) || typeof item["path"] !== "string") return item;
    const target = under(context.paths.read(item["path"]), context.oldAttachments, context.newAttachments);
    if (target === undefined) return item;
    moved += 1;
    return { ...item, path: context.paths.stored(target) };
  });
  return moved === 0 ? undefined : { list, moved };
}

type Counts = Map<RenameKind, number>;

function add(counts: Counts, kind: RenameKind, by = 1): void {
  counts.set(kind, (counts.get(kind) ?? 0) + by);
}

/** The path moved from `root` to `target`, or undefined when it is not under `root`. */
function under(path: string, root: string, target: string): string | undefined {
  if (path === root) return target;
  return path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`) ? `${target}${path.slice(root.length)}` : undefined;
}

/** Whether a value is the old id, when the id changes at all. */
function isOld(context: Context, value: unknown): boolean {
  return context.from !== context.to && value === context.from;
}

function sessionOf(context: Context, id: unknown): string | undefined {
  if (context.from === context.to) return undefined;
  if (id === `project-${context.from}`) return `project-${context.to}`;
  if (id === `${context.from}-lead`) return `${context.to}-lead`;
  return undefined;
}

/** A stored folder moved to the new folder, in its stored form; undefined when it does not move. */
function movedFolder(context: Context, stored: unknown): string | undefined {
  if (typeof stored !== "string" || context.oldFolder === undefined || context.newFolder === undefined) return undefined;
  const moved = under(resolve(context.paths.read(stored)), context.oldFolder, context.newFolder);
  return moved === undefined ? undefined : context.paths.stored(moved);
}

/** Every path field under the old log folder, moved to the new one. */
function moveLogPaths(context: Context, value: unknown, holdsPath: boolean, moved: { count: number }): unknown {
  if (typeof value === "string") {
    if (!holdsPath) return value;
    const target = under(context.paths.read(value), context.oldLogs, context.newLogs);
    if (target === undefined) return value;
    moved.count += 1;
    return context.paths.stored(target);
  }
  if (Array.isArray(value)) return value.map((item) => moveLogPaths(context, item, holdsPath, moved));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, moveLogPaths(context, item, isPathField(key), moved)]),
  );
}

/** The key of a record filed by the project's folder, `<folder>/<rest>`, under the new folder. */
function movedKey(context: Context, id: string): string | undefined {
  if (context.oldFolder === undefined || context.newFolder === undefined) return undefined;
  return id.startsWith(`${context.oldFolder}/`) ? `${context.newFolder}${id.slice(context.oldFolder.length)}` : undefined;
}

interface Change {
  readonly id: string;
  readonly data: Record<string, unknown>;
}

/** The new id and data of one object, and what moved; undefined when nothing does. */
function changeObject(context: Context, type: string, id: string, data: Record<string, unknown>, counts: Counts): Change | undefined {
  let nextId = id;
  let next: Record<string, unknown> = data;
  const set = (key: string, value: unknown): void => {
    next = { ...next, [key]: value };
  };
  switch (type) {
    case "task": {
      if (data["ownerType"] === "project" && isOld(context, data["ownerId"])) {
        set("ownerId", context.to);
        add(counts, "task owners");
      }
      // A trigger's name is no session, whatever it looks like.
      const opener = data["openerType"] === "trigger" ? undefined : sessionOf(context, data["openerId"]);
      if (opener !== undefined) {
        set("openerId", opener);
        add(counts, "task openers");
      }
      // A task stored before its messages were objects of their own holds them.
      const messages = data["messages"];
      if (Array.isArray(messages)) {
        let moved = 0;
        const list = messages.map((message: unknown) => {
          const sender = isRecord(message) ? movedSender(context, message["sender"]) : undefined;
          if (sender === undefined || !isRecord(message)) return message;
          moved += 1;
          return { ...message, sender };
        });
        if (moved > 0) {
          set("messages", list);
          add(counts, "task message senders", moved);
        }
      }
      break;
    }
    case "task-message": {
      const sender = movedSender(context, data["sender"]);
      if (sender !== undefined) {
        set("sender", sender);
        add(counts, "task message senders");
      }
      break;
    }
    case "chat": {
      if (context.from !== context.to && id === `project-${context.from}`) {
        nextId = `project-${context.to}`;
        add(counts, "project chat");
      }
      const folder = movedFolder(context, data["folder"]);
      if (folder !== undefined) {
        set("folder", folder);
        add(counts, "chat folders");
      }
      break;
    }
    case "kept-task-tree": {
      if (isOld(context, data["project"])) {
        set("project", context.to);
        add(counts, "kept work trees");
      }
      const path = movedFolder(context, data["path"]);
      if (path !== undefined) {
        set("path", path);
        add(counts, "kept work tree folders");
      }
      break;
    }
    case "mcp-token": {
      const session = sessionOf(context, id);
      if (session !== undefined) {
        nextId = session;
        add(counts, "tokens");
      }
      const projects = data["projects"];
      if (Array.isArray(projects) && projects.some((item: unknown) => isOld(context, item))) {
        set("projects", [...new Set(projects.map((item: unknown) => (item === context.from ? context.to : item)))]);
        add(counts, "token projects");
      }
      break;
    }
    case "mcp-told": {
      const slash = id.lastIndexOf("/");
      const session = sessionOf(context, id.slice(0, slash));
      if (session !== undefined) {
        nextId = toldId(session, id.slice(slash + 1));
        add(counts, "session notes");
      }
      break;
    }
    case "settings-change": {
      const chat = sessionOf(context, data["chat"]);
      if (isOld(context, data["project"]) || chat !== undefined) {
        if (isOld(context, data["project"])) set("project", context.to);
        if (chat !== undefined) set("chat", chat);
        add(counts, "settings changes");
      }
      break;
    }
    case "project-check":
    case "project-check-run":
    case "project-exec-run":
    case "flaky-test": {
      const key = movedKey(context, id);
      const repository = movedFolder(context, data["repository"]);
      if (key !== undefined || repository !== undefined) {
        if (key !== undefined) nextId = key;
        if (repository !== undefined) set("repository", repository);
        add(
          counts,
          type === "project-check"
            ? "check records"
            : type === "project-check-run"
              ? "check runs"
              : type === "project-exec-run"
                ? "command runs"
                : "flaky test records",
        );
      }
      break;
    }
    // Filed as `<project>/<name>`: what a trigger has seen and was allowed goes with the project.
    case "trigger-state":
    case "trigger-consent":
    case "trigger-seen": {
      if (context.from !== context.to && id.startsWith(`${context.from}/`)) {
        nextId = `${context.to}${id.slice(context.from.length)}`;
        add(counts, "triggers");
      }
      break;
    }
    case "task-expired": {
      const tasks = data["tasks"];
      if (Array.isArray(tasks)) {
        let moved = 0;
        const list = tasks.map((item: unknown) => {
          if (!isRecord(item) || !isOld(context, item["logs"])) return item;
          moved += 1;
          return { ...item, logs: context.to };
        });
        if (moved > 0) {
          set("tasks", list);
          add(counts, "expired task logs", moved);
        }
      }
      break;
    }
    case "bot": {
      const folder = movedFolder(context, data["folder"]);
      const own = movedFolder(context, data["ownFolder"]);
      if (folder !== undefined || own !== undefined) {
        if (folder !== undefined) set("folder", folder);
        if (own !== undefined) set("ownFolder", own);
        add(counts, "bots");
      }
      break;
    }
    default:
      break;
  }
  if (context.oldLogs !== context.newLogs) {
    const moved = { count: 0 };
    const logged = moveLogPaths(context, next, false, moved);
    if (moved.count > 0 && isRecord(logged)) {
      next = logged;
      add(counts, "log paths", moved.count);
    }
  }
  return nextId === id && next === data ? undefined : { id: nextId, data: next };
}

function movedSender(context: Context, sender: unknown): Record<string, unknown> | undefined {
  if (!isRecord(sender) || sender["type"] !== "session") return undefined;
  const id = sessionOf(context, sender["id"]);
  return id === undefined ? undefined : { ...sender, id };
}

/** Whether a stored text may hold anything this command moves; most rows hold nothing. */
function mayHold(context: Context, text: string): boolean {
  return (
    text.includes(context.from) ||
    (context.oldFolder !== undefined && text.includes(context.oldFolder)) ||
    text.includes(`logs/${context.oldLogs.slice(context.oldLogs.lastIndexOf(sep) + 1)}`)
  );
}

interface ObjectRow {
  readonly type: string;
  readonly id: string;
  readonly data: string;
  readonly version: number;
}

interface FactRow {
  readonly seq: number;
  readonly payload: string;
}

/**
 * Moves what the store keeps under the project's id and folder; with `apply`
 * false only counts it. Refuses, changing nothing, when a new id is taken.
 */
function moveStore(database: Database, context: Context, apply: boolean, time: number): Counts {
  const counts: Counts = new Map();
  const rows = database.query<ObjectRow, []>("SELECT type, id, data, version FROM objects ORDER BY type, id").all();
  const exists = database.prepare<{ readonly found: number }, [string, string]>(
    "SELECT 1 AS found FROM objects WHERE type = ? AND id = ?",
  );
  const updateRow = database.prepare("UPDATE objects SET id = ?, data = ?, version = ?, cause = ?, time = ? WHERE type = ? AND id = ?");
  const moveFacts = database.prepare("UPDATE facts SET object_id = ? WHERE object_type = ? AND object_id = ?");
  const putFact = database.prepare(
    "INSERT INTO facts (kind, object_type, object_id, payload, cause, time) VALUES ('object.put', ?, ?, ?, ?, ?)",
  );
  const cause = JSON.stringify(RENAME_PROJECT_CAUSE);
  try {
    for (const row of rows) {
      if (!mayHold(context, row.id) && !mayHold(context, row.data)) continue;
      const data: unknown = JSON.parse(row.data);
      if (!isRecord(data)) continue;
      const change = changeObject(context, row.type, row.id, data, counts);
      if (change === undefined) continue;
      if (change.id !== row.id && exists.get(row.type, change.id) !== null) {
        throw new RenameRefused(`the store already has ${row.type} "${change.id}" beside "${row.id}"; nothing was changed`);
      }
      if (!apply) continue;
      if (change.id !== row.id) {
        if (row.type === "chat") add(counts, "project chat history", Number(database.query<{ readonly n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM facts WHERE object_type = 'chat' AND object_id = ?",
        ).get(row.id)?.n ?? 0));
        moveFacts.run(change.id, row.type, row.id);
      }
      const text = JSON.stringify(change.data);
      updateRow.run(change.id, text, row.version + 1, cause, time, row.type, row.id);
      putFact.run(row.type, change.id, JSON.stringify({ data: change.data }), cause, time);
    }
    if (!apply && context.from !== context.to) {
      const chat = database
        .query<{ readonly n: number }, [string]>("SELECT COUNT(*) AS n FROM facts WHERE object_type = 'chat' AND object_id = ?")
        .get(`project-${context.from}`);
      if ((chat?.n ?? 0) > 0) add(counts, "project chat history", chat?.n ?? 0);
    }
    // The senders of chat messages, in every chat, and the project chat's attached files.
    const attachedName = context.oldAttachments.slice(context.oldAttachments.lastIndexOf(sep) + 1);
    const facts = database
      .query<FactRow, [string]>(
        "SELECT seq, payload FROM facts WHERE kind IN ('chat.message', 'chat.waiting') AND (payload LIKE '%\"session\"%' OR instr(payload, ?) > 0)",
      )
      .all(`attachments/${attachedName}/`);
    const updateFact = database.prepare("UPDATE facts SET payload = ? WHERE seq = ?");
    try {
      for (const fact of facts) {
        if (!fact.payload.includes(context.from)) continue;
        const payload: unknown = JSON.parse(fact.payload);
        if (!isRecord(payload)) continue;
        const sender = movedSender(context, payload["sender"]);
        const attachments = movedAttachments(context, payload["attachments"]);
        if (sender === undefined && attachments === undefined) continue;
        if (sender !== undefined) add(counts, "chat message senders");
        if (attachments !== undefined) add(counts, "chat attachments", attachments.moved);
        const next = {
          ...payload,
          ...(sender === undefined ? {} : { sender }),
          ...(attachments === undefined ? {} : { attachments: attachments.list }),
        };
        if (apply) updateFact.run(JSON.stringify(next), fact.seq);
      }
    } finally {
      updateFact.finalize();
    }
  } finally {
    exists.finalize();
    updateRow.finalize();
    moveFacts.finalize();
    putFact.finalize();
  }
  return counts;
}

function readJsonObject(path: string, label: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new RenameRefused(`${label} cannot be read: ${String(error)}`);
  }
  if (!isRecord(value)) throw new RenameRefused(`${label} must be a JSON object`);
  return value;
}

function writeJson(path: string, value: unknown): void {
  writeFileAtomicSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

interface FilePlan {
  readonly projects: Record<string, unknown> | undefined;
  readonly desktop: Record<string, unknown> | undefined;
  readonly bots: { readonly value: Record<string, unknown>; readonly moved: number } | undefined;
  readonly logs: boolean;
  readonly workerNodes: { readonly value: Record<string, unknown>; readonly moved: number } | undefined;
  readonly attachments: boolean;
}

/**
 * `worker-nodes.json` with what names the project moved: a `project` that is
 * the old id, the old id in a `projects` list, and any path under the old
 * folder. The server keeps no schema of the file yet, so every field is read.
 */
function plannedWorkerNodes(file: Record<string, unknown>, context: Context): { readonly value: Record<string, unknown>; readonly moved: number } | undefined {
  let moved = 0;
  const walk = (value: unknown, key: string, inProjects: boolean): unknown => {
    if (typeof value === "string") {
      if ((key === "project" || inProjects) && isOld(context, value)) {
        moved += 1;
        return context.to;
      }
      if (context.oldFolder !== undefined && context.newFolder !== undefined && isAbsolute(value)) {
        const target = under(resolve(value), context.oldFolder, context.newFolder);
        if (target !== undefined) {
          moved += 1;
          return target;
        }
      }
      return value;
    }
    if (Array.isArray(value)) return value.map((item) => walk(item, key, key === "projects"));
    if (!isRecord(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name, false)]));
  };
  const value = walk(file, "", false);
  return moved === 0 || !isRecord(value) ? undefined : { value, moved };
}

/** The new `projects.json`, or undefined when it already names the new id and folder. */
function plannedProjects(file: Record<string, unknown>, context: Context, newPath: string | undefined): Record<string, unknown> | undefined {
  const projects = file["projects"];
  if (!isRecord(projects)) return undefined;
  let changed = false;
  const entries = Object.entries(projects).map(([id, entry]): [string, unknown] => {
    if (id !== context.from && id !== context.to) return [id, entry];
    const key = context.to;
    if (id !== key) changed = true;
    if (newPath !== undefined && isRecord(entry) && entry["path"] !== newPath) {
      changed = true;
      return [key, { ...entry, path: newPath }];
    }
    return [key, entry];
  });
  return changed ? { ...file, projects: Object.fromEntries(entries) } : undefined;
}

/** `bots.json` with every bot folder under the old folder moved, and how many moved. */
function plannedBots(file: Record<string, unknown>, context: Context): { readonly value: Record<string, unknown>; readonly moved: number } | undefined {
  const bots = file["bots"];
  if (!isRecord(bots) || context.oldFolder === undefined || context.newFolder === undefined) return undefined;
  let moved = 0;
  const next = Object.fromEntries(
    Object.entries(bots).map(([id, entry]): [string, unknown] => {
      if (!isRecord(entry)) return [id, entry];
      let bot = entry;
      for (const key of ["folder", "path", "cwd"]) {
        const written = bot[key];
        if (typeof written !== "string" || written.length === 0) continue;
        const named = resolve(context.paths.read(expandMemoryPath(context.paths.read(written), context.home)));
        const target = context.oldFolder === undefined || context.newFolder === undefined ? undefined : under(named, context.oldFolder, context.newFolder);
        if (target === undefined) continue;
        bot = { ...bot, [key]: target };
      }
      if (bot !== entry) moved += 1;
      return [id, bot];
    }),
  );
  return moved === 0 ? undefined : { value: { ...file, bots: next }, moved };
}

/** A path next to the store that is not taken yet. */
function backupPath(home: string, now: number): string {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const base = `${storePath(home)}.before-rename-${stamp}`;
  let path = base;
  for (let number = 2; existsSync(path); number += 1) path = `${base}-${number}`;
  return path;
}

function serverRuns(home: string, alive: (pid: number) => boolean): boolean {
  try {
    const run = readRunFile(readFileSync(runFilePath(home), "utf8"));
    if (run !== undefined && alive(run.pid)) return true;
  } catch {
    // No run file: no server wrote one.
  }
  const stopping = readServeStopping(home);
  return stopping !== undefined && alive(stopping);
}

function refusedWhileRunning(home: string): RenameRefused {
  return new RenameRefused(
    `a server runs on ${home}; stop it first (operad serve stop, or operad serve uninstall when it is installed)`,
  );
}

/** Moves what the home keeps under one project id and folder to another. */
export async function renameProject(input: RenameProjectInput): Promise<RenameProjectResult> {
  const home = resolve(input.home);
  const { from, to } = input;
  const alive = input.alive ?? isAlive;
  const now = input.now ?? Date.now;
  if (!NAME.test(from) || !NAME.test(to)) {
    throw new RenameRefused("a project id is letters, digits, . _ - and starts with a letter or digit");
  }
  if (from === to && input.path === undefined) {
    throw new RenameRefused("the old and the new project id are the same; give --path to move only the folder");
  }
  if (!existsSync(home)) throw new RenameRefused(`${home} does not exist`);
  if (serverRuns(home, alive)) throw refusedWhileRunning(home);
  try {
    return await withLockFile(lockPath(home), () => renameLocked(home, from, to, input.path, now), {
      timeoutMs: 0,
      label: "rename-project",
      onLog: () => undefined,
    });
  } catch (error) {
    if (error instanceof LockTimeoutError) throw refusedWhileRunning(home);
    throw error;
  }
}

function renameLocked(home: string, from: string, to: string, path: string | undefined, now: () => number): RenameProjectResult {
  const projectsFile = readJsonObject(homeProjectsPath(home), homeProjectsPath(home));
  const listed = isRecord(projectsFile?.["projects"]) ? projectsFile["projects"] : {};
  const old = listed[from];
  const renamed = listed[to];
  if (from !== to && old !== undefined && renamed !== undefined) {
    throw new RenameRefused(`${homeProjectsPath(home)} has both "${from}" and "${to}"; nothing was changed`);
  }
  const entry = old ?? renamed;
  if (!isRecord(entry) || typeof entry["path"] !== "string") {
    throw new RenameRefused(`no project "${from}" in ${homeProjectsPath(home)}`);
  }
  const listedFolder = resolve(home, entry["path"]);
  const newFolder = path === undefined ? listedFolder : resolve(path);
  const folderMoves = newFolder !== listedFolder;
  const context: Context = {
    from,
    to,
    home,
    paths: homePaths(home),
    oldFolder: folderMoves ? listedFolder : undefined,
    newFolder: folderMoves ? newFolder : undefined,
    oldLogs: projectLogDirectory(home, from),
    newLogs: projectLogDirectory(home, to),
    oldAttachments: attachmentsFolder(home, `project-${from}`),
    newAttachments: attachmentsFolder(home, `project-${to}`),
  };

  // The files outside the store.
  if (existsSync(context.oldLogs) && existsSync(context.newLogs) && context.oldLogs !== context.newLogs) {
    throw new RenameRefused(`both ${context.oldLogs} and ${context.newLogs} exist; nothing was changed`);
  }
  const attachmentsMove = existsSync(context.oldAttachments) && context.oldAttachments !== context.newAttachments;
  if (attachmentsMove && existsSync(context.newAttachments)) {
    throw new RenameRefused(`both ${context.oldAttachments} and ${context.newAttachments} exist; nothing was changed`);
  }
  const workerNodesPath = join(home, WORKER_NODES_FILE);
  const workerNodesFile = readJsonObject(workerNodesPath, workerNodesPath);
  const desktopPath = join(home, DESKTOP_UPDATES_SETTINGS_FILE);
  const desktopFile = readJsonObject(desktopPath, desktopPath);
  const botsFile = readJsonObject(botsSettingsPath(home), botsSettingsPath(home));
  const files: FilePlan = {
    projects: projectsFile === undefined ? undefined : plannedProjects(projectsFile, context, folderMoves ? newFolder : undefined),
    desktop: desktopFile !== undefined && isOld(context, desktopFile["project"]) ? { ...desktopFile, project: to } : undefined,
    bots: botsFile === undefined ? undefined : plannedBots(botsFile, context),
    logs: existsSync(context.oldLogs) && context.oldLogs !== context.newLogs,
    workerNodes: workerNodesFile === undefined ? undefined : plannedWorkerNodes(workerNodesFile, context),
    attachments: attachmentsMove,
  };

  const store = storePath(home);
  const database = existsSync(store) ? new Database(store) : undefined;
  try {
    let counts: Counts = new Map();
    if (database !== undefined) {
      setBusyTimeout(database);
      const version = readSchemaVersion(database);
      if (version !== SCHEMA_VERSION) {
        throw new RenameRefused(
          `${store} uses schema_version ${String(version)}, but this build uses ${SCHEMA_VERSION}; start the server of this build once first`,
        );
      }
      counts = writeImmediate(database, () => moveStore(database, context, false, now()));
    }
    const fileCount = Number(files.projects !== undefined) + Number(files.desktop !== undefined) + Number(files.bots !== undefined) + Number(files.logs) +
      Number(files.workerNodes !== undefined) + Number(files.attachments);
    if (counts.size === 0 && fileCount === 0) {
      return { counts, from, to, oldFolder: context.oldFolder, newFolder };
    }
    let backup: string | undefined;
    if (database !== undefined && counts.size > 0) {
      backup = backupPath(home, now());
      database.run("VACUUM INTO ?", [backup]);
      const time = now();
      counts = writeImmediate(database, () => moveStore(database, context, true, time));
    }
    // The files follow the store; projects.json last, so a run stopped on the way is finished by the next.
    if (files.logs) {
      renameSync(context.oldLogs, context.newLogs);
      add(counts, "log folder");
    }
    if (files.attachments) {
      renameSync(context.oldAttachments, context.newAttachments);
      add(counts, "attachment folder");
    }
    if (files.workerNodes !== undefined) {
      writeJson(workerNodesPath, files.workerNodes.value);
      add(counts, "worker-nodes.json", files.workerNodes.moved);
    }
    if (files.desktop !== undefined) {
      writeJson(desktopPath, files.desktop);
      add(counts, "desktop-updates.json");
    }
    if (files.bots !== undefined) {
      writeJson(botsSettingsPath(home), files.bots.value);
      add(counts, "bots.json", files.bots.moved);
    }
    if (files.projects !== undefined) {
      writeJson(homeProjectsPath(home), files.projects);
      add(counts, "projects.json");
    }
    return { ...(backup === undefined ? {} : { backup }), counts, from, to, oldFolder: context.oldFolder, newFolder };
  } finally {
    database?.close();
  }
}

/** The lines the command prints: the copy, what moved, and what is left for the person. */
export function renameReport(result: RenameProjectResult, home: string): readonly string[] {
  const lines: string[] = [];
  if (result.counts.size === 0) {
    lines.push(`nothing to move: the home already uses "${result.to}"${result.oldFolder === undefined ? "" : ` and ${result.newFolder}`}`);
  } else {
    if (result.backup !== undefined) lines.push(`copied the store to ${result.backup}`);
    const id = result.from === result.to ? "" : `"${result.from}" to "${result.to}"`;
    const folder = result.oldFolder === undefined ? "" : `${result.oldFolder} to ${result.newFolder}`;
    lines.push(`moved ${[id, folder].filter((part) => part !== "").join(", ")}:`);
    for (const kind of RENAME_KINDS) {
      const count = result.counts.get(kind);
      if (count !== undefined) lines.push(`  ${kind}: ${count}`);
    }
  }
  const folder = result.newFolder;
  lines.push("left for you:");
  if (result.oldFolder !== undefined) lines.push(`  mv ${result.oldFolder} ${folder}`);
  lines.push(`  cd ${folder} && git worktree repair ${join(folder, ".operad-worktrees")}/*   (and any work tree elsewhere)`);
  lines.push(`  ln -sfn ${join(folder, "skills", "lead")} ~/.claude/skills/lead`);
  lines.push(`  bun bin/operad.ts serve token --home ${home} --project ${result.to}   (for each session that had a token)`);
  if (result.from !== result.to) lines.push(`  claude mcp remove ${result.from}, then claude mcp add ${result.to} with the new token`);
  lines.push("  rename the repository on GitHub, then git remote set-url origin <new address>");
  lines.push(`  bun bin/operad.ts serve install --home ${home}   (from ${folder})`);
  return lines;
}
