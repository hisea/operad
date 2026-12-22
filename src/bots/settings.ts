/**
 * The bots of a home, in `$OPERAD_HOME/bots.json`: each bot's folder (absent:
 * the shared bot folder), agent,
 * model, effort and skill paths. The file's shape and bounds are in
 * `bots.schema.json` beside this module.
 */

import { readFileSync } from "node:fs";
import { isKeepRunsDays, KEEP_RUNS_DAYS } from "../tasks/retention.ts";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homePaths, type HomePaths } from "../platform/home-paths.ts";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";
import type { AccessLevel } from "../agents/access/index.ts";
import { BOT_ACCESS_LEVELS, BOT_NAME_PATTERN, botFolders, isBotAccess } from "./bots.ts";
import { DEFAULT_KNOWLEDGE_INBOX, writableFolderProblem, type KnowledgeBase } from "./knowledge.ts";
import { checkMcpServers, mcpServerOf, McpSettingsError, type BotMcpServer } from "./mcp.ts";
import { expandMemoryPath, memoryCaps, type MemoryCaps } from "./memory.ts";

/** The file name of the bots settings under the operad home. */
export const BOTS_SETTINGS_FILE = "bots.json";

/** The `$id` of the shipped schema. */
export const BOTS_SETTINGS_SCHEMA = "https://operad.io/schemas/bots.schema.json";

/** The schema file name beside the module. */
export const BOTS_SCHEMA_FILE = "bots.schema.json";

/** One bot as the home's settings name it. */
export interface HomeBot {
  readonly id: string;
  readonly name: string;
  /** The folder it works in: the shared folder `<home>/bots` unless the entry names another (`botFolders`). */
  readonly folder: string;
  /** Its own folder, holding its memory and skills: `<home>/bots/<id>`, or the folder the entry names. */
  readonly ownFolder: string;
  readonly agent: string;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  /** How far the bot may act without asking; absent is `edits`. */
  readonly access?: AccessLevel | undefined;
  readonly skillPaths: readonly string[];
  /** The servers of other makers the bot is given; no secret value is in the file. */
  readonly mcpServers?: readonly BotMcpServer[] | undefined;
  /** How many days the ended runs of its repeating tasks are kept (ADR 0002 D7). */
  readonly keepRunsDays?: number | undefined;
  /** True when the bot reviews its chats by itself; off when absent. */
  readonly autoReview?: boolean | undefined;
  /** True when the bot tidies its memory by itself once a night (Dreaming, ADR 0002 D12); off when absent. */
  readonly dreaming?: boolean | undefined;
}

/** The longest name a person gives a bot, in characters. */
export const BOT_DISPLAY_NAME_MAX = 60;

/** Why a display name is refused, or undefined when it is one: trimmed, 1 to 60 characters on one line, no control characters. */
export function displayNameProblem(value: unknown): string | undefined {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length === 0 || [...name].length > BOT_DISPLAY_NAME_MAX || /[\p{Cc}\u2028\u2029]/u.test(name)) {
    return "a name is 1 to 60 characters on one line";
  }
  return undefined;
}

export type HomeBotsRead =
  | { readonly ok: true; readonly bots: readonly HomeBot[]; readonly memoryCaps: MemoryCaps }
  | { readonly ok: false; readonly bots: readonly HomeBot[]; readonly message: string };

const MEMORY_CAP_KEYS: readonly string[] = ["profile", "botText", "mainMemory", "topicIndex", "topic"];

function isMemoryCapKey(key: string): key is keyof MemoryCaps {
  return MEMORY_CAP_KEYS.includes(key);
}

