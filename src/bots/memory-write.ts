/**
 * A bot writes its own memory directly when the person clearly told it to in
 * its chat (ADR 0002 D12); who decides that is the caller. One edit at a time:
 * add a line or a file, replace one exact piece of text found once, remove
 * one such piece or a file, or put a backup back. Each edit names the version
 * (the file's hash) it was made against; another version is refused and
 * nothing is merged. Only the main memory and the topics are written so; the
 * bot's own text and its skills change only by proposal (ADR 0001 D6). A write
 * over the layer's cap is refused with the file's entries and the overage. A
 * non-empty file is backed up before it is replaced or removed.
 */

import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, relative, sep } from "node:path";
import { writeFileAtomicSync } from "../platform/atomic-write.ts";
import { BotError, MemoryError } from "./errors.ts";
import {
  backUpMemoryFile,
  contentHash,
  keepMemorySafe,
  listMemoryBackups,
  localDate,
  withMemoryLock,
  type BackedUpBot,
  type MemoryBackup,
} from "./memory-backups.ts";
import { MAIN_MEMORY_FILE, memoryCaps, memoryDirectory, safeChildPath, TOPICS_DIR, type MemoryCaps } from "./memory.ts";

/** One change to a memory file. */
export type MemoryEdit =
  /** A file that does not exist is made with the text; otherwise the text is added as lines at its end. */
  | { readonly op: "add"; readonly path: string; readonly text: string }
  /** The one place `old` is found is replaced with `new`. */
  | { readonly op: "replace"; readonly path: string; readonly old: string; readonly new: string }
  /** The one place `old` is found is removed, its line with it when it is whole lines; without `old`, the file. */
  | { readonly op: "remove"; readonly path: string; readonly old?: string | undefined }
  /** The file becomes the backup named. */
  | { readonly op: "restore"; readonly path: string; readonly backup: string };

/** A write refused for a reason the bot can act on; nothing was written. */
export class MemoryWriteRefused extends MemoryError {}

export interface MemoryWriteOptions {
  /** The version the edit was made against: `memoryVersion` of the file as read. */
  readonly version: string;
  readonly caps?: Partial<MemoryCaps> | undefined;
  readonly clock?: (() => number) | undefined;
  /** The server's log, for a damaged file put back. */
  readonly log?: ((line: string) => void) | undefined;
  /** Mark written lines as the person's (`_(person, <date>, via chat)_`); true unless the person restores. */
  readonly mark?: boolean | undefined;
  /** The person's own change through an app: any file of the memory folder but a hidden one, and no cap. A bot's never is. */
  readonly anyFile?: boolean | undefined;
}

export interface MemoryWriteResult {
  /** The file's path inside `memory/`. */
  readonly path: string;
  /** False when nothing changed: every line to add was there already. */
  readonly written: boolean;
  /** The file's version now; the version of a missing file when it was removed. */
  readonly version: string;
  /** The lines to add that were in the file already, so not added. */
  readonly skipped: readonly string[];
  /** The backup kept of the file as it was, when it was not empty. */
  readonly backup?: MemoryBackup | undefined;
}

/** A memory file as the bot reads it before it writes. */
export interface MemoryFileRead {
  readonly path: string;
  readonly exists: boolean;
  readonly text: string;
  readonly version: string;
  /** Its cap in bytes. */
  readonly cap: number;
  readonly backups: readonly MemoryBackup[];
}

/** The version of a file's text; a missing file has the version of the empty text. */
export function memoryVersion(text: string | undefined): string {
  return contentHash(text ?? "");
}

const encoder = new TextEncoder();
const bytesOf = (text: string): number => encoder.encode(text).byteLength;

/** Where a line the person had written came from: `_(person, <date>, via chat)_`. */
export function personMark(at: number): string {
  return `_(person, ${localDate(at)}, via chat)_`;
}

const MARK = /\s*_\(person, \d{4}-\d{2}-\d{2}, via chat\)_\s*$/u;

/** A line without its mark and the spaces at its end: two lines are the same entry when these are equal. */
export function memoryEntryOf(line: string): string {
  return line.replace(MARK, "").trimEnd();
}

/**
 * The file a direct write may change, inside `memory/`: the main memory or a
 * Markdown topic under `topics/`. Any other path is refused: the bot proposes.
 */
