/**
 * Dreaming (ADR 0002 D12): once a night a session of the bot apart from its
 * chats reads the memory already written and proposes how to tidy it. It never
 * writes memory: the person accepts or rejects each proposal. Here are its
 * rules, free of any session: which night is due, whether the memory changed
 * or is near a cap, the links that lead nowhere, which files a proposal of it
 * may name, and what it is told.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isRecord } from "../platform/support.ts";
import type { JsonObject, Store } from "../store/index.ts";
import { latestCalendarTime, type CalendarRule } from "../tasks/schedule.ts";
import { linkPlaceAt, noteLookup, normaliseNotePath, parseNoteLinksWithPositions, resolveNoteLink, type NoteLookup } from "./links.ts";
import { contentHash, localDate, type BackedUpBot } from "./memory-backups.ts";
import {
  bytesOf,
  cutLayerText,
  DORMANT_DIR,
  listTopics,
  MAIN_MEMORY_FILE,
  MAIN_MEMORY_TEMPLATE,
  markdownFilesUnder,
  memoryDirectory,
  modifiedAt,
  TOPICS_DIR,
  type MemoryCaps,
} from "./memory.ts";
import type { BotProposal } from "./proposals.ts";
import { botOfPrefixedChat, botOfReviewChat, linedFiles, MEMORY_RULES, messageLine, type ReviewedMessage } from "./review.ts";

/** When Dreaming runs, each day in the computer's time zone. */
export const DREAMING_TIME = "03:30";
/** The most proposals of one Dreaming. */
export const DREAMING_MOST_PROPOSALS = 5;
/** A file at this share of its cap or more is near it. */
export const NEAR_CAP_SHARE = 0.8;
/** The most bytes of topics Dreaming is given whole; over it, it gets their list and reads them itself. */
export const DREAMING_TOPICS_BYTES = 48 * 1024;
/** The most bytes of the main memory it is given: a file over its own cap is still given whole up to here. */
const DREAMING_MAIN_BYTES = 64 * 1024;
/** A topic whose file has not changed for this many days may have fallen out of use. */
export const DORMANT_AFTER_DAYS = 90;
/** The most broken links listed to it. */
const MOST_BROKEN_LINKS = 50;

/** What the id of a chat that Dreaming runs in starts with. */
export const DREAMING_CHAT_PREFIX = "dreaming:";

/** The chat a bot's Dreaming runs in, which no app lists; its sessions are Dreaming's. */
export function dreamingChatId(bot: string): string {
  return `${DREAMING_CHAT_PREFIX}${bot}`;
}

/** The bot whose Dreaming a chat (or a session, which has the same id) is, or undefined. */
export function botOfDreamingChat(chat: string): string | undefined {
  return botOfPrefixedChat(DREAMING_CHAT_PREFIX, chat);
}

/** The bot whose session apart from its chats, a review's or Dreaming's, a chat is, or undefined. */
export function botOfApartChat(chat: string): string | undefined {
  return botOfReviewChat(chat) ?? botOfDreamingChat(chat);
}

// --- the state ---------------------------------------------------------------

/** The store object of a bot's Dreaming. */
export const DREAMING_OBJECT_TYPE = "bot-dreaming";

export interface DreamingState {
  /**
   * The last night dealt with: it ran, there was nothing to do, or it came
   * before the switch was turned on. Absent while the switch is off.
   */
  readonly night?: number | undefined;
  /** The person asked for a run that has not ended yet. */
  readonly requested?: boolean | undefined;
  /** When the last run started: its proposals are counted from then. */
  readonly startedAt?: number | undefined;
  /** The memory (`memoryFingerprint`) the last finished run read. */
  readonly memory?: string | undefined;
  /** By chat, the sequence number of the last message a finished run read. */
  readonly marks: Readonly<Record<string, number>>;
}

export function readDreamingState(store: Store, bot: string): DreamingState {
  const data = store.get(DREAMING_OBJECT_TYPE, bot)?.data ?? {};
  const night = data["night"];
  const startedAt = data["startedAt"];
  const memory = data["memory"];
  const given = data["marks"];
  const marks: Record<string, number> = {};
  if (isRecord(given)) for (const [chat, seq] of Object.entries(given)) if (typeof seq === "number") marks[chat] = seq;
  return {
    ...(typeof night === "number" ? { night } : {}),
    ...(data["requested"] === true ? { requested: true } : {}),
    ...(typeof startedAt === "number" ? { startedAt } : {}),
    ...(typeof memory === "string" ? { memory } : {}),
    marks,
  };
}

