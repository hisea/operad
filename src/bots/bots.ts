/**
 * Bots on the store: a bot is a chat that does not end, with its own memory
 * and knowledge base (ADR 0002 D1, D12). The bot object records the folder its
 * agent works in, its own folder and which agent it runs on. By default every
 * bot works in the shared folder `<home>/bots` and keeps its memory and skills
 * in its own subfolder `<home>/bots/<id>`; a bot that names a folder of its own
 * works there and keeps its memory and skills there too. Memory files are
 * loaded through `memory.ts`.
 */

import { dropPins } from "./mcp-pins.ts";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { ACCESS_LEVELS, type AccessLevel } from "../agents/access/index.ts";
import { isKeepRunsDays } from "../tasks/retention.ts";
import { isRecord } from "../platform/support.ts";
import type { JsonObject, Store } from "../store/index.ts";
import { BotError, BotNotFoundError } from "./errors.ts";
import { decodeMcpServers, type BotMcpServer } from "./mcp.ts";
import {
  MEMORY_DIR,
  PROFILE_FILE,
  BOT_TEXT_FILE,
  MAIN_MEMORY_FILE,
  ensureMemoryLayout,
  earlierProfiles,
  ensureSharedProfile,
  expandMemoryPath,
  memoryDirectory,
  skillsDirectory,
  type MemorySnapshot,
  type SnapshotOptions,
  loadMemorySnapshot,
} from "./memory.ts";
import { readKnowledgeBase } from "./settings.ts";

/** The store object type of a bot. */
export const BOT_OBJECT_TYPE = "bot";

/** The name pattern a bot name uses. */
export const BOT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

/** A bot as it is stored and read. */
export interface Bot {
  readonly id: string;
  readonly name: string;
  /** The folder its agent works in: the shared folder `<home>/bots`, or the one it names. */
  readonly folder: string;
  /** The bot's own folder, holding its memory and skills: `<home>/bots/<id>`, or the folder it names. */
  readonly ownFolder: string;
  /** The agent the bot runs on. */
  readonly agent: string;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  /** How far the bot may act without asking; absent is `edits` (`botAccess`). */
  readonly access?: AccessLevel | undefined;
  /** Extra skill directories given to the bot, besides its own `skills/`. */
  readonly skillPaths: readonly string[];
  /** The servers of other makers the bot is given; none when absent. */
  readonly mcpServers?: readonly BotMcpServer[] | undefined;
  /** How many days the ended runs of its repeating tasks are kept (ADR 0002 D7). */
  readonly keepRunsDays?: number | undefined;
  /** True when the bot reviews its chats by itself (ADR 0002 D12); off when absent. */
  readonly autoReview?: boolean | undefined;
  /** True when the bot tidies its memory by itself once a night (Dreaming, ADR 0002 D12); off when absent. */
  readonly dreaming?: boolean | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** The access levels a bot has: the chat levels without `ask`, which is not a bot's (owner, 2026-12-20). */
export const BOT_ACCESS_LEVELS: readonly AccessLevel[] = ACCESS_LEVELS.filter((level) => level !== "ask");

/** Whether a value names one of a bot's access levels. */
export function isBotAccess(value: unknown): value is AccessLevel {
  return typeof value === "string" && (BOT_ACCESS_LEVELS as readonly string[]).includes(value);
}

/** The access level of a bot that names none. */
export const DEFAULT_BOT_ACCESS: AccessLevel = "edits";

/** The access level a bot runs with. */
export function botAccess(bot: { readonly access?: AccessLevel | undefined }): AccessLevel {
  return bot.access ?? DEFAULT_BOT_ACCESS;
}

export interface CreateBotInput {
  /** The bot's key and the name of its default folder; defaults to `name`. */
  readonly id?: string | undefined;
  /** What a person sees. */
  readonly name: string;
  readonly access?: AccessLevel | undefined;
  /**
   * The folder the bot names, where it works and keeps its memory and skills.
   * Absent, empty or the shared folder: it works in the shared folder `<home>/bots`
   * and keeps them in `<home>/bots/<id>` (`botFolders`).
   */
  readonly folder?: string | undefined;
  readonly agent: string;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly skillPaths?: readonly string[] | undefined;
  readonly mcpServers?: readonly BotMcpServer[] | undefined;
  /** How many days the ended runs of its repeating tasks are kept (ADR 0002 D7). */
  readonly keepRunsDays?: number | undefined;
  /** True when the bot reviews its chats by itself. */
  readonly autoReview?: boolean | undefined;
  /** True when the bot tidies its memory by itself once a night (Dreaming, ADR 0002 D12); off when absent. */
  readonly dreaming?: boolean | undefined;
}

export interface BotUpdateInput {
  readonly agent?: string | undefined;
  readonly model?: string | null | undefined;
  readonly effort?: string | null | undefined;
}

/** What the bot functions need to know: the store, the home and a clock. */
export interface BotsOptions {
  readonly store: Store;
  readonly home: string;
  readonly clock?: (() => number) | undefined;
}

function requireName(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new BotError(`${label} must be a non-empty string`);
  }
  return value;
}