function writableTarget(bot: BackedUpBot, path: string, anyFile = false): { readonly full: string; readonly path: string } {
  const root = memoryDirectory(bot.ownFolder);
  const given = path.replace(/^memory[\\/]+/u, "");
  let full: string;
  try {
    full = safeChildPath(root, given, bot.ownFolder);
  } catch (error) {
    if (error instanceof BotError) throw new MemoryWriteRefused(error.message);
    throw error;
  }
  const clean = relative(root, full).split(sep).join("/");
  const hidden = clean.split("/").some((part) => part.startsWith("."));
  if (anyFile && !hidden) return { full, path: clean };
  const topic = clean.startsWith(`${TOPICS_DIR}/`) && /\.md$/iu.test(clean) && !hidden;
  if (clean !== MAIN_MEMORY_FILE && !topic) {
    throw new MemoryWriteRefused(
      `only memory/${MAIN_MEMORY_FILE} and the topics in memory/${TOPICS_DIR}/ are written directly; propose a change to memory/${clean}`,
    );
  }
  return { full, path: clean };
}

function capOf(path: string, caps: MemoryCaps): number {
  return path === MAIN_MEMORY_FILE ? caps.mainMemory : caps.topic;
}

function readCurrent(full: string, path: string): string | undefined {
  try {
    const info = lstatSync(full);
    if (!info.isFile()) throw new MemoryWriteRefused(`memory/${path} is not a file`);
  } catch (error) {
    if (error instanceof MemoryWriteRefused) throw error;
    return undefined;
  }
  return readFileSync(full, "utf8");
}

/** Reads a memory file the bot may write: its text, version, cap and backups. */
export function readMemoryFile(
  home: string,
  bot: BackedUpBot,
  path: string,
  caps?: Partial<MemoryCaps> | undefined,
): MemoryFileRead {
  const target = writableTarget(bot, path);
  const text = readCurrent(target.full, target.path);
  return {
    path: target.path,
    exists: text !== undefined,
    text: text ?? "",
    version: memoryVersion(text),
    cap: capOf(target.path, memoryCaps(caps)),
    backups: listMemoryBackups(home, bot.id, target.path),
  };
}

/** How many times `piece` is in `text`, not overlapping. */
function countOf(text: string, piece: string): number {
  let count = 0;
  for (let at = text.indexOf(piece); at >= 0; at = text.indexOf(piece, at + piece.length)) count += 1;
  return count;
}

/** The one place `piece` is in `text`, or a refusal that says why there is not one. */
function onePlace(text: string, piece: string, path: string): number {
  if (piece.length === 0) throw new MemoryWriteRefused("the text to find is empty");
  const count = countOf(text, piece);
  if (count === 0) throw new MemoryWriteRefused(`the text to find is not in memory/${path}`);
  if (count > 1) {
    throw new MemoryWriteRefused(`the text to find is in memory/${path} ${count} times; give more of the text around it so it is found once`);
  }
  return text.indexOf(piece);
}

/** Lines of a text, without the empty piece after its last line ending. */
function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * Marks the lines of `after` that are not in `before` as the person's: each
 * one that is not empty, a heading, a rule or in the frontmatter at the start
 * ends with the mark of today, an older mark taken off.
 */
