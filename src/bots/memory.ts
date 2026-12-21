/**
 * A bot's memory: plain Markdown files in the bot's own folder (`Bot.ownFolder`,
 * not the shared folder it works in), loaded in layers
 * (ADR 0002 D12). A session starts with one snapshot holding the person's
 * profile, the bot's own text and its main memory, each cut at a size cap,
 * plus one line per topic file. A topic's whole text is loaded only when a
 * message names it or the agent asks for it; past chats are reached through
 * search, never loaded by themselves.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isMissingFile } from "../platform/support.ts";
import { BotError, MemoryError } from "./errors.ts";
import { splitMarkdown, titleFromName, titleOf } from "./search/frontmatter.ts";

/** The memory directory inside a bot's own folder. */
export const MEMORY_DIR = "memory";

/** The person's profile, loaded at the start of every session. */
export const PROFILE_FILE = "profile.md";
/** The bot's own text (its standing instructions), loaded at the start of every session. */
export const BOT_TEXT_FILE = "instructions.md";
/** The bot's main memory index, loaded at the start of every session. */
export const MAIN_MEMORY_FILE = "index.md";
/** The directory holding topic files, indexed one line each. */
export const TOPICS_DIR = "topics";
/** The append-only daily log directory. */
export const LOG_DIR = "log";

/** Size cap for the person's profile, in Unicode characters. */
export const MEMORY_PROFILE_MAX = 4_000;
/** Size cap for the bot's own text, in Unicode characters. */
export const MEMORY_BOT_TEXT_MAX = 8_000;
/** Size cap for the main memory, in Unicode characters. */
export const MEMORY_MAIN_MAX = 8_000;
/** Old name for the main memory cap, kept for the copied search tests. */
export const MEMORY_INDEX_MAX = MEMORY_MAIN_MAX;

/** What a new `profile.md` holds: nothing of the person's yet. */
export const PROFILE_TEMPLATE = "# Profile\n\nWhat you know about the person.\n";
/** What a new `instructions.md` holds: nothing of the person's yet. */
export const INSTRUCTIONS_TEMPLATE =
  "# Instructions\n\nA person's long-standing instructions to this bot.\n";
/** What a new main memory `index.md` holds: one line per entry. */
export const MAIN_MEMORY_TEMPLATE =
  "# Memory index\n\nOne line per entry. Keep it short: the detail belongs in a topic note.\n";

/** A bot's own folder as the memory functions need it: the folder that holds its memory, and an optional name. */
export type BotFolder =
  | string
  | {
      readonly id?: string | undefined;
      readonly name?: string | undefined;
      /** The bot's own folder (`Bot.ownFolder`), not the folder it works in. */
      readonly ownFolder: string;
    };

/** A path as memory reads it: `~`, an absolute path, or one under the operad home. */
export function expandMemoryPath(path: string, home: string, userHome: string = homedir()): string {
  if (path === "~") return userHome;
  if (path.startsWith("~/")) return join(userHome, path.slice(2));
  return isAbsolute(path) ? resolve(path) : resolve(home, path);
}

/** The shared knowledge base directory, `wiki` under the home unless the settings name another. */
export function knowledgeBaseDirectory(
  home: string,
  settings: Readonly<Record<string, unknown>> = {},
  userHome: string = homedir(),
): string {
  const written = settings["wikiDir"];
  const path = typeof written === "string" && written.length > 0 ? written : join(home, "wiki");
  return expandMemoryPath(path, home, userHome);
}

/** Old name for the shared knowledge base directory. */
export const wikiDirectory = knowledgeBaseDirectory;

/** The memory directory of a bot's own folder. */
export function memoryDirectory(folder: string): string {
  return join(folder, MEMORY_DIR);
}

/** The topic directory of a bot's own folder. */
export function topicsDirectory(folder: string): string {
  return join(memoryDirectory(folder), TOPICS_DIR);
}

/** The skills directory of a bot's own folder. */
export function skillsDirectory(folder: string): string {
  return join(folder, "skills");
}