/** The memory caps of every bot, in UTF-8 bytes (`memoryCaps`): each layer the file names over its default. */
export function memoryCapsOfSettings(value: unknown): MemoryCaps {
  if (!isRecord(value) || !Object.hasOwn(value, "memoryCaps")) return memoryCaps();
  const given = value["memoryCaps"];
  if (!isRecord(given)) fail("memoryCaps", "must be an object");
  const caps: { -readonly [K in keyof MemoryCaps]?: number } = {};
  for (const [key, size] of Object.entries(given)) {
    if (!isMemoryCapKey(key)) fail(`memoryCaps.${key}`, "is not a memory cap");
    if (typeof size !== "number" || !Number.isInteger(size) || size < 256 || size > 1048576) {
      fail(`memoryCaps.${key}`, "must be a whole number of bytes from 256 to 1048576");
    }
    caps[key] = size;
  }
  return memoryCaps(caps);
}

/** A folder inside the knowledge base as written, none of its parts hidden, `.` or `..`. */
function insideFolder(value: unknown, field: string): string {
  const written = nonEmpty(value, field).replace(/\/+$/u, "");
  const parts = written.split("/");
  if (written.includes("\\") || parts.some((part) => part === "" || part.startsWith("."))) {
    fail(field, "must name a folder inside the knowledge base");
  }
  return written;
}

/** The folders bots write in: each inside the knowledge base, with no symbolic link on the way to it. */
function writableOf(value: unknown, directory: string): readonly string[] {
  const folders = stringList(value, "knowledgeBase.writable").map((item, index) => {
    const field = `knowledgeBase.writable[${index}]`;
    const folder = insideFolder(item, field);
    const problem = writableFolderProblem(directory, folder);
    if (problem !== undefined) fail(field, problem);
    return folder;
  });
  return [...new Set(folders)];
}

/** The knowledge base the file names (`knowledgeBase`): `<home>/wiki` with the inbox `Inbox` by default. */
export function knowledgeBaseOfSettings(home: string, value: unknown, userHome?: string): KnowledgeBase {
  const given = isRecord(value) && Object.hasOwn(value, "knowledgeBase") ? value["knowledgeBase"] : {};
  if (!isRecord(given)) fail("knowledgeBase", "must be an object");
  for (const key of Object.keys(given)) {
    if (key !== "directory" && key !== "inbox" && key !== "writable") fail(`knowledgeBase.${key}`, "is not a knowledge base setting");
  }
  const directory = Object.hasOwn(given, "directory") ? nonEmpty(given["directory"], "knowledgeBase.directory") : "wiki";
  // Read as a bot's folder is: the store reads the saved access rules this way, so both name one folder.
  const folder = homePaths(home).read(expandMemoryPath(directory, resolve(home), userHome));
  return {
    directory: folder,
    inbox: Object.hasOwn(given, "inbox") ? insideFolder(given["inbox"], "knowledgeBase.inbox") : DEFAULT_KNOWLEDGE_INBOX,
    writable: Object.hasOwn(given, "writable") ? writableOf(given["writable"], folder) : [],
  };
}

/** The last knowledge base each home's file named. */
const lastKnowledgeBase = new Map<string, KnowledgeBase>();

/**
 * The knowledge base in force, read from the file when it is needed. While the
 * file is broken the last one read holds, so a slip in the file does not take
 * the person's notes out of the bots' access rules; bots write in no folder of
 * it until the file reads again, since the file may be refused because such a
 * folder now leads elsewhere.
 */
export function readKnowledgeBase(home: string): KnowledgeBase {
  let found: KnowledgeBase;
  try {
    found = knowledgeBaseOfSettings(home, JSON.parse(readFileSync(botsSettingsPath(home), "utf8")));
  } catch (error) {
    if (!isMissingFile(error)) return { ...(lastKnowledgeBase.get(home) ?? knowledgeBaseOfSettings(home, {})), writable: [] };
    found = knowledgeBaseOfSettings(home, {});
  }
  lastKnowledgeBase.set(home, found);
  return found;
}

export const botsSettingsPath = (home: string): string => join(home, BOTS_SETTINGS_FILE);

