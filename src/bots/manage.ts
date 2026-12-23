/**
 * Making, changing and removing a bot through the home's `bots.json`, for the
 * apps' HTTP requests, and what a form needs to offer (`botOptions`). The file
 * stays the one place a bot's settings live: a change is written to it whole
 * and atomically, one at a time, and takes effect at once without the watch.
 * Every refusal is a `BotFieldError` whose line a person reads and whose
 * `field` names the setting it is about.
 */

import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { agentCapabilities, modelOptionOf, modelValues, NO_MODEL_CATALOG, type AccessLevel, type AgentsSettings, type ModelCatalog, type ModelOption } from "../agents/index.ts";
import { homePaths } from "../platform/home-paths.ts";
import { writeJsonAtomic } from "../platform/index.ts";
import { OWN_ROOT } from "../platform/packaged.ts";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";
import { BOT_ACCESS_LEVELS, botFolder, botFolders, botsFolder, DEFAULT_BOT_ACCESS, isBotAccess, isSharedFolder, type Bot, type Bots } from "./bots.ts";
import { BotFieldError, BotNotFoundError, type BotField } from "./errors.ts";
import { checkMcpServers, givenOf, mcpServerOf, McpSettingsError, type BotMcpServer, type McpServerGiven } from "./mcp.ts";
import { McpSecretsError, readMcpSecrets, writeMcpSecrets, type BotMcpSecrets } from "./mcp-secrets.ts";
import { expandMemoryPath } from "./memory.ts";
import { botsSettingsPath, displayNameProblem, validateBotsSettings, type HomeBot } from "./settings.ts";

/** What a request to make a bot says. */
export interface NewBot {
  readonly name: string;
  readonly agent: string;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly folder?: string | undefined;
  readonly access?: AccessLevel | undefined;
  readonly skillPaths?: readonly string[] | undefined;
  readonly mcpServers?: readonly McpServerGiven[] | undefined;
}

/** What a request to change a bot says; null clears a model or an effort. */
export interface BotChange {
  readonly name?: string | undefined;
  readonly agent?: string | undefined;
  readonly model?: string | null | undefined;
  readonly effort?: string | null | undefined;
  readonly folder?: string | undefined;
  readonly access?: AccessLevel | undefined;
  readonly skillPaths?: readonly string[] | undefined;
  /** Whether the bot reviews its chats by itself. */
  readonly autoReview?: boolean | undefined;
  /** True when the bot tidies its memory by itself once a night (Dreaming, ADR 0002 D12); off when absent. */
  readonly dreaming?: boolean | undefined;
  /** All the servers the bot has from now on; each secret is a text, or null to keep the stored one. */
  readonly mcpServers?: readonly McpServerGiven[] | undefined;
  /** Servers added after the ones the bot has, instead of `mcpServers`; one with the name of a server the bot has is refused. */
  readonly addMcpServers?: readonly McpServerGiven[] | undefined;
}

/** What the server does besides writing the file; the runner supplies it. */
export interface BotEffects {
  /** A bot was made or changed: bring the running parts in line. `before` is the bot as it was. */
  applied(bot: Bot, before: Bot | undefined): Promise<void> | void;
  /** A bot was taken out: stop its running reply. */
  removed(id: string): Promise<void>;
  /** How many tasks of the bot have not ended. */
  unended(id: string): number;
}

/** What the changes need to know. */
export interface BotManageContext {
  readonly home: string;
  readonly bots: Bots;
  /** The agents this server can run. */
  readonly agentNames: readonly string[];
  readonly effects: BotEffects;
  /** The person's own home folder, for `~`; defaults to the machine's. */
  readonly userHome?: string | undefined;
  /** Makes the random part of an id; a test supplies its own. */
  readonly random?: (() => string) | undefined;
}

/** The ids no bot may have: `options` is a path of its own. */
export const RESERVED_BOT_IDS: ReadonlySet<string> = new Set(["options"]);

/** The folder of skills the options list, under the person's home. */
export const SKILLS_FOLDER = join(".agents", "skills");

/** The skill that ships with the server, which a new bot has unless the request says otherwise. */
export const START_PROJECT_SKILL = join(OWN_ROOT, "skills", "start-project");