function markNewLines(before: string, after: string, mark: string): string {
  const kept = new Map<string, number>();
  for (const line of linesOf(before)) kept.set(line, (kept.get(line) ?? 0) + 1);
  const lines = after.split("\n");
  let frontmatter = lines[0]?.trim() === "---";
  const marked = lines.map((line, index) => {
    if (frontmatter) {
      if (index > 0 && line.trim() === "---") frontmatter = false;
      return line;
    }
    const left = kept.get(line) ?? 0;
    if (left > 0) {
      kept.set(line, left - 1);
      return line;
    }
    const entry = memoryEntryOf(line);
    if (entry.trim().length === 0 || /^\s*#/u.test(entry) || /^\s*(?:---+|\*\*\*+)\s*$/u.test(entry)) return line;
    return `${entry} ${mark}`;
  });
  return marked.join("\n");
}

/** The new text of an add: the lines not in the file already, at its end. */
function added(current: string | undefined, text: string): { readonly after: string; readonly skipped: readonly string[] } {
  if (text.trim().length === 0) throw new MemoryWriteRefused("there is no text to add");
  if (current === undefined) return { after: text.endsWith("\n") ? text : `${text}\n`, skipped: [] };
  const there = new Set(linesOf(current).map(memoryEntryOf));
  const skipped: string[] = [];
  const fresh: string[] = [];
  for (const line of linesOf(text)) {
    if (line.trim().length > 0 && there.has(memoryEntryOf(line))) skipped.push(line);
    else fresh.push(line);
  }
  if (fresh.every((line) => line.trim().length === 0)) return { after: current, skipped };
  const base = current.length === 0 || current.endsWith("\n") ? current : `${current}\n`;
  return { after: `${base}${fresh.join("\n")}\n`, skipped };
}

/** The text without the one place of `piece`; a piece of whole lines takes its line ending with it. */
function removed(current: string, piece: string, path: string): string {
  const at = onePlace(current, piece, path);
  let end = at + piece.length;
  const startsLine = at === 0 || current[at - 1] === "\n";
  if (startsLine && !piece.endsWith("\n") && current[end] === "\n") end += 1;
  return `${current.slice(0, at)}${current.slice(end)}`;
}

/** The refusal of a write over the cap: how far over, and the file's entries as they are. */
function overCap(path: string, current: string | undefined, size: number, cap: number): MemoryWriteRefused {
  const entries = linesOf(current ?? "").filter((line) => line.trim().length > 0);
  return new MemoryWriteRefused(
    [
      `memory/${path} would be ${size} bytes, ${size - cap} over its cap of ${cap}: remove or merge entries first, then write again.`,
      `Its entries now (${entries.length}):`,
      ...entries,
    ].join("\n"),
  );
}

/**
 * Makes one edit to a bot's own memory, under the bot's memory lock. The file
 * must be at `options.version`; damaged files are put back and today's
 * snapshot taken first. Before a non-empty file is replaced or removed, it is
 * backed up.
 */
export function writeOwnMemory(home: string, bot: BackedUpBot, edit: MemoryEdit, options: MemoryWriteOptions): MemoryWriteResult {
  const target = writableTarget(bot, edit.path, options.anyFile === true);
  const clock = options.clock ?? Date.now;
  const log = options.log ?? ((): void => undefined);
  return withMemoryLock(home, bot.id, () => {
    keepMemorySafe(home, bot, log, { clock });
    const current = readCurrent(target.full, target.path);
    if (memoryVersion(current) !== options.version) {
      throw new MemoryWriteRefused(
        `memory/${target.path} is not at the version you give: it is ${memoryVersion(current)} now; read it again and make the change against that`,
      );
    }
    if (edit.op === "remove" && edit.old === undefined) {
      if (current === undefined) throw new MemoryWriteRefused(`memory/${target.path} does not exist`);
      const backup = backUpMemoryFile(home, bot, target.path, { clock });
      rmSync(target.full, { force: true });
      return { path: target.path, written: true, version: memoryVersion(undefined), skipped: [], ...(backup === undefined ? {} : { backup }) };
    }
    let after: string;
    let skipped: readonly string[] = [];
    if (edit.op === "add") {
      ({ after, skipped } = added(current, edit.text));
    } else if (edit.op === "restore") {
      const backup = listMemoryBackups(home, bot.id, target.path).find((one) => one.id === edit.backup);
      if (backup === undefined) throw new MemoryWriteRefused(`memory/${target.path} has no backup "${edit.backup}"`);
      after = readFileSync(backup.file, "utf8");
    } else {
      if (current === undefined) throw new MemoryWriteRefused(`memory/${target.path} does not exist`);
      if (edit.op === "replace") {
        const at = onePlace(current, edit.old, target.path);
        after = `${current.slice(0, at)}${edit.new}${current.slice(at + edit.old.length)}`;
      } else {
        after = removed(current, edit.old ?? "", target.path);
      }
    }
    if (after === (current ?? "") && current !== undefined) {
      return { path: target.path, written: false, version: memoryVersion(current), skipped };
    }
    if (options.mark !== false && edit.op !== "restore" && edit.op !== "remove") {
      after = markNewLines(current ?? "", after, personMark(clock()));
    }
    const cap = capOf(target.path, memoryCaps(options.caps));
    const size = bytesOf(after);
    // A write that makes the file smaller is never refused, so a file over its cap can be trimmed.
    if (options.anyFile !== true && size > cap && size > bytesOf(current ?? "")) throw overCap(target.path, current, size, cap);
    const backup = backUpMemoryFile(home, bot, target.path, { clock });
    if (!existsSync(dirname(target.full))) mkdirSync(dirname(target.full), { recursive: true });
    writeFileAtomicSync(target.full, after);
    return { path: target.path, written: true, version: memoryVersion(after), skipped, ...(backup === undefined ? {} : { backup }) };
  });
}

/** A memory file's version and backups, the newest first, as the person sees them: any file of the memory folder. */
export function memoryBackupsOf(
  home: string,
  bot: BackedUpBot,
  path: string,
): { readonly path: string; readonly version: string; readonly backups: readonly MemoryBackup[] } {
  const target = writableTarget(bot, path, true);
  return {
    path: target.path,
    version: memoryVersion(readCurrent(target.full, target.path)),
    backups: listMemoryBackups(home, bot.id, target.path),
  };
}

/**
 * The person puts a backup of a memory file back, through an app: against the
 * file's version, the file as it is kept as a backup first, unmarked and
 * without a cap. Any file of the memory folder but a hidden one.
 */
export function restoreMemoryBackup(
  home: string,
  bot: BackedUpBot,
  path: string,
  backup: string,
  options: Omit<MemoryWriteOptions, "anyFile" | "mark" | "caps">,
): MemoryWriteResult {
  return writeOwnMemory(home, bot, { op: "restore", path, backup }, { ...options, anyFile: true, mark: false });
}