export function writeDreamingState(store: Store, bot: string, state: DreamingState): void {
  const data: JsonObject = {
    ...(state.night === undefined ? {} : { night: state.night }),
    ...(state.requested === true ? { requested: true } : {}),
    ...(state.startedAt === undefined ? {} : { startedAt: state.startedAt }),
    ...(state.memory === undefined ? {} : { memory: state.memory }),
    marks: { ...state.marks },
  };
  store.put(DREAMING_OBJECT_TYPE, bot, data, `bot.dreaming:${bot}`);
}

// --- when --------------------------------------------------------------------

/** Two days, so that the span holds a night whatever the clock does in it. */
const LOOK_BACK_MS = 2 * 24 * 60 * 60 * 1000;

/** The latest 03:30 at or before `now`, in the computer's time zone (or the zone given). */
export function latestNight(now: number, zone?: string | undefined): number {
  const rule: CalendarRule = { days: [1, 2, 3, 4, 5, 6, 7], time: DREAMING_TIME, ...(zone === undefined ? {} : { zone }) };
  return latestCalendarTime(rule, now - LOOK_BACK_MS, now) ?? now - LOOK_BACK_MS;
}

// --- whether there is anything to do -----------------------------------------

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function fileOf(bot: BackedUpBot, path: string): string {
  return join(memoryDirectory(bot.ownFolder), ...path.split("/"));
}

/** A hash of the main memory and every topic, dormant ones too: another one means a file changed, came or went. */
export function memoryFingerprint(bot: BackedUpBot): string {
  return contentHash(JSON.stringify(linedFiles(bot).map((path) => [path, contentHash(readText(fileOf(bot, path)))])));
}

/** Whether nothing was ever written in the memory: no topic, and a main memory that is blank or the one a new bot gets. */
export function memoryUnwritten(bot: BackedUpBot): boolean {
  if (linedFiles(bot).some((path) => path !== MAIN_MEMORY_FILE)) return false;
  const main = readText(fileOf(bot, MAIN_MEMORY_FILE));
  return main.trim().length === 0 || main === MAIN_MEMORY_TEMPLATE;
}

/** Whether a memory file changed since the last finished run; before any, whether anything was written at all. */
export function memoryChanged(bot: BackedUpBot, state: DreamingState): boolean {
  return state.memory === undefined ? !memoryUnwritten(bot) : state.memory !== memoryFingerprint(bot);
}

/** A file near its cap, or over it. */
export interface NearCap {
  readonly path: string;
  readonly bytes: number;
  readonly cap: number;
}

/** The main memory and the topics in use at 80% of their cap or more; a dormant topic never loads by itself and is left out. */
export function filesNearCap(bot: BackedUpBot, caps: MemoryCaps): readonly NearCap[] {
  const found: NearCap[] = [];
  for (const path of linedFiles(bot)) {
    if (path.startsWith(`${DORMANT_DIR}/`)) continue;
    const cap = path === MAIN_MEMORY_FILE ? caps.mainMemory : caps.topic;
    const bytes = bytesOf(readText(fileOf(bot, path)));
    if (bytes >= cap * NEAR_CAP_SHARE) found.push({ path, bytes, cap });
  }
  return found;
}

// --- broken links ------------------------------------------------------------

/** A link of the bot's memory that leads to no file. */
export interface BrokenLink {
  /** The file that writes it, inside `memory/`. */
  readonly path: string;
  readonly line: number;
  readonly target: string;
}

/** Whether a Markdown link leads out of the memory folder, or to a file there that is not a note. */
function leadsElsewhere(root: string, source: string, target: string): boolean {
  if (target.startsWith("/") || target.startsWith("~")) return true;
  const fromSource = normaliseNotePath(`${dirname(source)}/${target}`);
  if (fromSource === undefined) return true;
  return [normaliseNotePath(target), fromSource].some((place) => place !== undefined && existsSync(join(root, ...place.split("/"))));
}

/**
 * The links in the main memory and the topics that lead to no file of the
 * bot's memory, found without the model. A link that leads out of the memory
 * folder is not one of them, nor is a wikilink that names one of `wiki`, the
 * paths of the knowledge base's notes (asked for only when needed).
 */
