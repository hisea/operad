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

/** Where dormant topics sleep, inside the memory directory: not indexed, never loaded by themselves, still searched. */
export const DORMANT_DIR = ".dormant";

/** The size caps of the layers, in UTF-8 bytes (`memoryCaps` in the bots settings). */
export interface MemoryCaps {
  /** The person's profile (L0), shared by every bot. */
  readonly profile: number;
  /** The bot's own text (L0). */
  readonly botText: number;
  /** The bot's main memory (L0). */
  readonly mainMemory: number;
  /** The topic index (L1). */
  readonly topicIndex: number;
  /** One topic's whole text (L2). */
  readonly topic: number;
}

/** Wanda's sizes: profile 8 KiB, bot text 32 KiB, main memory 16 KiB, index 2 KiB, a topic 16 KiB. */
export const DEFAULT_MEMORY_CAPS: MemoryCaps = {
  profile: 8 * 1024,
  botText: 32 * 1024,
  mainMemory: 16 * 1024,
  topicIndex: 2 * 1024,
  topic: 16 * 1024,
};

/** The most topics the index lists, the newest first. */
export const TOPIC_INDEX_MOST = 32;

/** The caps in force: the defaults, with what the settings give over them. */
export function memoryCaps(given?: Partial<MemoryCaps> | undefined): MemoryCaps {
  return { ...DEFAULT_MEMORY_CAPS, ...given };
}

/** The person's profile, shared by every bot and read-only to them: `<home>/profile.md`. */
export function sharedProfilePath(home: string): string {
  return join(home, PROFILE_FILE);
}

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

/**
 * The bot's own capped layers, made when missing; nothing is overwritten. The
 * person's profile is not here: it is shared (`ensureSharedProfile`).
 */
export function ensureMemoryLayout(memoryDir: string): void {
  mkdirSync(join(memoryDir, LOG_DIR), { recursive: true });
  mkdirSync(join(memoryDir, TOPICS_DIR), { recursive: true });
  const files: readonly (readonly [string, string])[] = [
    [join(memoryDir, BOT_TEXT_FILE), INSTRUCTIONS_TEMPLATE],
    [join(memoryDir, MAIN_MEMORY_FILE), MAIN_MEMORY_TEMPLATE],
  ];
  for (const [path, template] of files) {
    if (!existsSync(path)) writeFileSync(path, template);
  }
}

/**
 * The person's profile in the home, made when missing. A home laid out before
 * the profile was shared keeps it in each bot's own `memory/profile.md`
 * (`earlier`, in order): the first of those that holds more than the template
 * becomes the shared profile, copied, never moved. A shared profile the person
 * wrote is never overwritten; one that is still the template is replaced by
 * such an earlier profile, so the order bots are saved in does not matter.
 */
export function ensureSharedProfile(home: string, earlier: readonly string[] = []): void {
  const path = sharedProfilePath(home);
  const now = existsSync(path) ? readText(path) : undefined;
  if (now !== undefined && now !== PROFILE_TEMPLATE) return;
  const written = earlier.map((file) => readText(file)).find((text) => text.trim().length > 0 && text !== PROFILE_TEMPLATE);
  if (written === undefined && now !== undefined) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, written ?? PROFILE_TEMPLATE);
}

/**
 * Where a home laid out before the profile was shared may keep the person's
 * profile: `memory/profile.md` in each folder under `<home>/bots` and the old
 * `<home>/bot`, and in each own folder given, sorted, each once.
 */