const NAME_LINE = "a name is 1 to 60 characters on one line";

// --- one change at a time --------------------------------------------------

const queues = new Map<string, Promise<unknown>>();

/** Runs `work` after every earlier change of the same home ended, whatever became of it. */
function serial<T>(home: string, work: () => Promise<T>): Promise<T> {
  const before = queues.get(home) ?? Promise.resolve();
  const run = before.then(work, work);
  const tail = run.catch(() => undefined);
  queues.set(home, tail);
  void tail.then(() => {
    if (queues.get(home) === tail) queues.delete(home);
  });
  return run;
}

// --- the file --------------------------------------------------------------

interface FileState {
  /** The whole file as JSON, for writing back. */
  readonly raw: Record<string, unknown>;
  readonly entries: Record<string, unknown>;
  readonly bots: readonly HomeBot[];
}

/** Reads the file for a change; a file that does not read is never written over. */
async function readFileState(home: string): Promise<FileState> {
  const path = botsSettingsPath(home);
  const refuse = (why: string): never => {
    throw new BotFieldError(undefined, `${path} ${why}, so nothing was changed`);
  };
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { raw: {}, entries: {}, bots: [] };
    return refuse(`cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return refuse(`is not valid JSON: ${messageOf(error)}`);
  }
  let bots: readonly HomeBot[];
  try {
    bots = validateBotsSettings(home, raw);
  } catch (error) {
    return refuse(messageOf(error));
  }
  if (!isRecord(raw)) return refuse("is not a JSON object");
  const entries = isRecord(raw["bots"]) ? raw["bots"] : {};
  return { raw, entries, bots };
}

async function writeFileState(home: string, state: FileState, entries: Record<string, unknown>): Promise<void> {
  const next = { ...state.raw, bots: entries };
  await writeJsonAtomic(botsSettingsPath(home), next, { space: 2 });
}

/** The entry a bot has in the file, in the file's canonical names. */
export function entryOf(bot: Bot, home: string): Record<string, unknown> {
  // A bot that works in the shared folder names none: reading it back gives the shared folder and its own subfolder again.
  // A folder under the home is written relative to it: the reader resolves it against the home.
  const paths = homePaths(home);
  const underHome = (path: string): string => paths.stored(path).replace(/^\$OPERAD_HOME\//u, "");
  const folder = isSharedFolder(home, bot.folder) ? undefined : underHome(bot.folder);
  return {
    name: bot.name,
    agent: bot.agent,
    ...(bot.model === undefined ? {} : { model: bot.model }),
    ...(bot.effort === undefined ? {} : { effort: bot.effort }),
    ...(bot.access === undefined ? {} : { access: bot.access }),
    ...(bot.keepRunsDays === undefined ? {} : { keepRunsDays: bot.keepRunsDays }),
    ...(bot.autoReview === true ? { autoReview: true } : {}),
    ...(bot.dreaming === true ? { dreaming: true } : {}),
    ...(folder === undefined ? {} : { folder }),
    ...(bot.skillPaths.length === 0 ? {} : { skillPaths: bot.skillPaths.map(paths.stored) }),
    ...((bot.mcpServers ?? []).length === 0
      ? {}
      : {
          mcpServers: Object.fromEntries(
            (bot.mcpServers ?? []).map((server) => [
              server.name,
              {
                command: paths.stored(server.command),
                ...(server.args.length === 0 ? {} : { args: server.args.map(paths.stored) }),
                ...(server.envNames.length === 0 ? {} : { envNames: [...server.envNames] }),
                ...(server.off === true ? { off: true } : {}),
              },
            ]),
          ),
        }),
  };
}

// --- checks ----------------------------------------------------------------

const refuse = (field: BotField | undefined, message: string): never => {
  throw new BotFieldError(field, message);
};

function sameName(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

interface Others {
  readonly id: string;
  readonly name: string;
  /** Its own folder, holding its memory and skills: no other bot's own folder may be it or lie inside it. */
  readonly ownFolder: string;
}

/** Every bot but `except`, from the lists and from the file. */
function othersOf(ctx: BotManageContext, state: FileState, except: string | undefined): Others[] {
  const found = new Map<string, Others>();
  for (const bot of state.bots) found.set(bot.id, { id: bot.id, name: bot.name, ownFolder: bot.ownFolder });
  for (const bot of ctx.bots.list()) found.set(bot.id, { id: bot.id, name: bot.name, ownFolder: bot.ownFolder });
  return [...found.values()].filter((bot) => bot.id !== except);
}

function checkName(raw: unknown, others: readonly Others[]): string {
  if (displayNameProblem(raw) !== undefined) return refuse("name", NAME_LINE);
  const name = String(raw).trim();
  // Names only: another bot's key is never in the way, since a new bot gets a key no bot has.
  const same = others.find((bot) => sameName(bot.name, name));
  if (same !== undefined) return refuse("name", `there is already a bot named "${same.name}"`);
  return name;
}

function checkAgent(ctx: BotManageContext, agent: unknown): string {
  if (typeof agent !== "string" || !ctx.agentNames.includes(agent)) {
    return refuse("agent", `this server does not run an agent named "${String(agent)}"`);
  }
  return agent;
}

function checkEffort(agent: string, effort: string): string {
  if (effort.trim().length === 0) return refuse("effort", "an effort is not empty");
  const known = agentCapabilities(agent).efforts;
  if (known.length === 0) return refuse("effort", `${agent} has no effort levels`);
  if (!known.includes(effort)) {
    return refuse("effort", `${agent} has no effort "${effort}"; it knows ${known.join(", ")}`);
  }
  return effort;
}

function checkAccess(agent: string, access: unknown): AccessLevel {
  if (!isBotAccess(access)) return refuse("access", `access is one of ${BOT_ACCESS_LEVELS.join(", ")}`);
  const carried = agentCapabilities(agent).access.filter(isBotAccess);
  if (!carried.includes(access)) {
    return refuse("access", `${agent} cannot carry the access level "${access}"; it carries ${carried.join(", ")}`);
  }
  return access;
}

function checkModel(model: unknown): string {
  if (typeof model !== "string" || model.trim().length === 0) return refuse("model", "a model is not empty");
  return model.trim();
}

function folderPath(ctx: BotManageContext, folder: string): string {
  if (folder.trim().length === 0) return refuse("folder", "a folder is not empty");
  return resolve(expandMemoryPath(folder, ctx.home, ctx.userHome ?? homedir()));
}

/**
 * Refuses an own folder that is another bot's own folder or lies inside one.
 * The shared folder every bot works in is no bot's own folder, so it is never
 * refused here: only where a bot keeps its memory and skills is checked.
 */
function checkFolderFree(ownFolder: string, others: readonly Others[]): void {
  const folder = resolve(ownFolder);
  for (const bot of others) {
    const other = resolve(bot.ownFolder);
    if (folder === other) refuse("folder", `bot "${bot.name}" uses this folder`);
    if (isInside(other, folder)) refuse("folder", `this folder is inside the folder of bot "${bot.name}"`);
  }
}

function makeFolder(folder: string): void {
  try {
    mkdirSync(folder, { recursive: true });
    if (!statSync(folder).isDirectory()) throw new Error("it is not a folder");
  } catch (error) {
    refuse("folder", `the folder "${folder}" cannot be made: ${messageOf(error)}`);
  }
}

/** The text of a skill folder's `SKILL.md`, never read through a link that leaves the folder; undefined when there is none. */
export function readSkillFile(folder: string): string | undefined {
  try {
    const real = realpathSync(folder);
    if (!statSync(real).isDirectory()) return undefined;
    const file = realpathSync(join(real, "SKILL.md"));
    if (!isInside(real, file) || !lstatSync(file).isFile()) return undefined;
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function checkSkillPaths(ctx: BotManageContext, given: unknown): string[] {
  if (!Array.isArray(given)) return refuse("skillPaths", "skills are a list of folders");
  const paths: string[] = [];
  for (const item of given) {
    if (typeof item !== "string" || item.trim().length === 0) return refuse("skillPaths", "a skill folder is not empty");
    const path = resolve(expandMemoryPath(item, ctx.home, ctx.userHome ?? homedir()));
    if (readSkillFile(path) === undefined) return refuse("skillPaths", `"${path}" has no SKILL.md`);
    if (!paths.includes(path)) paths.push(path);
  }
  return paths;
}

/** The servers a request gives, checked, with the secrets they will have; a null keeps the value stored for that name. */
function checkMcp(ctx: BotManageContext, bot: string, given: unknown): { readonly servers: BotMcpServer[]; readonly secrets: BotMcpSecrets } {
  let list: McpServerGiven[];
  try {
    list = checkMcpServers(given);
  } catch (error) {
    if (error instanceof McpSettingsError) return refuse("mcpServers", error.message);
    throw error;
  }
  // What cannot be read is not needed when every value is given again: the person can repair the file that way.
  let stored: BotMcpSecrets = {};
  let unreadable: string | undefined;
  try {
    stored = readMcpSecrets(ctx.home, bot);
  } catch (error) {
    if (!(error instanceof McpSecretsError)) throw error;
    unreadable = error.message;
  }
  const secrets: Record<string, Record<string, string>> = {};
  for (const server of list) {
    const row: Record<string, string> = {};
    for (const [name, value] of Object.entries(server.env ?? {})) {
      const kept = value ?? stored[server.name]?.[name];
      if (kept === undefined) {
        return refuse("mcpServers", unreadable ?? `server "${server.name}": ${name} has no value kept; give one`);
      }
      row[name] = kept;
    }
    secrets[server.name] = row;
  }
  return { servers: list.map(mcpServerOf), secrets };
}

/** The secrets a bot has now, for putting them back when a write fails. */
function secretsNow(ctx: BotManageContext, bot: string): BotMcpSecrets {
  try {
    return readMcpSecrets(ctx.home, bot);
  } catch {
    return {};
  }
}

// --- ids -------------------------------------------------------------------

/** The id a name gives: ASCII letters and digits kept (lower case), every run of the rest one `-`; empty when nothing is left. */
export function idFromName(name: string): string {
  return name
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function uniqueId(
  name: string,
  taken: (id: string) => boolean,
  random: () => string,
): string {
  const base = idFromName(name);
  if (base === "") {
    for (;;) {
      const id = `bot-${random()}`;
      if (!taken(id)) return id;
    }
  }
  if (!taken(base)) return base;
  for (let count = 2; ; count += 1) {
    const id = `${base}-${count}`;
    if (!taken(id)) return id;
  }
}

const randomPart = (): string => randomBytes(3).toString("hex");

/**
 * What the lists and the file each say of their bots, as one text. A file
 * change that leaves the two equal, as our own write does, changes nothing
 * when the watch reads it.
 */
export function botsSignature(bots: readonly (Bot | HomeBot)[]): string {
  return JSON.stringify(
    [...bots]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((bot) => ({
        id: bot.id,
        name: bot.name,
        folder: bot.folder,
        ownFolder: bot.ownFolder,
        agent: bot.agent,
        model: bot.model,
        effort: bot.effort,
        access: bot.access,
        keepRunsDays: bot.keepRunsDays,
        autoReview: bot.autoReview === true,
        dreaming: bot.dreaming === true,
        skillPaths: [...bot.skillPaths],
        mcpServers: bot.mcpServers ?? [],
      })),
  );
}

// --- make, change, remove --------------------------------------------------

/** Makes a bot: checks the request, makes its folders, writes the file, brings the bot into force, answers it. */
export function createBotInHome(ctx: BotManageContext, input: NewBot): Promise<Bot> {
  return serial(ctx.home, async () => {
    const state = await readFileState(ctx.home);
    const others = othersOf(ctx, state, undefined);
    const name = checkName(input.name, others);
    const agent = checkAgent(ctx, input.agent);
    const model = input.model === undefined ? undefined : checkModel(input.model);
    const effort = input.effort === undefined ? undefined : checkEffort(agent, input.effort);
    const access = checkAccess(agent, input.access ?? DEFAULT_BOT_ACCESS);
    const skillPaths = checkSkillPaths(ctx, input.skillPaths ?? [START_PROJECT_SKILL]);
    const taken = (id: string): boolean =>
      RESERVED_BOT_IDS.has(id) ||
      id in state.entries ||
      ctx.bots.find(id) !== undefined ||
      others.some((bot) => resolve(bot.ownFolder) === resolve(botFolder(ctx.home, id)));
    const id = uniqueId(name, taken, ctx.random ?? randomPart);
    const mcp = input.mcpServers === undefined ? undefined : checkMcp(ctx, id, input.mcpServers);
    // No folder, or the shared one: the bot works in the shared folder and keeps its memory in its own subfolder,
    // <home>/bots/<id> even when an earlier <home>/bot/<id> is there. It is made before the bot is applied, so
    // reading the entry back (which names no folder) finds it again.
    const places = botFolders(ctx.home, id, input.folder === undefined ? undefined : folderPath(ctx, input.folder), true);
    const folder = places.folder;
    checkFolderFree(places.ownFolder, others);
    makeFolder(folder);
    makeFolder(places.ownFolder);
    const made = ctx.bots.apply({
      id,
      name,
      agent,
      folder,
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      access,
      skillPaths,
      ...(mcp === undefined ? {} : { mcpServers: mcp.servers }),
    });
    const secretsBefore = mcp === undefined ? undefined : secretsNow(ctx, id);
    try {
      if (mcp !== undefined) await writeMcpSecrets(ctx.home, id, mcp.secrets);
      await writeFileState(ctx.home, state, { ...state.entries, [id]: entryOf(made, ctx.home) });
    } catch (error) {
      ctx.bots.remove(id);
      if (secretsBefore !== undefined) await writeMcpSecrets(ctx.home, id, secretsBefore).catch(() => undefined);
      throw error;
    }
    await ctx.effects.applied(made, undefined);
    return made;
  });
}

/** Changes a bot's settings; renaming changes neither its id nor its folders. */
export function changeBotInHome(ctx: BotManageContext, id: string, change: BotChange): Promise<Bot> {
  return serial(ctx.home, async () => {
    const before = ctx.bots.find(id);
    if (before === undefined) throw new BotNotFoundError(`there is no bot "${id}"`);
    const state = await readFileState(ctx.home);
    const others = othersOf(ctx, state, id);
    const name = change.name === undefined ? before.name : checkName(change.name, others);
    const agent = change.agent === undefined ? before.agent : checkAgent(ctx, change.agent);
    const agentChanged = agent !== before.agent;
    const model =
      change.model === undefined ? before.model : change.model === null ? undefined : checkModel(change.model);
    // What the bot already has is asked again only when the agent changed under it.
    const effort =
      change.effort === null
        ? undefined
        : change.effort !== undefined
          ? checkEffort(agent, change.effort)
          : before.effort !== undefined && agentChanged
            ? checkEffort(agent, before.effort)
            : before.effort;
    const access =
      change.access !== undefined
        ? checkAccess(agent, change.access)
        : agentChanged
          ? checkAccess(agent, before.access ?? DEFAULT_BOT_ACCESS)
          : before.access;
    const skillPaths = change.skillPaths === undefined ? before.skillPaths : checkSkillPaths(ctx, change.skillPaths);
    if (change.mcpServers !== undefined && change.addMcpServers !== undefined) {
      return refuse("mcpServers", "give all the servers or the ones to add, not both");
    }
    const servers = change.addMcpServers === undefined ? change.mcpServers : [...(before.mcpServers ?? []).map(givenOf), ...change.addMcpServers];
    const mcp = servers === undefined ? undefined : checkMcp(ctx, id, servers);
    let folder = before.folder;
    if (change.folder !== undefined) {
      const places = botFolders(ctx.home, id, folderPath(ctx, change.folder));
      folder = places.folder;
      if (folder !== resolve(before.folder)) {
        checkFolderFree(places.ownFolder, others);
        makeFolder(folder);
        makeFolder(places.ownFolder);
      }
    }
    const next = ctx.bots.apply({
      id,
      name,
      agent,
      folder,
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(access === undefined ? {} : { access }),
      ...(before.keepRunsDays === undefined ? {} : { keepRunsDays: before.keepRunsDays }),
      ...((change.autoReview ?? before.autoReview) === true ? { autoReview: true } : {}),
      ...((change.dreaming ?? before.dreaming) === true ? { dreaming: true } : {}),
      skillPaths,
      ...((mcp?.servers ?? before.mcpServers) === undefined ? {} : { mcpServers: mcp?.servers ?? before.mcpServers ?? [] }),
    });
    const secretsBefore = mcp === undefined ? undefined : secretsNow(ctx, id);
    try {
      if (mcp !== undefined) await writeMcpSecrets(ctx.home, id, mcp.secrets);
      await writeFileState(ctx.home, state, { ...state.entries, [id]: entryOf(next, ctx.home) });
    } catch (error) {
      ctx.bots.apply(before);
      if (secretsBefore !== undefined) await writeMcpSecrets(ctx.home, id, secretsBefore).catch(() => undefined);
      throw error;
    }
    await ctx.effects.applied(next, before);
    return next;
  });
}

/** The line that says why a bot stays: it has a task that has not ended. */
export function keptLine(bot: string): string {
  return `bot "${bot}" has a task that has not ended`;
}

/**
 * Takes a bot out of the lists and stops its running reply, unless it has a
 * task that has not ended. Answers the line that says why it stayed, or
 * undefined when it is gone. Its own folder and its chat stay.
 */
export async function takeBotOut(
  bots: { remove(id: string): void },
  effects: BotEffects,
  id: string,
): Promise<string | undefined> {
  if (effects.unended(id) > 0) return keptLine(id);
  bots.remove(id);
  await effects.removed(id);
  return undefined;
}

/** Removes a bot from `bots.json` and the lists, and stops its running reply. */
export function removeBotFromHome(ctx: BotManageContext, id: string): Promise<Bot> {
  return serial(ctx.home, async () => {
    const bot = ctx.bots.find(id);
    if (bot === undefined) throw new BotNotFoundError(`there is no bot "${id}"`);
    const state = await readFileState(ctx.home);
    // The check and the removal from the lists follow each other with nothing awaited between,
    // so a task opened meanwhile either was seen or finds no bot. Then the file is written; when
    // that fails the bot comes back, so the file and the lists are never left apart.
    if (ctx.effects.unended(id) > 0) throw new BotFieldError(undefined, `${keptLine(bot.name)}, so it stays`);
    ctx.bots.remove(id);
    try {
      const rest = Object.fromEntries(Object.entries(state.entries).filter(([key]) => key !== id));
      await writeFileState(ctx.home, state, rest);
    } catch (error) {
      ctx.bots.apply(bot);
      throw error;
    }
    // Its secrets go with it; a failure here leaves a value nobody reads.
    await writeMcpSecrets(ctx.home, id, {}).catch(() => undefined);
    await ctx.effects.removed(id);
    return bot;
  });
}

// --- what a form needs -----------------------------------------------------

/** One agent a form offers. */
export interface AgentOption {
  readonly name: string;
  readonly access: readonly AccessLevel[];
  readonly efforts: readonly string[];
  /** False when the agent cannot take skills, so a form says its skills do nothing. */
  readonly skills: boolean;
  readonly models: readonly string[];
  /** The same models in the same order, each with the display name its agent gave when it gave one. */
  readonly modelOptions?: readonly ModelOption[];
  /** A model's name may be typed (see `AgentChoices`); an agent with no model at all takes a typed name as well. */
  readonly typed: boolean;
}

/** One skill in the person's skills folder. */
export interface SkillOption {
  readonly name: string;
  readonly description: string;
  readonly path: string;
  /** True for a skill the form of a new bot starts with ticked. */
  readonly newBots?: boolean;
}

/** What a form needs to make or change a bot. */
export interface BotOptions {
  readonly agents: readonly AgentOption[];
  /** The shared folder a new bot works in when the form names none; its own folder is made in it, as `<folder>/<id>`. */
  readonly folder: string;
  readonly skills: readonly SkillOption[];
}

function frontMatter(text: string): Record<string, string> {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const found: Record<string, string> = {};
  if (lines[0]?.trim() !== "---") return found;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "---") break;
    const match = /^(name|description):\s*(.*)$/.exec(line);
    if (match === null) continue;
    const key = match[1] ?? "";
    let value = (match[2] ?? "").trim();
    if (/^[>|][+-]?$/.test(value)) {
      value = "";
      for (let next = index + 1; next < lines.length; next += 1) {
        const following = lines[next] ?? "";
        if (following.trim().length === 0) continue;
        if (!/^\s/.test(following)) break;
        value = following.trim();
        break;
      }
    }
    found[key] = value.replace(/^(["'])(.*)\1$/, "$2");
  }
  return found;
}

/** The skills in a folder: each subfolder with a `SKILL.md`, none of them read through a link that leaves the folder. */
export function listSkills(root: string): SkillOption[] {
  let rootReal: string;
  let names: string[];
  try {
    rootReal = realpathSync(root);
    names = readdirSync(rootReal).sort();
  } catch {
    return [];
  }
  const skills: SkillOption[] = [];
  for (const entry of names) {
    if (entry.startsWith(".")) continue;
    let real: string;
    try {
      real = realpathSync(join(rootReal, entry));
    } catch {
      continue;
    }
    if (!isInside(rootReal, real)) continue;
    const skill = skillOption(real, join(root, entry));
    if (skill !== undefined) skills.push(skill);
  }
  return skills;
}

/** The skill in `folder` as a form lists it, by the path `path`; undefined when the folder holds none. */
function skillOption(folder: string, path: string): SkillOption | undefined {
  const text = readSkillFile(folder);
  if (text === undefined) return undefined;
  const head = frontMatter(text);
  const first = (head["description"] ?? "").split("\n")[0]?.trim() ?? "";
  return { name: head["name"] !== undefined && head["name"].length > 0 ? head["name"] : basename(path), description: first, path };
}

/** The shipped skill, then the person's own. */
function offeredSkills(userHome: string): SkillOption[] {
  const shipped = skillOption(START_PROJECT_SKILL, START_PROJECT_SKILL);
  const own = listSkills(join(userHome, SKILLS_FOLDER));
  return shipped === undefined ? own : [{ ...shipped, newBots: true }, ...own];
}

/** What one agent carries and what a model may be chosen from. */
export interface AgentChoices {
  readonly access: readonly AccessLevel[];
  readonly efforts: readonly string[];
  /** The models the agent itself says it has, then its settings' model and the one a bot of it has; none twice. */
  readonly models: readonly string[];
  /** The same models in the same order, each with the display name the agent gave when it gave one. */
  readonly modelOptions: readonly ModelOption[];
  /** A model's name may be typed: the agent has no way to list its models, its program did not answer, or there is no model to name yet. */
  readonly typed: boolean;
}

/** What can be chosen on an agent: the levels and efforts it carries, and its models. */
export function agentChoices(
  agent: string,
  settings: AgentsSettings,
  own?: string | undefined,
  catalog: ModelCatalog = NO_MODEL_CATALOG,
): AgentChoices {
  const carries = agentCapabilities(agent);
  const answer = catalog.read(agent);
  const said = answer.kind === "listed" ? answer.models : [];
  const options: ModelOption[] = [...said];
  const seen = new Set(options.map((model) => model.value));
  for (const model of [settings.agents[agent]?.model, own]) {
    if (model === undefined || seen.has(model)) continue;
    const named = modelOptionOf(answer, model);
    options.push(named ?? { value: model });
    seen.add(model);
  }
  const models = modelValues(options);
  return {
    access: carries.access.filter(isBotAccess),
    efforts: [...carries.efforts],
    models,
    modelOptions: options,
    typed: answer.kind === "none" || models.length === 0,
  };
}

/** What a form needs: the agents with what each carries, the default folder and the skills. Starts no agent. */
export function botOptions(input: {
  readonly home: string;
  readonly agentNames: readonly string[];
  readonly settings: AgentsSettings;
  readonly userHome?: string | undefined;
  /** What the agents say of their models; without it they have no list of their own. */
  readonly models?: ModelCatalog | undefined;
}): BotOptions {
  return {
    agents: input.agentNames.map((name) => {
      const choices = agentChoices(name, input.settings, undefined, input.models);
      return { name, ...choices, skills: agentCapabilities(name).skills };
    }),
    folder: botsFolder(input.home),
    skills: offeredSkills(input.userHome ?? homedir()),
  };
}