/** A bots settings value that breaks the schema. */
export class BotSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BotSettingsError";
  }
}

function fail(field: string, detail: string): never {
  throw new BotSettingsError(detail === "" ? field : `${field}: ${detail}`);
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(field, "must be a non-empty string");
  }
  return value;
}

function optionalString(
  entry: Record<string, unknown>,
  key: string,
  field: string,
): string | undefined {
  if (!Object.hasOwn(entry, key)) return undefined;
  return nonEmpty(entry[key], field);
}

function stringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) fail(field, "must be a list of non-empty strings");
  return value.map((item, index) => nonEmpty(item, `${field}[${index}]`));
}

export const BOT_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "access",
  "folder",
  "path",
  "cwd",
  "agent",
  "harness",
  "model",
  "effort",
  "skillPaths",
  "skills",
  "mcpServers",
  "keepRunsDays",
  "autoReview",
  "dreaming",
]);

/** Validates a bots settings value against the shipped schema, resolving folders. */
export function validateBotsSettings(home: string, value: unknown): readonly HomeBot[] {
  if (!isRecord(value)) fail("settings", "must be a JSON object");
  for (const key of Object.keys(value)) {
    if (key !== "$schema" && key !== "bots" && key !== "memoryCaps" && key !== "knowledgeBase") {
      fail(key, "is not a bot setting");
    }
  }
  if (Object.hasOwn(value, "$schema") && typeof value["$schema"] !== "string") {
    fail("$schema", "must be a string");
  }
  knowledgeBaseOfSettings(home, value);
  const entries = value["bots"];
  if (entries === undefined) return [];
  if (!isRecord(entries)) fail("bots", "must be an object");
  const bots: HomeBot[] = [];
  const paths = homePaths(home);
  for (const [name, entry] of Object.entries(entries)) {
    if (!BOT_NAME_PATTERN.test(name)) {
      fail(
        `bots.${name}`,
        'a name is lowercase letters, digits, "_", "-" and starts with a letter or digit',
      );
    }
    if (!isRecord(entry)) fail(`bots.${name}`, "must be an object");
    for (const key of Object.keys(entry)) {
      if (!BOT_FIELDS.has(key)) fail(`bots.${name}.${key}`, "is not a bot setting");
    }
    const writtenFolder = [
      optionalString(entry, "folder", `bots.${name}.folder`),
      optionalString(entry, "path", `bots.${name}.path`),
      optionalString(entry, "cwd", `bots.${name}.cwd`),
    ].find((item) => item !== undefined);
    const agent =
      optionalString(entry, "agent", `bots.${name}.agent`) ??
      optionalString(entry, "harness", `bots.${name}.harness`);
    if (agent === undefined) fail(`bots.${name}.agent`, "must be a non-empty string");
    const displayName = Object.hasOwn(entry, "name") ? entry["name"] : name;
    const nameProblem = displayNameProblem(displayName);
    if (nameProblem !== undefined) fail(`bots.${name}.name`, nameProblem);
    const written = entry["access"];
    if (Object.hasOwn(entry, "access") && !isBotAccess(written)) {
      fail(`bots.${name}.access`, `must be one of ${BOT_ACCESS_LEVELS.join(", ")}`);
    }
    const model = optionalString(entry, "model", `bots.${name}.model`);
    const effort = optionalString(entry, "effort", `bots.${name}.effort`);
    const listedSkills = entry["skillPaths"] ?? entry["skills"];
    const skillPaths =
      listedSkills === undefined
        ? []
        : stringList(listedSkills, `bots.${name}.skillPaths`).map((path) => paths.read(path));
    const mcpServers = mcpServersOfEntry(paths, entry["mcpServers"], `bots.${name}.mcpServers`);
    const keepRunsDays = entry["keepRunsDays"];
    if (keepRunsDays !== undefined && !isKeepRunsDays(keepRunsDays)) {
      fail(`bots.${name}.keepRunsDays`, `must be a whole number from ${KEEP_RUNS_DAYS.min} to ${KEEP_RUNS_DAYS.max}`);
    }
    const autoReview = entry["autoReview"];
    if (autoReview !== undefined && typeof autoReview !== "boolean") fail(`bots.${name}.autoReview`, "must be true or false");
    const dreaming = entry["dreaming"];
    if (dreaming !== undefined && typeof dreaming !== "boolean") fail(`bots.${name}.dreaming`, "must be true or false");
    // A folder written absolute may name the home as it was before it moved.
    const named = writtenFolder === undefined || writtenFolder === "" ? undefined : paths.read(expandMemoryPath(paths.read(writtenFolder), home));
    const { folder, ownFolder } = botFolders(home, name, named);
    bots.push({
      id: name,
      name: String(displayName).trim(),
      folder,
      ownFolder,
      agent,
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(isBotAccess(written) ? { access: written } : {}),
      skillPaths,
      ...(mcpServers.length === 0 ? {} : { mcpServers }),
      ...(keepRunsDays === undefined ? {} : { keepRunsDays }),
      ...(autoReview === true ? { autoReview: true } : {}),
      ...(dreaming === true ? { dreaming: true } : {}),
    });
  }
  return bots;
}