export function earlierProfiles(home: string, ownFolders: readonly string[] = []): readonly string[] {
  const found = new Set<string>();
  for (const root of [join(home, "bots"), join(home, "bot")]) {
    let entries: string[] = [];
    try {
      entries = readdirSync(root).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      // Under the old `<home>/bot`, `memory` is the old single bot's own memory folder, not a bot.
      if (root === join(home, "bot") && entry === MEMORY_DIR) continue;
      if (!entry.startsWith(".")) found.add(join(root, entry, MEMORY_DIR, PROFILE_FILE));
    }
  }
  // The earlier operad's single bot kept its memory in `<home>/bot/memory`.
  found.add(join(home, "bot", MEMORY_DIR, PROFILE_FILE));
  for (const folder of ownFolders) found.add(join(resolve(folder), MEMORY_DIR, PROFILE_FILE));
  return [...found].filter((file) => {
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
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
  /** The file as the snapshot names it: `profile.md` for the shared profile, `memory/<file>` for the bot's own. */
  readonly file: string;
  readonly path: string;
  readonly text: string;
  /** The cap, in UTF-8 bytes. */
  readonly maxBytes: number;
  /** The size of the whole file, in UTF-8 bytes. */
  readonly originalBytes: number;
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
  /** When the file was last changed, in epoch milliseconds. */
  readonly modifiedAt: number;
  /** The one line that stands for the topic in the index. */
  readonly line: string;
}

/** A topic with its whole text, loaded on demand and cut at the topic cap. */
export interface LoadedTopic extends TopicEntry {
  readonly text: string;
  /** Whether the text was cut at the topic cap. */
  readonly cut: boolean;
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
  /** The topics the index lists: at most `TOPIC_INDEX_MOST`, the newest first, within the index cap. */
  readonly topics: readonly TopicEntry[];
  /** How many topics the index leaves out, for its count or its cap. */
  readonly topicsLeftOut: number;
  /** The topic index as lines, one per topic, and the cut line when topics were left out. */
  readonly topicIndex: string;
  /** The whole snapshot ready to put into a new session's prompt. */
  readonly prompt: string;
}

export interface SnapshotOptions {
  /** The clock the snapshot's time comes from. Defaults to `Date.now`. */
  readonly clock?: (() => number) | undefined;
  /** The layer caps, in UTF-8 bytes, over the defaults (`DEFAULT_MEMORY_CAPS`). */
  readonly caps?: Partial<MemoryCaps> | undefined;
  /**
   * The operad home, whose `profile.md` is the person's profile. Without it,
   * or while that file is missing, the profile is the bot's own
   * `memory/profile.md`, where a home laid out before the profile was shared keeps it.
   */
  readonly home?: string | undefined;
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

const encoder = new TextEncoder();

function bytesOf(text: string): number {
  return encoder.encode(text).byteLength;
}

/** The longest start of `text` that fits in `max` UTF-8 bytes, never splitting a character. */
function startWithin(text: string, max: number): string {
  let used = 0;
  let end = 0;
  for (const character of text) {
    const size = bytesOf(character);
    if (used + size > max) break;
    used += size;
    end += character.length;
  }
  return text.slice(0, end);
}

/** The one line that says a file was cut at its cap. */
export function cutLine(label: string, maxBytes: number): string {
  return `[${label} was cut at ${maxBytes} bytes.]`;
}

/** The one line that ends a topic index that left topics out. */
export function indexCutLine(leftOut: number): string {
  return `[The topic index was cut: ${leftOut} more ${leftOut === 1 ? "topic is" : "topics are"} not listed.]`;
}

function checkCap(max: number): void {
  if (!Number.isInteger(max) || max < 1) {
    throw new MemoryError("a memory size cap must be a positive integer");
  }
}

/**
 * Cuts `text` to at most `max` UTF-8 bytes; a cut text ends with one line that
 * says which file was cut and at what size, and the line counts in the cap.
 */
export function cutLayerText(
  text: string,
  max: number,
  label: string,
): { readonly text: string; readonly originalBytes: number; readonly cut: boolean } {
  checkCap(max);
  const originalBytes = bytesOf(text);
  if (originalBytes <= max) return { text, originalBytes, cut: false };
  const marker = cutMarker(label, max);
  return { text: `${startWithin(text, max - bytesOf(marker))}${marker}`, originalBytes, cut: true };
}

/** The shortest line that says a text was cut, without the file's name. */
export function shortCutLine(maxBytes: number): string {
  return `[cut at ${maxBytes} bytes.]`;
}

/**
 * The cut line a text over `max` bytes ends with, room always kept for it:
 * the line that names the file while it takes at most half the cap, else the
 * short one. A cap with no room even for the short one is refused.
 */
function cutMarker(label: string, max: number): string {
  const named = `\n${cutLine(label, max)}\n`;
  if (bytesOf(named) * 2 <= max) return named;
  const short = `\n${shortCutLine(max)}\n`;
  if (bytesOf(short) <= max) return short;
  throw new MemoryError(`a memory size cap of ${max} bytes leaves no room for the line that says the text was cut`);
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

/** Every Markdown file (`.md`, `.markdown`) under a folder, its subfolders too, by name; hidden entries are skipped. */
export function markdownFilesUnder(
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

function modifiedAt(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/** Reads one topic file and its one-line index entry; its text is cut at `maxBytes`. */
function topicFromFile(file: string, relativePath: string, maxBytes: number): LoadedTopic {
  const raw = readText(file);
  const { fields, body } = splitMarkdown(raw);
  const name = basename(file).replace(/\.(?:md|markdown)$/iu, "");
  const title = titleOf(fields, body, titleFromName(basename(file)));
  const summary = topicSummary(fields, body);
  const path = `${TOPICS_DIR}/${relativePath}`.split(sep).join("/");
  const line =
    summary.length > 0 ? `- [${title}](${path}) — ${summary}` : `- [${title}](${path})`;
  const cut = cutLayerText(body, maxBytes, `${MEMORY_DIR}/${path}`);
  return { name, title, summary, path, file, modifiedAt: modifiedAt(file), line, text: cut.text, cut: cut.cut };
}

/**
 * Every topic file under `memory/topics`, the most recently changed first (by
 * the file's modification time, then by path). A dormant topic, in
 * `memory/.dormant`, is never one of them.
 */
export function listTopics(bot: BotFolder, caps?: Partial<MemoryCaps> | undefined): readonly LoadedTopic[] {
  const memoryDir = memoryDirectory(folderOf(bot));
  const max = memoryCaps(caps).topic;
  checkCap(max);
  return markdownFilesUnder(join(memoryDir, TOPICS_DIR))
    .map(({ absolute, relative }) => topicFromFile(absolute, relative, max))
    .sort((left, right) => right.modifiedAt - left.modifiedAt || left.path.localeCompare(right.path));
}

/** The topic index lines, one per topic file, the newest first. */
export function topicIndexLines(bot: BotFolder): readonly string[] {
  return listTopics(bot).map((topic) => topic.line);
}

/**
 * The topics the index lists: at most `TOPIC_INDEX_MOST`, the newest first,
 * as many whole lines as fit in `maxBytes` together with the one line that
 * says how many were left out.
 */
export function topicIndexOf(
  topics: readonly TopicEntry[],
  maxBytes: number,
): { readonly listed: readonly TopicEntry[]; readonly leftOut: number; readonly text: string } {
  checkCap(maxBytes);
  const listed: TopicEntry[] = [];
  let used = 0;
  for (const [index, topic] of topics.entries()) {
    if (index >= TOPIC_INDEX_MOST) break;
    const size = bytesOf(topic.line) + (listed.length === 0 ? 0 : 1);
    if (used + size > maxBytes) break;
    listed.push(topic);
    used += size;
  }
  let leftOut = topics.length - listed.length;
  // The cut line must fit too: drop the newest-last lines until it does.
  while (leftOut > 0 && listed.length > 0 && used + bytesOf(indexCutLine(leftOut)) + 1 > maxBytes) {
    const dropped = listed.pop();
    if (dropped === undefined) break;
    used -= bytesOf(dropped.line) + (listed.length === 0 ? 0 : 1);
    leftOut += 1;
  }
  const lines = listed.map((topic) => topic.line);
  if (leftOut > 0) lines.push(indexCutLine(leftOut));
  return { listed, leftOut, text: startWithin(lines.join("\n"), maxBytes) };
}

/** One capped memory layer read from its file. */
function readLayer(id: MemoryLayer["id"], path: string, file: string, maxBytes: number): MemoryLayer {
  const raw = readText(path);
  const cut = cutLayerText(raw, maxBytes, file);
  return { id, file, path, text: cut.text, maxBytes, originalBytes: cut.originalBytes, cut: cut.cut };
}

/** The file the person's profile is read from, and the name the snapshot gives it. */
function profileSource(folder: string, home: string | undefined): { readonly path: string; readonly file: string } {
  if (home !== undefined) {
    const shared = sharedProfilePath(home);
    if (existsSync(shared)) return { path: shared, file: PROFILE_FILE };
  }
  return { path: join(memoryDirectory(folder), PROFILE_FILE), file: `${MEMORY_DIR}/${PROFILE_FILE}` };
}

/** Formats the snapshot as prompt text ready for a new session. */
export function snapshotPrompt(snapshot: Omit<MemorySnapshot, "prompt">): string {
  const lines: string[] = [
    "[Memory snapshot]",
    `Bot: ${snapshot.bot}`,
    "",
    `## Person's profile (${snapshot.profile.file}, shared by every bot, read-only)`,
    snapshot.profile.text.trim().length > 0 ? snapshot.profile.text.trimEnd() : "(empty)",
    "",
    `## Bot's own text (${snapshot.botText.file})`,
    snapshot.botText.text.trim().length > 0 ? snapshot.botText.text.trimEnd() : "(empty)",
    "",
    `## Main memory (${snapshot.mainMemory.file})`,
    snapshot.mainMemory.text.trim().length > 0 ? snapshot.mainMemory.text.trimEnd() : "(empty)",
    "",
    "## Topic index (one line each, the newest first; read a topic's file for its whole text)",
    snapshot.topicIndex.length === 0 ? "(no topics)" : snapshot.topicIndex,
  ];
  return lines.join("\n");
}

/**
 * Takes one snapshot of a bot's memory at the start of a session (L0 and L1):
 * the person's profile, the bot's own text and its main memory, each cut at
 * its cap, and the topic index. No topic body is included (L2 is on demand).
 */
export function loadMemorySnapshot(bot: BotFolder, options: SnapshotOptions = {}): MemorySnapshot {
  const folder = folderOf(bot);
  const name = botNameOf(bot);
  const caps = memoryCaps(options.caps);
  const own = memoryDirectory(folder);
  const profileFrom = profileSource(folder, options.home);
  const profile = readLayer("profile", profileFrom.path, profileFrom.file, caps.profile);
  const botText = readLayer("botText", join(own, BOT_TEXT_FILE), `${MEMORY_DIR}/${BOT_TEXT_FILE}`, caps.botText);
  const mainMemory = readLayer("mainMemory", join(own, MAIN_MEMORY_FILE), `${MEMORY_DIR}/${MAIN_MEMORY_FILE}`, caps.mainMemory);
  const all = listTopics(bot, caps).map(({ text: _text, cut: _cut, ...entry }) => entry);
  const index = topicIndexOf(all, caps.topicIndex);
  const base = {
    bot: name,
    folder,
    takenAt: (options.clock ?? Date.now)(),
    profile,
    botText,
    mainMemory,
    layers: [profile, botText, mainMemory] as const,
    topics: index.listed,
    topicsLeftOut: index.leftOut,
    topicIndex: index.text,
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

/** The topics a message names, with their whole text cut at the topic cap. */
export function topicsNamedInMessage(
  bot: BotFolder,
  message: string,
  caps?: Partial<MemoryCaps> | undefined,
): readonly LoadedTopic[] {
  if (message.trim().length === 0) return [];
  return listTopics(bot, caps).filter((topic) => topicNamedInText(topic, message));
}

/**
 * Reads a topic's whole text when the agent asks for it (L2), by name, title
 * or path from the memory directory, cut at the topic cap. A missing or unsafe
 * name is refused; a dormant topic is not found.
 */
export function readTopic(bot: BotFolder, name: string, caps?: Partial<MemoryCaps> | undefined): LoadedTopic {
  const wanted = name.trim().normalize("NFKC").toLowerCase();
  if (wanted.length === 0) throw new MemoryError("a topic needs a name");
  if (wanted.includes("..") || wanted.startsWith("/") || wanted.includes("\\")) {
    throw new MemoryError(`topic "${name}" is not a topic name`);
  }
  const clean = wanted.replace(/^topics\//u, "").replace(/\.(?:md|markdown)$/iu, "");
  const topics = listTopics(bot, caps);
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
  const named = topicsNamedInMessage(bot, message, options.caps);
  const parts = [snapshot.prompt];
  if (named.length > 0) parts.push(topicsPrompt(named));
  return parts.join("\n\n");
}

/**
 * What a session is given again after its context was compacted: L0 and L1 as
 * at a session's start, read now, without the topics a message names.
 */
export function memoryAfterCompaction(bot: BotFolder, options: SnapshotOptions = {}): string {
  return `[The context was compacted; this is your memory again.]\n${loadMemorySnapshot(bot, options).prompt}`;
}

/**
 * The one turn in which a bot saves what it should keep: before an agent
 * compacts its context (silently, its words not shown) and when the person
 * asks with "Save memory". It writes under the memory rules in force, which
 * today are proposals the person accepts (ADR 0001 D6).
 */
export const MEMORY_SAVE_PROMPT =
  "Save to your memory now what you should keep from this chat: what is only in this chat's context is lost when it is compacted. " +
  "Propose the changes with propose_memory_change, as your memory rules say: the person decides. " +
  "Propose only what is worth keeping and is not in your memory already; if there is nothing, propose nothing. " +
  "Do not address the person; when you are done, reply with one short line that says what you proposed, or that there was nothing.";

/**
 * The share of the window at which a bot's chat on an agent that compacts on
 * request (pi) compacts after a turn, the save turn first. The chat shows its
 * hints at 75% and 90%; at 90% pi saves and compacts by itself.
 */
export const MEMORY_COMPACT_AT = 0.9;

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

/** Why the memory of a bot's own folder cannot be read, or undefined when its own layers are readable (the profile is shared). */
export function memoryReadProblem(bot: BotFolder): string | undefined {
  const folder = folderOf(bot);
  const memoryDir = memoryDirectory(folder);
  try {
    if (!statSync(memoryDir).isDirectory()) return `${memoryDir} is not a folder`;
  } catch {
    return `${memoryDir} is missing`;
  }
  for (const file of [BOT_TEXT_FILE, MAIN_MEMORY_FILE]) {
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
