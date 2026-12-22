/**
 * Backups of a bot's memory (ADR 0002 D12). Before a non-empty memory file is
 * replaced or removed, a copy is kept in `<home>/memory-backups/<bot>/files/`,
 * at most `BACKUPS_PER_FILE` per file and `BACKUPS_IN_ALL` in the home in all,
 * the oldest dropped first. Besides those, one snapshot of each bot's memory
 * is kept per day (`<home>/memory-backups/<bot>/days/<date>/`) for
 * `DAILY_KEPT_DAYS` days. Folders are mode 700 and files mode 600. A memory
 * file found damaged (a long run of NUL bytes, or nothing but NUL bytes) is put
 * back from its newest good copy. There is no git.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { writeFileAtomicSync } from "../platform/atomic-write.ts";
import { withFileLock } from "../platform/file-lock.ts";
import { MemoryError } from "./errors.ts";
import { memoryDirectory } from "./memory.ts";

/** The folder under the home that holds every bot's memory backups. */
export const MEMORY_BACKUP_DIR = "memory-backups";
/** The most backups kept of one file. */
export const BACKUPS_PER_FILE = 10;
/** The most backups of files kept in the home in all; the daily snapshots are apart. */
export const BACKUPS_IN_ALL = 100;
/** How many days of daily snapshots are kept, today's among them. */
export const DAILY_KEPT_DAYS = 14;
/** The file a day's snapshot is finished with; a day without it was left half made. */
const SNAPSHOT_DONE = ".done";
/** A run of this many NUL bytes in a memory file means it is damaged. */
export const DAMAGED_NUL_RUN = 64;

/** A bot as its backups need it. */
export interface BackedUpBot {
  readonly id: string;
  /** The bot's own folder, whose `memory/` is backed up. */
  readonly ownFolder: string;
}

/** One kept copy of a memory file. */
export interface MemoryBackup {
  /** The backup's name among those of its file: the time it was taken, sortable. */
  readonly id: string;
  /** The file's path inside `memory/`, with `/` separators. */
  readonly path: string;
  /** When it was taken, in epoch milliseconds. */
  readonly at: number;
  readonly bytes: number;
  /** The sha256 of its bytes. */
  readonly hash: string;
  /** Where the copy is. */
  readonly file: string;
}

export interface BackupClock {
  /** The time backups and snapshots are named by. Defaults to `Date.now`. */
  readonly clock?: (() => number) | undefined;
}