/** The servers of one entry of the file: an object by name, each with a command, its arguments and the names of its secrets. */
function mcpServersOfEntry(paths: HomePaths, value: unknown, field: string): BotMcpServer[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return fail(field, "must be an object of servers by name");
  const given: unknown[] = [];
  for (const [serverName, server] of Object.entries(value)) {
    if (!isRecord(server)) return fail(`${field}.${serverName}`, "must be an object");
    for (const key of Object.keys(server)) {
      if (key !== "command" && key !== "args" && key !== "envNames" && key !== "off") fail(`${field}.${serverName}.${key}`, "is not a server setting");
    }
    const off = server["off"];
    if (off !== undefined && typeof off !== "boolean") fail(`${field}.${serverName}.off`, "must be true or false");
    const names = server["envNames"];
    if (names !== undefined && (!Array.isArray(names) || names.some((item) => typeof item !== "string"))) {
      fail(`${field}.${serverName}.envNames`, "must be a list of names");
    }
    given.push({
      name: serverName,
      command: server["command"],
      args: server["args"],
      env: Object.fromEntries((Array.isArray(names) ? names : []).map((item) => [String(item), null])),
      off,
    });
  }
  try {
    return checkMcpServers(given)
      .map(mcpServerOf)
      .map((server) => ({ ...server, command: paths.read(server.command), args: server.args.map((arg) => paths.read(arg)) }));
  } catch (error) {
    if (error instanceof McpSettingsError) return fail(field, error.message);
    throw error;
  }
}

/** Reads and validates the file; a missing file is no bots, a broken one is reported. */
export async function readHomeBots(home: string): Promise<HomeBotsRead> {
  const path = botsSettingsPath(home);
  const failRead = (detail: string): HomeBotsRead => ({
    ok: false,
    bots: [],
    message: `${path} ${detail}`,
  });
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, bots: [], memoryCaps: memoryCaps() };
    return failRead(`cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return failRead(`is not valid JSON: ${messageOf(error)}`);
  }
  try {
    return { ok: true, bots: validateBotsSettings(home, raw), memoryCaps: memoryCapsOfSettings(raw) };
  } catch (error) {
    return failRead(messageOf(error));
  }
}

/**
 * The memory caps in force, read from the file when a session needs them: a
 * missing or broken file gives the defaults (a broken file is reported where
 * the bots are read).
 */
export function readMemoryCaps(home: string): MemoryCaps {
  try {
    return memoryCapsOfSettings(JSON.parse(readFileSync(botsSettingsPath(home), "utf8")));
  } catch {
    return memoryCaps();
  }
}