export function brokenMemoryLinks(bot: BackedUpBot, wiki: () => readonly string[] = () => []): readonly BrokenLink[] {
  const root = memoryDirectory(bot.ownFolder);
  const dormant = markdownFilesUnder(join(root, DORMANT_DIR)).map((file) => `${DORMANT_DIR}/${file.relative}`);
  const notes = noteLookup([...markdownFilesUnder(root).map((file) => file.relative), ...dormant]);
  let shared: NoteLookup | undefined;
  const found: BrokenLink[] = [];
  for (const path of linedFiles(bot)) {
    const text = readText(fileOf(bot, path));
    for (const link of parseNoteLinksWithPositions(text)) {
      if (link.target.length === 0 || resolveNoteLink(path, link, notes) !== undefined) continue;
      if (link.kind === "markdown") {
        if (leadsElsewhere(root, path, link.target)) continue;
      } else {
        shared ??= noteLookup(wiki());
        if (resolveNoteLink("", link, shared) !== undefined) continue;
      }
      found.push({ path, line: linkPlaceAt(text, link.at, link.target).line, target: link.target });
    }
  }
  return found;
}

// --- what a proposal of it may name ------------------------------------------

/** Whether Dreaming may propose a change to a path inside `memory/`: the main memory, a topic or a dormant topic. */
export function dreamingMayChange(path: string): boolean {
  if (path === MAIN_MEMORY_FILE) return true;
  const [folder, ...rest] = path.split("/");
  if ((folder !== TOPICS_DIR && folder !== DORMANT_DIR) || rest.length === 0) return false;
  return /\.(?:md|markdown)$/iu.test(path) && rest.every((part) => part.length > 0 && !part.startsWith("."));
}

/**
 * Why Dreaming may not make one more proposal, naming these files (paths
 * inside `memory/`), or undefined when it may; `made` are those of this run.
 */
export function dreamingRefusal(made: readonly BotProposal[], paths: readonly string[]): string | undefined {
  if (made.length >= DREAMING_MOST_PROPOSALS) {
    return `you have proposed ${DREAMING_MOST_PROPOSALS} changes, the most for one night: propose nothing more`;
  }
  const other = paths.find((path) => !dreamingMayChange(path));
  if (other !== undefined) return `"${other}" is not yours to tidy: only ${MAIN_MEMORY_FILE}, ${TOPICS_DIR}/ and ${DORMANT_DIR}/ are`;
  const again = paths.find((path) => made.some((proposal) => proposal.changes.some((change) => change.path === path)));
  if (again !== undefined) return `"${again}" is in a change you proposed tonight already: a second one to the same file could not be written`;
  return undefined;
}

// --- what it is told ---------------------------------------------------------

export interface DreamingTopic {
  readonly path: string;
  readonly title: string;
  /** The day its file last changed. */
  readonly changed: string;
  readonly bytes: number;
  /** The id `read_memory_result` takes. */
  readonly id: string;
  /** The whole text of the file. */
  readonly text: string;
}

/** What a run is given. */
export interface DreamingWork {
  readonly today: string;
  readonly main: { readonly text: string; readonly changed: string };
  /** Every topic in use, the most recently changed first. */
  readonly topics: readonly DreamingTopic[];
  /** Whether the topics' texts are given, or only their list. */
  readonly topicsFit: boolean;
  readonly dormant: readonly string[];
  readonly nearCap: readonly NearCap[];
  readonly links: readonly BrokenLink[];
  readonly messages: readonly ReviewedMessage[];
}

/** Reads what a run is given from the bot's memory as it is now. */
export function dreamingWork(
  bot: BackedUpBot,
  options: {
    readonly now: number;
    readonly caps: MemoryCaps;
    readonly messages: readonly ReviewedMessage[];
    readonly wiki?: (() => readonly string[]) | undefined;
  },
): DreamingWork {
  const mainFile = fileOf(bot, MAIN_MEMORY_FILE);
  const topics = listTopics(bot, options.caps).map((topic): DreamingTopic => {
    const text = readText(topic.file);
    return {
      path: topic.path,
      title: topic.title,
      changed: localDate(topic.modifiedAt),
      bytes: bytesOf(text),
      id: `memory:${bot.ownFolder}:${topic.path}`,
      text,
    };
  });
  return {
    today: localDate(options.now),
    main: { text: cutLayerText(readText(mainFile), DREAMING_MAIN_BYTES, MAIN_MEMORY_FILE).text, changed: localDate(modifiedAt(mainFile)) },
    topics,
    topicsFit: topics.reduce((sum, topic) => sum + topic.bytes, 0) <= DREAMING_TOPICS_BYTES,
    dormant: linedFiles(bot).filter((path) => path.startsWith(`${DORMANT_DIR}/`)),
    nearCap: filesNearCap(bot, options.caps),
    links: brokenMemoryLinks(bot, options.wiki),
    messages: options.messages,
  };
}