/** The three capped layers, made when missing; nothing is overwritten. */
export function ensureMemoryLayout(memoryDir: string): void {
  mkdirSync(join(memoryDir, LOG_DIR), { recursive: true });
  mkdirSync(join(memoryDir, TOPICS_DIR), { recursive: true });
  const files: readonly (readonly [string, string])[] = [
    [join(memoryDir, PROFILE_FILE), PROFILE_TEMPLATE],
    [join(memoryDir, BOT_TEXT_FILE), INSTRUCTIONS_TEMPLATE],
    [join(memoryDir, MAIN_MEMORY_FILE), MAIN_MEMORY_TEMPLATE],
  ];
  for (const [path, template] of files) {
    if (!existsSync(path)) writeFileSync(path, template);
  }
}

/** The bot's own folder a `BotFolder` argument names. */
export function folderOf(bot: BotFolder): string {
  return resolve(typeof bot === "string" ? bot : bot.ownFolder);
}

function botNameOf(bot: BotFolder): string {
  if (typeof bot !== "string") return bot.name ?? bot.id ?? basename(resolve(bot.ownFolder));
  return basename(resolve(bot));
}

/** A layer of the session snapshot, cut at its cap. */
export interface MemoryLayer {
  readonly id: "profile" | "botText" | "mainMemory";
  readonly file: string;
  readonly path: string;
  readonly text: string;
  readonly maxChars: number;
  readonly originalChars: number;
  readonly cut: boolean;
}

/** One topic file, as the snapshot's index lists it. */
export interface TopicEntry {
  /** The topic's name: its file name without `.md`. */
  readonly name: string;
  /** The topic's title from frontmatter, heading or name. */
  readonly title: string;
  /** A one-line summary from frontmatter, else the first body line. */
  readonly summary: string;
  /** The path relative to the memory directory, with `/` separators. */
  readonly path: string;
  /** The absolute path of the topic file. */
  readonly file: string;
  /** The one line that stands for the topic in the index. */
  readonly line: string;
}

/** A topic with its whole text, loaded on demand. */
export interface LoadedTopic extends TopicEntry {
  readonly text: string;
}

/** One session's snapshot of a bot's memory. */
export interface MemorySnapshot {
  readonly bot: string;
  readonly folder: string;
  readonly takenAt: number;
  readonly profile: MemoryLayer;
  readonly botText: MemoryLayer;
  readonly mainMemory: MemoryLayer;
  readonly layers: readonly MemoryLayer[];
  readonly topics: readonly TopicEntry[];
  /** The topic index as lines, one per topic. */
  readonly topicIndex: string;
  /** The whole snapshot ready to put into a new session's prompt. */
  readonly prompt: string;
}