/** Refuses a name that cannot be a bot's directory under the bot home. */
export function validateBotName(name: string): void {
  if (typeof name !== "string" || !BOT_NAME_PATTERN.test(name)) {
    throw new BotError(
      `bot "${String(name)}": a name is lowercase letters, digits, "-" and "_", and starts with a letter or digit`,
    );
  }
}

/** The shared folder of a home's bots, `<home>/bots`: where a bot works unless it names a folder, and where each keeps its own subfolder. */
export function botsFolder(home: string): string {
  return join(home, "bots");
}

/** The folder that held the bots of the earlier operad: `<home>/bot`. It is only read, never made. */
export function oldBotsFolder(home: string): string {
  return join(home, "bot");
}

/** The default own folder of a bot, holding its memory and skills: `<home>/bots/<name>`. */
export function botFolder(home: string, name: string): string {
  validateBotName(name);
  return join(botsFolder(home), name);
}

/**
 * The own folder of a bot that `bots.json` lists without a folder. Bots used to default
 * to `<home>/bot/<id>`; a bot already living there keeps that place, so nothing
 * is moved, copied or deleted. Only when the old folder exists and the new one
 * does not.
 */
export function listedBotFolder(home: string, name: string): string {
  const current = botFolder(home, name);
  const old = join(oldBotsFolder(home), name);
  return existsSync(old) && !existsSync(current) ? old : current;
}

/** Where a bot works and where it keeps its memory and skills. */
export interface BotPlaces {
  readonly folder: string;
  readonly ownFolder: string;
}

/**
 * Where a bot works and keeps its memory and skills, from the folder it names.
 * None, or the shared folder: it works in the shared folder and keeps them in
 * its own subfolder: `<home>/bots/<id>` for a bot being made (`made`), and for
 * a bot read back from `bots.json` the place it already has
 * (`listedBotFolder`, which may be the earlier `<home>/bot/<id>`). Any other
 * folder: it works there and keeps them there, as a bot did before the folder
 * was shared.
 */
export function botFolders(home: string, id: string, named: string | undefined, made = false): BotPlaces {
  const written = named === undefined || named.length === 0 ? undefined : resolve(expandMemoryPath(named, home));
  if (written === undefined || isSharedFolder(home, written)) {
    return { folder: resolve(botsFolder(home)), ownFolder: resolve(made ? botFolder(home, id) : listedBotFolder(home, id)) };
  }
  return { folder: written, ownFolder: written };
}

/** One spelling of a path for comparing: through its links when it exists. */
function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Whether a folder is the home's shared folder `<home>/bots`, however it is spelled. */
export function isSharedFolder(home: string, folder: string): boolean {
  return canonical(folder) === canonical(botsFolder(home));
}

function decodeBot(object: { readonly id: string; readonly data: Readonly<Record<string, unknown>> }): Bot {
  const data = object.data;
  const folder = requireName(data["folder"], "bot folder");
  // A bot stored before the folder was shared had one folder for both.
  const ownFolder = typeof data["ownFolder"] === "string" && data["ownFolder"].length > 0 ? data["ownFolder"] : folder;
  const agent = requireName(data["agent"], "bot agent");
  const id = typeof data["id"] === "string" && data["id"].length > 0 ? data["id"] : object.id;
  const name = typeof data["name"] === "string" && data["name"].length > 0 ? data["name"] : object.id;
  const skillPaths = Array.isArray(data["skillPaths"])
    ? data["skillPaths"].filter((item): item is string => typeof item === "string")
    : [];
  const createdAt = typeof data["createdAt"] === "number" ? data["createdAt"] : 0;
  const updatedAt = typeof data["updatedAt"] === "number" ? data["updatedAt"] : createdAt;
  const model = typeof data["model"] === "string" ? data["model"] : undefined;
  const effort = typeof data["effort"] === "string" ? data["effort"] : undefined;
  const access = isBotAccess(data["access"]) ? data["access"] : undefined;
  const mcpServers = decodeMcpServers(data["mcpServers"]);
  const keepRunsDays = isKeepRunsDays(data["keepRunsDays"]) ? data["keepRunsDays"] : undefined;
  return {
    id,
    name,
    folder,
    ownFolder,
    agent,
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(access === undefined ? {} : { access }),
    skillPaths,
    ...(mcpServers.length === 0 ? {} : { mcpServers }),
    ...(keepRunsDays === undefined ? {} : { keepRunsDays }),
    ...(data["autoReview"] === true ? { autoReview: true } : {}),
    ...(data["dreaming"] === true ? { dreaming: true } : {}),
    createdAt,
    updatedAt,
  };
}

