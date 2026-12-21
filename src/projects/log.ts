/**
 * Check logs. A log keeps its first 2 MB and its last 8 MB; when a command
 * writes more, the middle is cut and one line says how many bytes were cut.
 * Writes go to disk as the command runs, so a long command does not need its
 * whole output in memory.
 */

import {
  appendFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { isMissingFile } from "../platform/support.ts";
import type { Store } from "../store/index.ts";

export interface ProjectLogLocation {
  readonly projectPath: string;
  readonly projectId?: string | undefined;
  readonly logDirectory?: string | undefined;
  readonly home: string;
}

/** Where a project's prepare, check and merge logs go, under the server home. */
export function projectLogDirectory(home: string, project: string): string {
  const root = resolve(home, "logs");
  const directory = resolve(root, safeLogName(project));
  if (dirname(directory) !== root) {
    throw new Error(`project log folder "${project}" is not a folder inside ${root}`);
  }
  return directory;
}

/** A project's log folder from a caller's options, defaulting under the server home. */
export function projectLogDirectoryFor(options: ProjectLogLocation): string {
  if (options.logDirectory !== undefined) return options.logDirectory;
  return projectLogDirectory(options.home, options.projectId ?? basename(options.projectPath));
}

/** The bytes kept from the start of a log. */
export const LOG_HEAD_BYTES = 2 * 1024 * 1024;

/** The bytes kept from the end of a log. */
export const LOG_TAIL_BYTES = 8 * 1024 * 1024;

/** The line put between the kept start and the kept end. */
export function logCutLine(cutBytes: number): string {
  return `[${cutBytes} bytes were cut from this log.]`;
}

export interface CapLogOptions {
  readonly headBytes?: number | undefined;
  readonly tailBytes?: number | undefined;
  /** The original byte count when a streaming writer has already capped the file. */
  readonly totalBytes?: number | undefined;
}

/** The text with its middle cut when it is longer than the head and tail. */
export function capLogText(text: string, options: CapLogOptions = {}): string {
  const headBytes = options.headBytes ?? LOG_HEAD_BYTES;
  const tailBytes = options.tailBytes ?? LOG_TAIL_BYTES;
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= headBytes + tailBytes) return text;
  const cutBytes = bytes.length - headBytes - tailBytes;
  const head = bytes.subarray(0, headBytes).toString("utf8");
  const tail = bytes.subarray(bytes.length - tailBytes).toString("utf8");
  const gapStart = head.endsWith("\n") || head.length === 0 ? "" : "\n";
  const gapEnd = tail.startsWith("\n") || tail.length === 0 ? "" : "\n";
  return `${head}${gapStart}${logCutLine(cutBytes)}${gapEnd}${tail}`;
}

/** Alias for capLogFile, for callers that name check logs directly. */
export const capLog = capLogFile;
export const capCheckLog = capLogFile;
export const CHECK_LOG_HEAD_BYTES = LOG_HEAD_BYTES;
export const CHECK_LOG_TAIL_BYTES = LOG_TAIL_BYTES;

/** Caps a log file on disk; returns the number of bytes cut (0 when under the cap). */
export async function capLogFile(path: string, options: CapLogOptions = {}): Promise<number> {
  const headBytes = options.headBytes ?? LOG_HEAD_BYTES;
  const tailBytes = options.tailBytes ?? LOG_TAIL_BYTES;
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    return 0;
  }
  const limit = headBytes + tailBytes;
  const total = options.totalBytes ?? size;
  if (size <= limit && total <= limit) return 0;
  if (size <= limit) return 0;
  const cutBytes = Math.max(1, total - limit);
  const handle = await open(path, "r");
  let head: Buffer;
  let tail: Buffer;
  try {
    head = Buffer.allocUnsafe(headBytes);
    tail = Buffer.allocUnsafe(tailBytes);
    await readFully(handle, head, 0);
    await readFully(handle, tail, size - tailBytes);
  } finally {
    await handle.close();
  }
  const headText = head.toString("utf8");
  const tailText = tail.toString("utf8");
  const gapStart = headText.endsWith("\n") || headText.length === 0 ? "" : "\n";
  const gapEnd = tailText.startsWith("\n") || tailText.length === 0 ? "" : "\n";
  const marker = `${gapStart}${logCutLine(cutBytes)}${gapEnd}`;
  const temporary = join(
    dirname(path),
    `.${basename(path)}.cap-${process.pid}-${crypto.randomUUID()}`,
  );
  try {
    await writeFile(temporary, Buffer.concat([head, Buffer.from(marker, "utf8"), tail]));
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  return cutBytes;
}

async function readFully(
  handle: Awaited<ReturnType<typeof open>>,
  buffer: Buffer,
  position: number,
): Promise<void> {
  let read = 0;
  while (read < buffer.length) {
    const { bytesRead } = await handle.read(
      buffer,
      read,
      buffer.length - read,
      position + read,
    );
    if (bytesRead === 0) break;
    read += bytesRead;
  }
}

/** A logger for one check or prepare run. */
export interface ProjectLogger {
  readonly path: string;
  write(text: string): Promise<string>;
  /** Caps the file now and returns the bytes cut. */
  cap(): Promise<number>;
  /** The logical bytes written so far, including those later cut. */
  writtenBytes?(): number;
  /** The logical output written at or after `offset`, even after the file was capped. */
  readFrom?(offset: number): Promise<string>;
}

