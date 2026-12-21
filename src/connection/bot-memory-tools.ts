/**
 * The tools by which a bot writes its own memory directly, when the person
 * clearly told it to in its chat (ADR 0002 D12): `read_memory_file` gives a
 * file's text, version and backups, and `write_memory` makes one edit against
 * that version. Whether the person said so is decided here from what the
 * server knows of the turn: the call comes from a session of the bot's own
 * chat or a chat beside it, a round of that chat runs, it answers a message of
 * the person's own, and the words the bot quotes are in that message.
 * Anything else is refused, and the bot proposes instead.
 */

import {
  BotError,
  botOfChat,
  MemoryWriteRefused,
  readMemoryCaps,
  readMemoryFile,
  writeOwnMemory,
  type Bot,
  type MemoryEdit,
} from "../bots/index.ts";
import type { ChatMessage } from "../chats/index.ts";
import { chatOfBotSession } from "./bot-session.ts";
import { ownBot } from "./bot-own-tools.ts";
import { BOT_CHAT_PREFIX } from "./resources.ts";
import { optionalText, schema, string, ToolRefused, type ToolContext, type ToolDefinition } from "./tools.ts";

/** The fewest characters of the person's words a bot quotes. */
const FEWEST_QUOTED = 2;

/** A message of the person's own: sent in an app, or in Telegram by the person of the private chat; never "Save memory". */
export function isPersonsOwn(message: ChatMessage): boolean {
  if (message.role !== "person" || message.saveMemory === true) return false;
  const sender = message.sender;
  if (sender === undefined) return true;
  if (sender.type !== "person") return false;
  if (sender.telegram === undefined) return true;
  return sender.telegram.from !== undefined && sender.telegram.from === sender.telegram.chat;
}

function plain(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
}

/**
 * Why a direct write is not the person's, or undefined when it is: the round
 * of `turn` (undefined when none runs) answers a message of the person's own
 * that holds `said`.
 */
export function notPersonsWord(turn: readonly ChatMessage[] | undefined, said: string | undefined): string | undefined {
  if (turn === undefined) return "no message of the person is being answered now";
  const own = turn.filter(isPersonsOwn);
  if (own.length === 0) return "the message being answered is not one the person wrote in this chat";
  const quoted = plain(said ?? "");
  if ([...quoted].length < FEWEST_QUOTED) return "quote the person's words that ask you to remember, change or drop it (said)";
  if (!own.some((message) => plain(message.text).includes(quoted))) return "the words you quote (said) are not in the person's message";
  return undefined;
}

/** The chat of a bot's own session: its own chat or a chat beside it, never a task's. */
function ownChat(context: ToolContext, bot: Bot): string {
  const chat = chatOfBotSession(context.grant.session) ?? `${BOT_CHAT_PREFIX}${bot.id}`;
  if (botOfChat(chat) !== bot.id) throw new ToolRefused("these tools are for a bot's own session");
  return chat;
}

function homeOf(context: ToolContext): string {
  if (context.home === undefined) throw new ToolRefused("memory cannot be written on this server");
  return context.home;
}

function refusing<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof BotError) throw new ToolRefused(error.message);
    throw error;
  }
}

function readFile(args: Record<string, unknown>, context: ToolContext): unknown {
  const bot = ownBot(context);
  const home = homeOf(context);
  const read = refusing(() => readMemoryFile(home, bot, optionalText(args.path) ?? "", readMemoryCaps(home)));
  return {
    path: read.path,
    exists: read.exists,
    text: read.text,
    version: read.version,
    cap: read.cap,
    backups: read.backups.map((backup) => ({ id: backup.id, taken: new Date(backup.at).toISOString(), bytes: backup.bytes, hash: backup.hash })),
  };
}

function editOf(args: Record<string, unknown>): MemoryEdit {
  const path = optionalText(args.path) ?? "";
  const op = optionalText(args.op);
  const text = optionalText(args.text);
  const old = optionalText(args.old);
  if (op === "add") {
    if (text === undefined) throw new ToolRefused("add needs the text to add (text)");
    return { op, path, text };
  }
  if (op === "replace") {
    if (old === undefined || text === undefined) throw new ToolRefused("replace needs the text to find (old) and its new text (text)");
    return { op, path, old, new: text };
  }
  if (op === "remove") return { op, path, ...(old === undefined ? {} : { old }) };
  if (op === "restore") {
    const backup = optionalText(args.backup);
    if (backup === undefined) throw new ToolRefused("restore needs the backup's id (backup)");
    return { op, path, backup };
  }
  throw new ToolRefused("op is one of add, replace, remove, restore");
}

async function writeMemory(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const bot = ownBot(context);
  const chat = ownChat(context, bot);
  const home = homeOf(context);
  const edit = editOf(args);
  const version = optionalText(args.version);
  if (version === undefined) throw new ToolRefused("give the version read_memory_file gave (version)");
  const why = notPersonsWord(await context.chats.turn(chat), optionalText(args.said));
  if (why !== undefined) {
    throw new ToolRefused(`not written: ${why}. Without the person's clear word, propose the change with propose_memory_change.`);
  }
  let result;
  try {
    result = writeOwnMemory(home, bot, edit, {
      version,
      caps: readMemoryCaps(home),
      log: context.log,
      mark: edit.op !== "restore",
      ...(context.clock === undefined ? {} : { clock: context.clock }),
    });
  } catch (error) {
    if (error instanceof MemoryWriteRefused || error instanceof BotError) throw new ToolRefused(`not written: ${error.message}`);
    throw error;
  }
  if (result.written) context.memoryWritten?.(bot.id, [result.path]);
  return {
    path: result.path,
    written: result.written,
    version: result.version,
    ...(result.skipped.length === 0 ? {} : { skipped: result.skipped }),
    ...(result.backup === undefined ? {} : { backup: result.backup.id }),
  };
}

/** The two tools; offered with the bot's own tools to a bot's own session only. */
export const BOT_MEMORY_TOOLS: readonly ToolDefinition[] = [
  {
    name: "read_memory_file",
    description:
      "Read one file of your memory you may write directly (index.md, or a topic under topics/): its text, its version (pass it to write_memory), its cap in bytes and its backups, the newest first.",
    inputSchema: schema({ path: string("index.md, or topics/<name>.md.") }, ["path"]),
    run: readFile,
  },
  {
    name: "write_memory",
    description:
      "Change your own memory yourself, only when the person in this chat has just clearly told you to remember something, or to change or drop a memory, or to put a backup back. Quote their words that ask for it (said). Anything else, and any change to instructions.md or your skills, goes through propose_memory_change or propose_skill_change. One change at a time, against the version read_memory_file gave: add lines (or a new file), replace one exact piece of text found once, remove one such piece (or the file, without old), or restore a backup. A line that is there already is skipped; each line you write is marked as the person's with today's date. A change over the file's cap is refused with its entries: remove or merge some first. A file is backed up before it changes.",
    inputSchema: schema(
      {
        path: string("index.md, or topics/<name>.md."),
        op: string("What to do.", ["add", "replace", "remove", "restore"]),
        version: string("The version read_memory_file gave."),
        said: string("The person's words in their message that ask for this change."),
        text: string("add: the lines to add; replace: the new text."),
        old: string("replace and remove: the exact text to find, once in the file."),
        backup: string("restore: the id of the backup."),
      },
      ["path", "op", "version", "said"],
    ),
    run: writeMemory,
  },
];

export const BOT_MEMORY_TOOL_NAMES: readonly string[] = BOT_MEMORY_TOOLS.map((tool) => tool.name);