function encodeBot(bot: Bot): JsonObject {
  return {
    id: bot.id,
    name: bot.name,
    folder: bot.folder,
    ownFolder: bot.ownFolder,
    agent: bot.agent,
    model: bot.model ?? null,
    effort: bot.effort ?? null,
    access: bot.access ?? null,
    keepRunsDays: bot.keepRunsDays ?? null,
    autoReview: bot.autoReview === true,
    dreaming: bot.dreaming === true,
    skillPaths: [...bot.skillPaths],
    mcpServers: (bot.mcpServers ?? []).map((server) => ({
      name: server.name,
      command: server.command,
      args: [...server.args],
      envNames: [...server.envNames],
      ...(server.off === true ? { off: true } : {}),
    })),
    createdAt: bot.createdAt,
    updatedAt: bot.updatedAt,
  };
}

/** Reads a bot by id, or undefined when there is none. */
export function findBot(store: Store, id: string): Bot | undefined {
  const stored = store.get(BOT_OBJECT_TYPE, id);
  if (stored === undefined) return undefined;
  return decodeBot({ id: stored.id, data: stored.data });
}

/** Reads a bot by id, refusing when it does not exist. */
export function getBot(store: Store, id: string): Bot {
  const found = findBot(store, id);
  if (found === undefined) throw new BotNotFoundError(`there is no bot "${id}"`);
  return found;
}