/** A name safe for a log file or folder, bounded so a long task id cannot break the filesystem. */
export function safeLogName(name: string): string {
  if (
    name.length > 0 &&
    name.length <= 100 &&
    /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name) &&
    name === name.toLowerCase() &&
    !/-[0-9a-f]{8,}$/.test(name)
  ) {
    return name;
  }
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, "_");
  const safe = cleaned.replace(/^\.+/, (dots) => "_".repeat(dots.length)) || "_";
  const hash = createHash("sha256").update(name).digest("hex").slice(0, 16);
  return `${safe.slice(0, 90)}-${hash}`;
}
/**
 * Creates a log file under `directory` and returns a writer that appends to it
 * and caps it when it grows past the head and tail limits.
 */
export async function createProjectLogger(
  directory: string,
  name: string,
  options: CapLogOptions = {},
): Promise<ProjectLogger> {
  await mkdir(directory, { recursive: true });
  const safe = safeLogName(name);
  const path = join(directory, `${safe}.log`);
  await writeFile(path, "");
  const headBytes = options.headBytes ?? LOG_HEAD_BYTES;
  const tailBytes = options.tailBytes ?? LOG_TAIL_BYTES;
  const limit = headBytes + tailBytes;
  const autoCapEvery = Math.max(limit * 4, 1024);
  let written = 0;
  let lastCappedWritten = 0;
  let capped = false;
  let chain: Promise<void> = Promise.resolve();
  const capNow = async (): Promise<number> => {
    if (written <= limit && !capped) return 0;
    if (capped && written === lastCappedWritten) return 0;
    const cut = await capLogFile(path, { ...options, totalBytes: written });
    lastCappedWritten = written;
    capped = true;
    return cut;
  };
  const cap = (): Promise<number> => {
    const next = chain.then(capNow);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const readFrom = async (offset: number): Promise<string> => {
    if (offset >= written) return "";
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch {
      return "";
    }
    if (!capped) {
      const start = Math.max(0, Math.min(offset, bytes.length));
      return bytes.subarray(start).toString("utf8");
    }
    const logicalTailStart = Math.max(0, lastCappedWritten - tailBytes);
    if (offset >= logicalTailStart) {
      const fileStart = Math.max(0, bytes.length - (written - offset));
      return bytes.subarray(fileStart).toString("utf8");
    }
    if (offset < headBytes) {
      return bytes.subarray(Math.max(0, offset)).toString("utf8");
    }
    // The requested output starts in the cut middle: return the kept tail and
    // the marker before it.
    return bytes.subarray(Math.min(headBytes, bytes.length)).toString("utf8");
  };
  return {
    path,
    write(text: string): Promise<string> {
      const next = chain.then(async () => {
        await mkdir(dirname(path), { recursive: true });
        await appendFile(path, text, "utf8");
        written += Buffer.byteLength(text, "utf8");
        if (written > limit && written - lastCappedWritten >= autoCapEvery) {
          await capNow();
        }
      });
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next.then(() => path);
    },
    cap,
    writtenBytes: () => written,
    readFrom,
  };
}

/** Deletes the logs a task's own prepare, check, link and merge runs wrote in a log folder. */
export async function removeTaskLogs(directory: string, taskId: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (isMissingFile(error)) return;
    throw error;
  }
  const id = safeLogName(taskId);
  const prefixes = [`task-${id}-`, `merge-${id}-`, `${id}-`];
  for (const name of names) {
    if (prefixes.some((prefix) => name.startsWith(prefix))) await rm(join(directory, name), { force: true });
  }
}

/** The store object kind that names the tasks a shared merge log is about, by log name. */
export const BATCH_LOG_TYPE = "merge-batch-log";

/** Records whose log a merge of several tasks writes, so it can go when all of them have. */
export function noteBatchLog(store: Store, logName: string, taskIds: readonly string[]): void {
  const held = store.get(BATCH_LOG_TYPE, logName)?.data["tasks"];
  const before = Array.isArray(held) ? held.filter((id): id is string => typeof id === "string") : [];
  store.put(BATCH_LOG_TYPE, logName, { tasks: [...new Set([...before, ...taskIds])] }, "projects:batch-log");
}

/** Takes a removed task out of the shared merge logs; a log no task is left of is deleted. */
export async function removeBatchLogs(store: Store, directory: string, taskId: string): Promise<void> {
  const found: { readonly name: string; readonly left: readonly string[] }[] = [];
  let cursor: string | undefined;
  do {
    const page = store.list(BATCH_LOG_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
    for (const object of page.objects) {
      const held = object.data["tasks"];
      if (!Array.isArray(held) || !held.includes(taskId)) continue;
      found.push({ name: object.id, left: held.filter((id): id is string => typeof id === "string" && id !== taskId) });
    }
    cursor = page.next;
  } while (cursor !== undefined);
  for (const { name, left } of found) {
    if (left.length > 0) {
      store.put(BATCH_LOG_TYPE, name, { tasks: [...left] }, "projects:batch-log");
      continue;
    }
    const safe = safeLogName(name);
    let files: string[] = [];
    try {
      files = await readdir(directory);
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
    for (const file of files) {
      if (file === `${safe}.log` || file.startsWith(`${safe}-`)) await rm(join(directory, file), { force: true });
    }
    store.purge([{ type: BATCH_LOG_TYPE, id: name }], "projects:expired");
  }
}