function topicsText(work: DreamingWork): string {
  if (work.topics.length === 0) return "[Your topics]\n(none)";
  if (work.topicsFit) {
    return [
      "[Your topics, whole, the most recently changed first]",
      ...work.topics.map((topic) => `--- ${topic.path} (last changed ${topic.changed})\n${topic.text.trimEnd()}`),
    ].join("\n\n");
  }
  return [
    "[Your topics, the most recently changed first: too long to give here, so read one with read_memory_result by its id before you change it]",
    ...work.topics.map((topic) => `- ${topic.path} — ${topic.title} (last changed ${topic.changed}, ${topic.bytes} bytes, id ${topic.id})`),
  ].join("\n");
}

function linksText(links: readonly BrokenLink[]): string {
  const shown = links.slice(0, MOST_BROKEN_LINKS).map((link) => `- ${link.path}, line ${link.line}: ${link.target}`);
  if (links.length > shown.length) shown.push(`(${links.length - shown.length} more)`);
  return `[Links in your memory that lead to no file]\n${shown.join("\n")}`;
}

/** The one message a Dreaming session gets: what to look for, the rules, the memory, and the chats since the last one. */
export function dreamingPrompt(work: DreamingWork): string {
  return [
    "This is Dreaming: you are tidying your own memory, apart from your chats. Nobody reads this session.",
    "Look at the memory below and propose, with propose_memory_change, how to tidy it. You cannot write memory: the person accepts or rejects each proposal. Look for:",
    [
      "- Entries that say the same thing twice: merge them.",
      "- Two entries that disagree: the newer fact replaces the older one.",
      '- A sentence relative to a time that has passed ("next week", "tomorrow"): rewrite it as a plain fact with its date, counted from the date in the entry itself, or else from the date its file last changed. ' +
        "Leave a sentence whose time has not passed. Never guess a date: when neither date settles it, leave the sentence as it is.",
      `- A main memory near its cap: move the detail into a topic and leave one line with the topic's path in ${MAIN_MEMORY_FILE}.`,
      `- A topic nobody has used for long: its file has not changed for ${DORMANT_AFTER_DAYS} days, and search_memory (scope chats) finds nothing about it in that time. ` +
        `Make it dormant with one proposal that writes its whole text unchanged to ${DORMANT_DIR}/tea.md and removes ${TOPICS_DIR}/tea.md, for a topic named tea.`,
      "- Links that lead to no file, listed below when there are any: correct the link, or drop it.",
    ].join("\n"),
    `Make at most ${DREAMING_MOST_PROPOSALS} proposals, the most useful first, each with a one-line reason. ` +
      "Put every change to one file in one proposal: two proposals never name the same file. Write each file whole, and lose no fact that still holds. " +
      `Only ${MAIN_MEMORY_FILE}, ${TOPICS_DIR}/ and ${DORMANT_DIR}/ are yours to tidy. ` +
      "A change the person rejected in the last 30 days is refused: do not propose it again. " +
      "The chats are there to tell you what is newer; do not look in them for new things to remember. " +
      "If there is nothing to tidy, propose nothing. Reply with one short line that says what you proposed.",
    MEMORY_RULES,
    `Today is ${work.today}.`,
    ...(work.nearCap.length === 0
      ? []
      : [`[Files near their cap]\n${work.nearCap.map((file) => `- ${file.path}: ${file.bytes} of ${file.cap} bytes`).join("\n")}`]),
    `[Your main memory, ${MAIN_MEMORY_FILE}, last changed ${work.main.changed}]\n${work.main.text.trim().length === 0 ? "(empty)" : work.main.text.trimEnd()}`,
    topicsText(work),
    ...(work.dormant.length === 0 ? [] : [`[Your dormant topics]\n${work.dormant.map((path) => `- ${path}`).join("\n")}`]),
    ...(work.links.length === 0 ? [] : [linksText(work.links)]),
    `[The chats since the last Dreaming, oldest first]\n${work.messages.length === 0 ? "(none)" : work.messages.map(messageLine).join("\n\n")}`,
  ].join("\n\n");
}
