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
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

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
  const safe = name.replace(/[^A-Za-z0-9._-]/g, "_");
  const path = join(directory, `${safe}.log`);
  await writeFile(path, "");
  const limit = (options.headBytes ?? LOG_HEAD_BYTES) + (options.tailBytes ?? LOG_TAIL_BYTES);
  let written = 0;
  let chain: Promise<void> = Promise.resolve();
  const cap = (): Promise<number> => {
    const next = chain.then(async () => {
      let size = 0;
      try {
        size = (await stat(path)).size;
      } catch {
        return 0;
      }
      if (size <= limit && written <= limit) return 0;
      return capLogFile(path, { ...options, totalBytes: written });
    });
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  return {
    path,
    write(text: string): Promise<string> {
      const next = chain.then(async () => {
        await mkdir(dirname(path), { recursive: true });
        await appendFile(path, text, "utf8");
        written += Buffer.byteLength(text, "utf8");
        let size = 0;
        try {
          size = (await stat(path)).size;
        } catch {
          size = 0;
        }
        if (size > limit || written > limit) {
          await capLogFile(path, { ...options, totalBytes: written });
        }
      });
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next.then(() => path);
    },
    cap,
  };
}