export interface SnapshotOptions {
  /** The clock the snapshot's time comes from. Defaults to `Date.now`. */
  readonly clock?: (() => number) | undefined;
  /** Override one or more layer caps, in Unicode characters. */
  readonly maxChars?:
    | Partial<Record<"profile" | "botText" | "mainMemory", number>>
    | undefined;
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return "";
    throw new MemoryError(
      `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function charactersOf(text: string): readonly string[] {
  return [...text];
}

/** Cuts `text` to at most `max` Unicode characters and says which file was cut. */
export function cutLayerText(
  text: string,
  max: number,
  label: string,
): { readonly text: string; readonly originalChars: number; readonly cut: boolean } {
  if (!Number.isInteger(max) || max < 1) {
    throw new MemoryError("a memory size cap must be a positive integer");
  }
  const chars = charactersOf(text);
  if (chars.length <= max) return { text, originalChars: chars.length, cut: false };
  const marker = `\n[${label} was cut at ${max} characters.]\n`;
  const markerChars = charactersOf(marker);
  if (markerChars.length >= max) {
    return { text: chars.slice(0, max).join(""), originalChars: chars.length, cut: true };
  }
  const room = max - markerChars.length;
  return {
    text: `${chars.slice(0, room).join("")}${marker}`,
    originalChars: chars.length,
    cut: true,
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** The frontmatter description or summary of a topic, else its first body line. */
function topicSummary(
  fields: Readonly<Record<string, readonly string[]>>,
  body: string,
): string {
  for (const key of ["description", "summary"]) {
    const value = fields[key]?.[0];
    if (value !== undefined && value.trim().length > 0) return oneLine(value);
  }
  for (const line of body.split(/\r?\n/u)) {
    const clean = line.replace(/^#+\s*/u, "").trim();
    if (clean.length > 0) return oneLine(clean);
  }
  return "";
}

function markdownFilesUnder(
  directory: string,
  prefix = "",
): { readonly absolute: string; readonly relative: string }[] {
  try {
    if (!lstatSync(directory).isDirectory()) return [];
  } catch {
    return [];
  }
  const found: { readonly absolute: string; readonly relative: string }[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const absolute = join(directory, entry.name);
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...markdownFilesUnder(absolute, rel));
      continue;
    }
    if (entry.isFile() && /\.(?:md|markdown)$/iu.test(entry.name)) {
      found.push({ absolute, relative: rel });
    }
  }
  return found;
}

/** Reads one topic file and its one-line index entry. */
function topicFromFile(file: string, relativePath: string): LoadedTopic {
  const raw = readText(file);
  const { fields, body } = splitMarkdown(raw);
  const name = basename(file).replace(/\.(?:md|markdown)$/iu, "");
  const title = titleOf(fields, body, titleFromName(basename(file)));
  const summary = topicSummary(fields, body);
  const path = `${TOPICS_DIR}/${relativePath}`.split(sep).join("/");
  const line =
    summary.length > 0 ? `- [${title}](${path}) — ${summary}` : `- [${title}](${path})`;
  return { name, title, summary, path, file, line, text: body };
}

/** Every topic file under `memory/topics`, sorted by path, one line each. */
export function listTopics(bot: BotFolder): readonly LoadedTopic[] {
  const memoryDir = memoryDirectory(folderOf(bot));
  return markdownFilesUnder(join(memoryDir, TOPICS_DIR)).map(({ absolute, relative }) =>
    topicFromFile(absolute, relative),
  );
}

/** The topic index lines, one per topic file. */
export function topicIndexLines(bot: BotFolder): readonly string[] {
  return listTopics(bot).map((topic) => topic.line);
}

/** One capped memory layer read from its file. */
function readLayer(
  folder: string,
  id: MemoryLayer["id"],
  file: string,
  maxChars: number,
): MemoryLayer {
  const path = join(memoryDirectory(folder), file);
  const raw = readText(path);
  const cut = cutLayerText(raw, maxChars, `${MEMORY_DIR}/${file}`);
  return {
    id,
    file,
    path,
    text: cut.text,
    maxChars,
    originalChars: cut.originalChars,
    cut: cut.cut,
  };
}

/** Formats the snapshot as prompt text ready for a new session. */
export function snapshotPrompt(snapshot: Omit<MemorySnapshot, "prompt">): string {
  const lines: string[] = [
    "[Memory snapshot]",
    `Bot: ${snapshot.bot}`,
    "",
    `## Person's profile (${MEMORY_DIR}/${PROFILE_FILE})`,
    snapshot.profile.text.trim().length > 0 ? snapshot.profile.text.trimEnd() : "(empty)",
    "",
    `## Bot's own text (${MEMORY_DIR}/${BOT_TEXT_FILE})`,
    snapshot.botText.text.trim().length > 0 ? snapshot.botText.text.trimEnd() : "(empty)",
    "",
    `## Main memory (${MEMORY_DIR}/${MAIN_MEMORY_FILE})`,
    snapshot.mainMemory.text.trim().length > 0 ? snapshot.mainMemory.text.trimEnd() : "(empty)",
    "",
    "## Topic index (one line each)",
    snapshot.topics.length === 0
      ? "(no topics)"
      : snapshot.topics.map((topic) => topic.line).join("\n"),
  ];
  return lines.join("\n");
}

/**
 * Takes one snapshot of a bot's memory at the start of a session: the profile,
 * the bot's own text and the main memory, each cut at its cap, plus one line
 * per topic file. No topic body is included.
 */