/** Every bot, ordered by id. */
export function listBots(store: Store): readonly Bot[] {
  const found: Bot[] = [];
  let cursor: string | undefined;
  do {
    const page = store.list(BOT_OBJECT_TYPE, {
      ...(cursor === undefined ? {} : { cursor }),
      limit: 1000,
    });
    for (const object of page.objects) found.push(decodeBot({ id: object.id, data: object.data }));
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

/** Creates a bot, the folder it works in, its own folder with its memory layout, and the shared knowledge base. */
export function createBot(options: BotsOptions, input: CreateBotInput): Bot {
  const id = input.id ?? input.name;
  validateBotName(id);
  const store = options.store;
  if (findBot(store, id) !== undefined) {
    throw new BotError(`there is already a bot "${id}"`);
  }
  const agent = requireName(input.agent, "agent");
  if (agent.trim().length === 0) throw new BotError("a new bot needs an agent");
  // A bot being made gets <home>/bots/<id>, even when an earlier <home>/bot/<id> of the same name is there.
  const { folder, ownFolder } = botFolders(options.home, id, input.folder, true);
  const now = (options.clock ?? Date.now)();
  const bot: Bot = {
    id,
    name: input.name,
    folder,
    ownFolder,
    agent,
    ...(input.model === undefined ? {} : { model: requireName(input.model, "model") }),
    ...(input.effort === undefined ? {} : { effort: requireName(input.effort, "effort") }),
    ...(input.access === undefined ? {} : { access: input.access }),
    skillPaths: [...(input.skillPaths ?? [])],
    ...((input.mcpServers ?? []).length === 0 ? {} : { mcpServers: [...(input.mcpServers ?? [])] }),
    ...(input.keepRunsDays === undefined ? {} : { keepRunsDays: input.keepRunsDays }),
    ...(input.autoReview === true ? { autoReview: true } : {}),
    ...(input.dreaming === true ? { dreaming: true } : {}),
    createdAt: now,
    updatedAt: now,
  };
  mkdirSync(folder, { recursive: true });
  mkdirSync(ownFolder, { recursive: true });
  ensureMemoryLayout(memoryDirectory(ownFolder));
  // This bot's own profile from before first, then any other bot's: the first that is not the template is the person's.
  ensureSharedProfile(options.home, [
    join(memoryDirectory(ownFolder), PROFILE_FILE),
    ...earlierProfiles(options.home, listBots(options.store).map((one) => one.ownFolder)),
  ]);
  mkdirSync(skillsDirectory(ownFolder), { recursive: true });
  mkdirSync(readKnowledgeBase(options.home).directory, { recursive: true });
  writeBot(store, bot, `bot.create:${bot.id}`);
  return bot;
}

// The one place a bot's list of servers is written: a server that is no longer
// in the list forgets what it offered and what was asked about it, so the same
// server added again is a first start.
function writeBot(store: Store, bot: Bot, cause: string): void {
  store.put(BOT_OBJECT_TYPE, bot.id, encodeBot(bot), cause);
  dropPins(store, bot.id, bot.mcpServers ?? []);
}

/** Creates or replaces a bot from the home's settings, making its folders and memory layout. */
export function saveBot(options: BotsOptions, input: CreateBotInput): Bot {
  const id = input.id ?? input.name;
  validateBotName(id);
  const existing = findBot(options.store, id);
  const agent = requireName(input.agent, "agent");
  if (agent.trim().length === 0) throw new BotError("a new bot needs an agent");
  const { folder, ownFolder } = botFolders(options.home, id, input.folder);
  const now = (options.clock ?? Date.now)();
  const next: Bot = {
    id,
    name: input.name,
    folder,
    ownFolder,
    agent,
    ...(input.model === undefined ? {} : { model: requireName(input.model, "model") }),
    ...(input.effort === undefined ? {} : { effort: requireName(input.effort, "effort") }),
    ...(input.access === undefined ? {} : { access: input.access }),
    skillPaths: [...(input.skillPaths ?? [])],
    ...((input.mcpServers ?? []).length === 0 ? {} : { mcpServers: [...(input.mcpServers ?? [])] }),
    ...(input.keepRunsDays === undefined ? {} : { keepRunsDays: input.keepRunsDays }),
    ...(input.autoReview === true ? { autoReview: true } : {}),
    ...(input.dreaming === true ? { dreaming: true } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  mkdirSync(folder, { recursive: true });
  mkdirSync(ownFolder, { recursive: true });
  ensureMemoryLayout(memoryDirectory(ownFolder));
  // This bot's own profile from before first, then any other bot's: the first that is not the template is the person's.
  ensureSharedProfile(options.home, [
    join(memoryDirectory(ownFolder), PROFILE_FILE),
    ...earlierProfiles(options.home, listBots(options.store).map((one) => one.ownFolder)),
  ]);
  mkdirSync(skillsDirectory(ownFolder), { recursive: true });
  mkdirSync(readKnowledgeBase(options.home).directory, { recursive: true });
  const bot: Bot = existing === undefined ? next : { ...next, updatedAt: existing.updatedAt };
  writeBot(options.store, bot, existing === undefined ? `bot.create:${bot.id}` : `bot.update:${bot.id}`);
  return bot;
}

/** Changes a bot's settings; memory and skills change only by approved proposals. */
export function updateBot(store: Store, id: string, changes: BotUpdateInput, now: number = Date.now()): Bot {
  const bot = getBot(store, id);
  const next: Bot = {
    ...bot,
    ...(changes.agent === undefined ? {} : { agent: requireName(changes.agent, "agent") }),
    ...(changes.model === undefined
      ? {}
      : changes.model === null
        ? { model: undefined }
        : { model: requireName(changes.model, "model") }),
    ...(changes.effort === undefined
      ? {}
      : changes.effort === null
        ? { effort: undefined }
        : { effort: requireName(changes.effort, "effort") }),
    updatedAt: now,
  };
  const clean: Bot = {
    id: next.id,
    name: next.name,
    folder: next.folder,
    ownFolder: next.ownFolder,
    agent: next.agent,
    ...(next.model === undefined ? {} : { model: next.model }),
    ...(next.effort === undefined ? {} : { effort: next.effort }),
    ...(next.access === undefined ? {} : { access: next.access }),
    skillPaths: next.skillPaths,
    ...(next.mcpServers === undefined ? {} : { mcpServers: next.mcpServers }),
    ...(next.keepRunsDays === undefined ? {} : { keepRunsDays: next.keepRunsDays }),
    ...(next.autoReview === true ? { autoReview: true } : {}),
    ...(next.dreaming === true ? { dreaming: true } : {}),
    createdAt: next.createdAt,
    updatedAt: next.updatedAt,
  };
  writeBot(store, clean, `bot.update:${clean.id}`);
  return clean;
}

/** Removes a bot's object; its folders stay on disk. */
export function removeBot(store: Store, id: string): void {
  getBot(store, id);
  store.remove(BOT_OBJECT_TYPE, id, `bot.remove:${id}`);
  // What its servers offered goes with it: a bot of the same name starts without it.
  dropPins(store, id, []);
}

/** The directory of one named skill inside the bot's own folder. */
export function botSkillDirectory(bot: Bot, name: string): string {
  validateBotName(name);
  return join(skillsDirectory(bot.ownFolder), name);
}

/** The skill directories a bot mounts: its own approved skills and its listed paths. */
export function botSkillDirectories(bot: Bot): readonly string[] {
  const found: string[] = [];
  const root = skillsDirectory(bot.ownFolder);
  if (existsSync(root)) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const directory = join(root, entry.name);
      if (existsSync(join(directory, "SKILL.md"))) found.push(resolve(directory));
    }
  }
  for (const path of bot.skillPaths) {
    const directory = resolve(path);
    try {
      if (statSync(directory).isDirectory()) found.push(directory);
    } catch {
      // A listed skill path that is missing is skipped.
    }
  }
  return found.sort();
}

/** The memory files a bot carries in its snapshot, by relative path. */
export const SNAPSHOT_FILES = {
  profile: `${MEMORY_DIR}/${PROFILE_FILE}`,
  botText: `${MEMORY_DIR}/${BOT_TEXT_FILE}`,
  mainMemory: `${MEMORY_DIR}/${MAIN_MEMORY_FILE}`,
} as const;

/** The snapshot of a bot's memory for the start of a new session. */
export function botMemorySnapshot(bot: Bot, options: SnapshotOptions = {}): MemorySnapshot {
  return loadMemorySnapshot(bot, options);
}

/** What the agents module needs to put a bot's memory snapshot into a new session. */
export interface SessionMemory {
  readonly bot: string;
  /** The bot's own folder, where the memory was read. */
  readonly folder: string;
  /** The snapshot text, ready to prepend to the session's first prompt. */
  readonly prompt: string;
  readonly snapshot: MemorySnapshot;
}

/** Builds the session-start memory for one bot, giving the agents module its prompt and snapshot. */
export function sessionMemoryFor(bot: Bot, options: SnapshotOptions = {}): SessionMemory {
  const snapshot = loadMemorySnapshot(bot, options);
  return { bot: bot.id, folder: bot.ownFolder, prompt: snapshot.prompt, snapshot };
}

/** Whether a stored object is a bot; useful to callers that list by hand. */
export function isBotData(value: unknown): boolean {
  return isRecord(value) && typeof value["folder"] === "string";
}

/** A service wrapper over the bot functions, for callers that hold one home. */
export class Bots {
  private readonly options: BotsOptions;

  constructor(options: BotsOptions) {
    this.options = options;
  }

  create(input: CreateBotInput): Bot {
    return createBot(this.options, input);
  }

  get(id: string): Bot {
    return getBot(this.options.store, id);
  }

  find(id: string): Bot | undefined {
    return findBot(this.options.store, id);
  }

  list(): readonly Bot[] {
    return listBots(this.options.store);
  }

  update(id: string, changes: BotUpdateInput): Bot {
    return updateBot(
      this.options.store,
      id,
      changes,
      (this.options.clock ?? Date.now)(),
    );
  }

  remove(id: string): void {
    removeBot(this.options.store, id);
  }

  snapshot(bot: Bot | string, snapshotOptions: SnapshotOptions = {}): MemorySnapshot {
    const target = typeof bot === "string" ? this.get(bot) : bot;
    return botMemorySnapshot(target, {
      ...snapshotOptions,
      ...(snapshotOptions.clock === undefined && this.options.clock !== undefined
        ? { clock: this.options.clock }
        : {}),
    });
  }

  sessionMemory(bot: Bot | string, snapshotOptions: SnapshotOptions = {}): SessionMemory {
    const target = typeof bot === "string" ? this.get(bot) : bot;
    return sessionMemoryFor(target, {
      ...snapshotOptions,
      ...(snapshotOptions.clock === undefined && this.options.clock !== undefined
        ? { clock: this.options.clock }
        : {}),
    });
  }

  /** Applies a bot read from the home settings; returns the stored bot. */
  apply(input: CreateBotInput): Bot {
    return saveBot(this.options, input);
  }
}

/** Opens the bot service over a store and a home. */
export function openBots(options: BotsOptions): Bots {
  return new Bots(options);
}