/** The sha256 of a text or bytes, in hex: a memory file's version. */
export function contentHash(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

/** The folder of every memory backup of the home. */
export function memoryBackupRoot(home: string): string {
  return join(home, MEMORY_BACKUP_DIR);
}

function botBackupFolder(home: string, bot: string): string {
  return join(memoryBackupRoot(home), bot);
}

function fileBackupFolder(home: string, bot: string, path: string): string {
  return join(botBackupFolder(home, bot), "files", ...path.split("/"));
}

function dayFolder(home: string, bot: string): string {
  return join(botBackupFolder(home, bot), "days");
}

/** Makes a folder and every folder from the backup root down to it, each mode 700. */
function privateFolder(home: string, folder: string): void {
  const root = memoryBackupRoot(home);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  let current = folder;
  for (;;) {
    chmodSync(current, 0o700);
    if (current === root) return;
    const parent = dirname(current);
    if (parent === current || relative(root, current).startsWith("..")) return;
    current = parent;
  }
}

/** Writes bytes through a temporary file and a rename, mode 600. */
function writePrivate(path: string, bytes: Uint8Array): void {
  writeFileAtomicSync(path, bytes, { mode: 0o600 });
}

/** The lock every write of a bot's memory and its backups goes under. */
export function withMemoryLock<T>(home: string, bot: string, run: () => T): T {
  const locks = join(memoryBackupRoot(home), ".locks");
  privateFolder(home, locks);
  return withFileLock(join(locks, `${bot}.lock`), run);
}

function readBytes(path: string): Uint8Array | undefined {
  try {
    if (!lstatSync(path).isFile()) return undefined;
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

/** Whether a memory file's bytes are damaged: a run of `DAMAGED_NUL_RUN` NUL bytes, or nothing but NUL bytes. */
export function isDamaged(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  let run = 0;
  let all = true;
  for (const byte of bytes) {
    if (byte === 0) {
      run += 1;
      if (run >= DAMAGED_NUL_RUN) return true;
    } else {
      run = 0;
      all = false;
    }
  }
  return all;
}

const pad = (value: number, size = 2): string => String(value).padStart(size, "0");

/** A backup's name from its time, in UTC: sorts as the time does. */
function stampOf(at: number): string {
  const date = new Date(at);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}-${pad(date.getUTCMinutes())}-${pad(date.getUTCSeconds())}-${pad(date.getUTCMilliseconds(), 3)}Z`;
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-(\d+))?$/u;

function timeOfStamp(id: string): number | undefined {
  const found = STAMP.exec(id);
  if (found === null) return undefined;
  const [, year, month, day, hour, minute, second, ms] = found.map((part) => Number(part));
  if ([year, month, day, hour, minute, second, ms].some((part) => part === undefined || Number.isNaN(part))) return undefined;
  return Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0, second ?? 0, ms ?? 0);
}

/** The local date of a time, `YYYY-MM-DD`: the day of a daily snapshot and of a written line's mark. */
export function localDate(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Orders backup ids by time, then by their number for the same millisecond. */
function compareIds(left: string, right: string): number {
  const time = (timeOfStamp(left) ?? 0) - (timeOfStamp(right) ?? 0);
  if (time !== 0) return time;
  const number = (id: string): number => Number(STAMP.exec(id)?.[8] ?? "0");
  return number(left) - number(right);
}

/** A memory path as backups name it: inside `memory/`, `/` separators, refusing one that leaves it. */
function cleanPath(path: string): string {
  const clean = path.split(/[\\/]+/u).filter((part) => part.length > 0 && part !== ".");
  if (clean.length === 0 || clean.some((part) => part === "..")) throw new MemoryError(`"${path}" is not a memory file`);
  return clean.join("/");
}

/** The backups of one memory file, the newest first. */
export function listMemoryBackups(home: string, bot: string, path: string): readonly MemoryBackup[] {
  const clean = cleanPath(path);
  const folder = fileBackupFolder(home, bot, clean);
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  const found: MemoryBackup[] = [];
  for (const name of names) {
    const id = name.replace(/\.bak$/u, "");
    const at = timeOfStamp(id);
    if (at === undefined || !name.endsWith(".bak")) continue;
    const file = join(folder, name);
    const bytes = readBytes(file);
    if (bytes === undefined) continue;
    found.push({ id, path: clean, at, bytes: bytes.length, hash: contentHash(bytes), file });
  }
  return found.sort((left, right) => compareIds(right.id, left.id));
}

/** Every backup of every file of the home, by its file. */
function everyBackup(home: string): readonly { readonly file: string; readonly id: string }[] {
  const found: { file: string; id: string }[] = [];
  const visit = (folder: string): void => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && entry.name.endsWith(".bak")) found.push({ file: path, id: entry.name.replace(/\.bak$/u, "") });
    }
  };
  let bots: string[];
  try {
    bots = readdirSync(memoryBackupRoot(home));
  } catch {
    return [];
  }
  for (const bot of bots) if (!bot.startsWith(".")) visit(join(memoryBackupRoot(home), bot, "files"));
  return found;
}

/** Drops the oldest backups past the limits: of this file, then of the home in all. */
function pruneBackups(home: string, bot: string, path: string): void {
  for (const old of listMemoryBackups(home, bot, path).slice(BACKUPS_PER_FILE)) rmSync(old.file, { force: true });
  const all = [...everyBackup(home)].sort((left, right) => compareIds(right.id, left.id));
  for (const old of all.slice(BACKUPS_IN_ALL)) rmSync(old.file, { force: true });
}

/**
 * Keeps a copy of a memory file before it is replaced or removed: nothing for
 * a file that is missing or empty. Gives the backup it kept.
 */
export function backUpMemoryFile(home: string, bot: BackedUpBot, path: string, options: BackupClock = {}): MemoryBackup | undefined {
  const clean = cleanPath(path);
  const bytes = readBytes(join(memoryDirectory(bot.ownFolder), ...clean.split("/")));
  if (bytes === undefined || bytes.length === 0) return undefined;
  const at = (options.clock ?? Date.now)();
  const folder = fileBackupFolder(home, bot.id, clean);
  privateFolder(home, folder);
  const taken = new Set(listMemoryBackups(home, bot.id, clean).map((backup) => backup.id));
  let id = stampOf(at);
  for (let number = 2; taken.has(id); number += 1) id = `${stampOf(at)}-${number}`;
  const file = join(folder, `${id}.bak`);
  writePrivate(file, bytes);
  pruneBackups(home, bot.id, clean);
  return { id, path: clean, at, bytes: bytes.length, hash: contentHash(bytes), file };
}

/** Every regular file under a bot's memory folder, by its path inside it. Links are not followed. */
function memoryFiles(bot: BackedUpBot): readonly string[] {
  const root = memoryDirectory(bot.ownFolder);
  const found: string[] = [];
  const visit = (folder: string): void => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) found.push(relative(root, path).split(sep).join("/"));
    }
  };
  visit(root);
  return found;
}

/** The days a bot has a daily snapshot of, the newest first. */
function snapshotDays(home: string, bot: string): readonly string[] {
  try {
    return readdirSync(dayFolder(home, bot))
      .filter((name) => /^\d{4}-\d{2}-\d{2}$/u.test(name) && existsSync(join(dayFolder(home, bot), name, SNAPSHOT_DONE)))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/**
 * Takes today's snapshot of a bot's memory, unless there is one: every file of
 * `memory/` but a damaged one. Drops the snapshots older than
 * `DAILY_KEPT_DAYS` days. True when one was taken.
 */
export function keepDailySnapshot(home: string, bot: BackedUpBot, options: BackupClock = {}): boolean {
  const now = (options.clock ?? Date.now)();
  const today = localDate(now);
  const days = dayFolder(home, bot.id);
  let took = false;
  if (!snapshotDays(home, bot.id).includes(today)) {
    // A day's snapshot counts only once its marker is written, last: one left half made is made again.
    const building = join(days, today);
    rmSync(building, { recursive: true, force: true });
    privateFolder(home, building);
    const root = memoryDirectory(bot.ownFolder);
    for (const path of memoryFiles(bot)) {
      const bytes = readBytes(join(root, ...path.split("/")));
      if (bytes === undefined || isDamaged(bytes)) continue;
      const target = join(building, ...path.split("/"));
      privateFolder(home, dirname(target));
      writePrivate(target, bytes);
      // The copy carries the time it was taken, so it sorts with the backups by the same clock.
      utimesSync(target, now / 1000, now / 1000);
    }
    writePrivate(join(building, SNAPSHOT_DONE), new Uint8Array(0));
    took = true;
  }
  // Today and the days before it, `DAILY_KEPT_DAYS` in all, are kept.
  const oldest = localDate(now - (DAILY_KEPT_DAYS - 1) * 24 * 60 * 60 * 1000);
  for (const day of snapshotDays(home, bot.id)) {
    if (day < oldest) rmSync(join(days, day), { recursive: true, force: true });
  }
  return took;
}

/** A good copy of a memory file: from a backup, or from a daily snapshot. */
interface GoodCopy {
  readonly bytes: Uint8Array;
  readonly at: number;
  readonly from: string;
}

/** The newest copy of a memory file that is not damaged: its backups and the daily snapshots, by time. */
function newestGoodCopy(home: string, bot: string, path: string): GoodCopy | undefined {
  const copies: { readonly file: string; readonly at: number; readonly from: string }[] = [];
  for (const backup of listMemoryBackups(home, bot, path)) {
    copies.push({ file: backup.file, at: backup.at, from: `the backup of ${new Date(backup.at).toISOString()}` });
  }
  for (const day of snapshotDays(home, bot)) {
    const file = join(dayFolder(home, bot), day, ...path.split("/"));
    let at: number;
    try {
      at = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    copies.push({ file, at, from: `the daily snapshot of ${day}` });
  }
  for (const copy of copies.sort((left, right) => right.at - left.at)) {
    const bytes = readBytes(copy.file);
    if (bytes !== undefined && bytes.length > 0 && !isDamaged(bytes)) return { bytes, at: copy.at, from: copy.from };
  }
  return undefined;
}

/**
 * Puts back every damaged file of a bot's memory from its newest good copy,
 * with a line in the server's log; a damaged file with no good copy is left as
 * it is and logged too. Gives the paths put back.
 */
export function repairMemory(home: string, bot: BackedUpBot, log: (line: string) => void): readonly string[] {
  const root = memoryDirectory(bot.ownFolder);
  const repaired: string[] = [];
  for (const path of memoryFiles(bot)) {
    const file = join(root, ...path.split("/"));
    const bytes = readBytes(file);
    if (bytes === undefined || !isDamaged(bytes)) continue;
    const good = newestGoodCopy(home, bot.id, path);
    if (good === undefined) {
      log(`bot ${bot.id}: memory/${path} is damaged and has no good backup, so it is left as it is`);
      continue;
    }
    writeFileAtomicSync(file, good.bytes);
    log(`bot ${bot.id}: memory/${path} was damaged and is put back from ${good.from}`);
    repaired.push(path);
  }
  return repaired;
}

/**
 * What runs before a bot's memory is read at a session's start and before it
 * is written: damaged files put back, then today's snapshot. A failure is
 * logged and stops nothing. Gives the paths put back, which the check after a
 * round is to take as accepted: the server wrote them.
 */
export function keepMemorySafe(
  home: string,
  bot: BackedUpBot,
  log: (line: string) => void,
  options: BackupClock = {},
): readonly string[] {
  let repaired: readonly string[] = [];
  try {
    repaired = repairMemory(home, bot, log);
    keepDailySnapshot(home, bot, options);
  } catch (error) {
    log(`bot ${bot.id}: keeping its memory safe failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return repaired;
}