export function loadMemorySnapshot(bot: BotFolder, options: SnapshotOptions = {}): MemorySnapshot {
  const folder = folderOf(bot);
  const name = botNameOf(bot);
  const caps = {
    profile: options.maxChars?.profile ?? MEMORY_PROFILE_MAX,
    botText: options.maxChars?.botText ?? MEMORY_BOT_TEXT_MAX,
    mainMemory: options.maxChars?.mainMemory ?? MEMORY_MAIN_MAX,
  };
  const profile = readLayer(folder, "profile", PROFILE_FILE, caps.profile);
  const botText = readLayer(folder, "botText", BOT_TEXT_FILE, caps.botText);
  const mainMemory = readLayer(folder, "mainMemory", MAIN_MEMORY_FILE, caps.mainMemory);
  const loaded = listTopics(bot);
  const topics = loaded.map(({ text: _text, ...entry }) => entry);
  const base = {
    bot: name,
    folder,
    takenAt: (options.clock ?? Date.now)(),
    profile,
    botText,
    mainMemory,
    layers: [profile, botText, mainMemory] as const,
    topics,
    topicIndex: topics.map((topic) => topic.line).join("\n"),
  };
  return { ...base, prompt: snapshotPrompt(base) };
}

/** Alias for a new session's snapshot. */
export const sessionSnapshot = loadMemorySnapshot;

function wordCharacter(character: string | undefined): boolean {
  return (
    character !== undefined &&
    /[\p{L}\p{N}]/u.test(character) &&
    !/\p{Script=Han}/u.test(character)
  );
}

function mentions(text: string, candidate: string): boolean {
  const needle = candidate.normalize("NFKC").toLowerCase().trim();
  if (needle.length < 2) return false;
  const haystack = text.normalize("NFKC").toLowerCase();
  if (/\p{Script=Han}/u.test(needle)) return haystack.includes(needle);
  let at = haystack.indexOf(needle);
  while (at >= 0) {
    const before = [...haystack.slice(0, at)].at(-1);
    const after = [...haystack.slice(at + needle.length)].at(0);
    if (!wordCharacter(before) && !wordCharacter(after)) return true;
    at = haystack.indexOf(needle, at + needle.length);
  }
  return false;
}

function readTopicHeaderName(file: string): string | undefined {
  const { fields } = splitMarkdown(readText(file));
  return fields["name"]?.[0];
}

/** Whether a topic is named by a message: its name or title appears as a word. */
export function topicNamedInText(topic: TopicEntry, text: string): boolean {
  const candidates = [topic.name, topic.title];
  const frontmatterName = readTopicHeaderName(topic.file);
  if (frontmatterName !== undefined) candidates.push(frontmatterName);
  return candidates.some((candidate) => mentions(text, candidate));
}

/** The topics a message names, with their whole text. */
export function topicsNamedInMessage(bot: BotFolder, message: string): readonly LoadedTopic[] {
  if (message.trim().length === 0) return [];
  return listTopics(bot).filter((topic) => topicNamedInText(topic, message));
}

/**
 * Reads a topic's whole text when the agent asks for it, by name, title or
 * path from the memory directory. A missing or unsafe name is refused.
 */
export function readTopic(bot: BotFolder, name: string): LoadedTopic {
  const wanted = name.trim().normalize("NFKC").toLowerCase();
  if (wanted.length === 0) throw new MemoryError("a topic needs a name");
  if (wanted.includes("..") || wanted.startsWith("/") || wanted.includes("\\")) {
    throw new MemoryError(`topic "${name}" is not a topic name`);
  }
  const clean = wanted.replace(/^topics\//u, "").replace(/\.(?:md|markdown)$/iu, "");
  const topics = listTopics(bot);
  const found = topics.find((topic) => {
    const rel = topic.path
      .slice(`${TOPICS_DIR}/`.length)
      .replace(/\.(?:md|markdown)$/iu, "")
      .toLowerCase();
    return (
      topic.name.normalize("NFKC").toLowerCase() === clean ||
      topic.title.normalize("NFKC").toLowerCase() === clean ||
      rel === clean
    );
  });
  if (found === undefined) throw new MemoryError(`there is no topic "${name}"`);
  return found;
}

/** Formats loaded topics as prompt blocks. */
export function topicsPrompt(topics: readonly LoadedTopic[]): string {
  return topics
    .map((topic) => `[${MEMORY_DIR}/${topic.path}]\n${topic.text.trimEnd()}`)
    .join("\n\n");
}

/** The memory prefix of a new session: snapshot and the topics the message names. */
export function sessionMemoryPrefix(
  bot: BotFolder,
  message: string = "",
  options: SnapshotOptions = {},
): string {
  const snapshot = loadMemorySnapshot(bot, options);
  const named = topicsNamedInMessage(bot, message);
  const parts = [snapshot.prompt];
  if (named.length > 0) parts.push(topicsPrompt(named));
  return parts.join("\n\n");
}

/** The full prompt for a new session: snapshot, named topics, then the message. */
export function sessionMemoryPrompt(
  bot: BotFolder,
  message: string = "",
  options: SnapshotOptions = {},
): string {
  const parts = [sessionMemoryPrefix(bot, message, options)];
  if (message.trim().length > 0) parts.push(`[Message]\n${message}`);
  return parts.join("\n\n");
}

/** Why the memory of a bot's own folder cannot be read, or undefined when the three layers are readable. */
export function memoryReadProblem(bot: BotFolder): string | undefined {
  const folder = folderOf(bot);
  const memoryDir = memoryDirectory(folder);
  try {
    if (!statSync(memoryDir).isDirectory()) return `${memoryDir} is not a folder`;
  } catch {
    return `${memoryDir} is missing`;
  }
  for (const file of [PROFILE_FILE, BOT_TEXT_FILE, MAIN_MEMORY_FILE]) {
    const path = join(memoryDir, file);
    try {
      const info = statSync(path);
      if (!info.isFile()) return `${path} is not a file`;
      readFileSync(path, "utf8");
    } catch {
      return `${path} cannot be read`;
    }
  }
  return undefined;
}

function relativeInside(root: string, path: string): string | undefined {
  const rel = relative(root, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return rel.split(sep).join("/");
}

/**
 * The real path of a path: symbolic links followed as far as the path exists,
 * and the part that does not exist yet appended as written.
 */
function realPathOf(path: string): string {
  const missing: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(current), ...[...missing].reverse());
    } catch (error) {
      if (!isMissingFile(error)) throw new BotError(`path "${path}" cannot be resolved`);
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      missing.push(basename(current));
      current = parent;
    }
  }
}

function isSymbolicLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * A safe path inside a directory, refusing traversal, an absolute path and a
 * symbolic link that leads out: the path's real place must stay inside the
 * directory's, and the directory's real place inside `within` (the bot's own
 * folder when the directory is not the folder itself). The file itself may not be a link.
 */
export function safeChildPath(root: string, relativePath: string, within: string = root): string {
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    throw new BotError("a path inside the bot folder must not be empty");
  }
  if (isAbsolute(relativePath) || relativePath.includes("\0")) {
    throw new BotError(`path "${relativePath}" must be relative to the bot folder`);
  }
  const parts = relativePath.split(/[\\/]+/u);
  if (parts.some((part) => part === "..")) {
    throw new BotError(`path "${relativePath}" leaves the bot folder`);
  }
  const full = resolve(root, relativePath);
  const rel = relativeInside(root, full);
  if (rel === undefined) throw new BotError(`path "${relativePath}" leaves the bot folder`);
  const realRoot = realPathOf(root);
  const realWithin = realPathOf(within);
  if (realRoot !== realWithin && relativeInside(realWithin, realRoot) === undefined) {
    throw new BotError(`path "${relativePath}" leaves the bot folder: its folder is a symbolic link that leads out`);
  }
  if (relativeInside(realRoot, realPathOf(full)) === undefined) {
    throw new BotError(`path "${relativePath}" leaves the bot folder through a symbolic link`);
  }
  if (isSymbolicLink(full)) throw new BotError(`path "${relativePath}" is a symbolic link`);
  return full;
}
