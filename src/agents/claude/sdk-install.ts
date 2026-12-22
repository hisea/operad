/**
 * Finds, downloads and loads the Claude Agent SDK.
 *
 * The SDK is not shipped with operad: its licence does not allow that. A
 * source checkout uses the package installed from its lock file, resolved from
 * the server's own folder. Everywhere else the pinned version is fetched from
 * the npm registry the first time a claude session needs it, checked against
 * the lock file's integrity hash, unpacked beside its final folder and renamed
 * into place outside the app. One file lock makes concurrent first sessions
 * share one download. The last failure is kept for `operad doctor`.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { writeJsonAtomicSync, withLockFile } from "../../platform/index.ts";
import { abortError, isRecord, messageOf } from "../../platform/support.ts";

/** The package whose query call the claude worker uses. */
export const CLAUDE_SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";

/** The version pinned by package.json and bun.lock. */
export const CLAUDE_SDK_VERSION = "0.3.319";

/** The tarball's integrity from bun.lock. */
export const CLAUDE_SDK_INTEGRITY =
  "sha512-7X+sh4uZv/u4OL4I4cQvMr9N3NM6FDiuyk829hFylgbrnNwVyiGElWEDWGuO26zwMIxmgpKdPoDILoFIHh1uwA==";

/** The public npm registry; a test points this somewhere local. */
export const CLAUDE_SDK_REGISTRY = "https://registry.npmjs.org";

/** The server's own folder, from which a source checkout resolves the package. */
const SERVER_ROOT = resolve(import.meta.dir, "../../..");

/** The home's project folder that holds packages kept apart from the app. */
const HOME_PLUGIN_PROJECT = "plugins";

/** The file that records the last failed download for `doctor`. */
const FAILURE_FILE = "claude-sdk-error.json";

/** The prefix of a fresh unpack folder beside the final package folder. */
const TEMP_PREFIX = ".claude-agent-sdk-";

/** The line a failed download records for a person. */
export const CLAUDE_SDK_DOWNLOAD_FAILED = "claude could not be started: its files could not be downloaded";

/** The type of the SDK module, for the worker and usage call sites. */
export type ClaudeSdkModule = typeof import("@anthropic-ai/claude-agent-sdk");

/** The SDK's `query` function, the only value the claude worker imports. */
export type ClaudeSdkQuery = ClaudeSdkModule["query"];

/** A failure a person can read in a chat or in `doctor`. */
export class ClaudeSdkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeSdkError";
  }
}

/** The fetch shape the loader uses; a test can supply a plain function. */
export type ClaudeSdkFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** What a load or download can replace; the defaults are the machine's. */
export interface ClaudeSdkOptions {
  /** The server's folder: a source checkout resolves the SDK from here. */
  readonly serverRoot?: string | undefined;
  /** The registry base address; defaults to `CLAUDE_SDK_REGISTRY`. */
  readonly registry?: string | undefined;
  /** The expected tarball integrity; defaults to `CLAUDE_SDK_INTEGRITY`. */
  readonly integrity?: string | undefined;
  /** The fetch call; a test supplies its own. */
  readonly fetch?: ClaudeSdkFetch | undefined;
  /** How a lock waiter waits; a test supplies a clock-free waiter. */
  readonly wait?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
  /** How long a lock waiter waits for a live holder. */
  readonly lockTimeoutMs?: number | undefined;
  /** Ends a waiting or running download when it aborts. */
  readonly signal?: AbortSignal | undefined;
}

/** The folder of the SDK inside an operad home. */
export function homeClaudeSdkDir(home: string): string {
  return join(home, HOME_PLUGIN_PROJECT, "node_modules", CLAUDE_SDK_PACKAGE);
}

/** The file that holds the last failed download for `doctor`. */
function failurePath(home: string): string {
  return join(home, HOME_PLUGIN_PROJECT, FAILURE_FILE);
}

/** The file lock shared by processes that need the SDK. */
function lockPath(home: string): string {
  return join(home, HOME_PLUGIN_PROJECT, "claude-sdk.lock");
}

/**
 * Whether this is a source checkout: the one place that decides it. True when
 * the package resolves from the server's own folder.
 */
export function checkoutClaudeSdkEntry(serverRoot: string = SERVER_ROOT): string | undefined {
  try {
    return Bun.resolveSync(CLAUDE_SDK_PACKAGE, serverRoot);
  } catch {
    return undefined;
  }
}

/** `exports["."]` as a relative file, following the conditions a Bun import uses. */
function entryOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = entryOf(item);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (isRecord(value)) {
    if ("." in value) return entryOf(value["."]);
    for (const key of ["import", "bun", "default"]) {
      if (!(key in value)) continue;
      const found = entryOf(value[key]);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The entry file of a package folder when it is the pinned SDK, else undefined. */
function packageEntry(packageDirectory: string): string | undefined {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
  if (
    !isRecord(manifest) ||
    manifest["name"] !== CLAUDE_SDK_PACKAGE ||
    manifest["version"] !== CLAUDE_SDK_VERSION
  ) {
    return undefined;
  }
  const relative = entryOf(manifest["exports"]);
  if (relative === undefined) return undefined;
  const file = resolve(packageDirectory, relative);
  return file.startsWith(packageDirectory + sep) && existsSync(file) ? file : undefined;
}

/** The entry file the home already holds, if it is the pinned SDK. */
export function installedClaudeSdkEntry(home: string): string | undefined {
  return packageEntry(homeClaudeSdkDir(home));
}

/**
 * The SDK entry that is already there: the checkout's when this is a source
 * checkout, else the home's downloaded copy.
 */
export function claudeSdkEntry(
  home: string | undefined,
  serverRoot: string = SERVER_ROOT,
): string | undefined {
  const checkout = checkoutClaudeSdkEntry(serverRoot);
  if (checkout !== undefined) return checkout;
  return home === undefined ? undefined : installedClaudeSdkEntry(home);
}

/** The last failed download's one line, when one is recorded. */
export function readClaudeSdkFailure(home: string): string | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(failurePath(home), "utf8"));
    if (!isRecord(value) || typeof value["message"] !== "string") return undefined;
    const message = value["message"].trim();
    return message.length === 0 ? undefined : message;
  } catch {
    return undefined;
  }
}

function clearFailure(home: string): void {
  rmSync(failurePath(home), { force: true });
}

function recordFailure(home: string, message: string): void {
  writeJsonAtomicSync(failurePath(home), { message });
}

/** One line safe for a chat or a doctor row. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function failureLine(error: unknown): string {
  if (error instanceof ClaudeSdkError) return oneLine(error.message);
  const reason = oneLine(messageOf(error));
  return `${CLAUDE_SDK_DOWNLOAD_FAILED}${reason.length === 0 ? "" : `: ${reason}`}`;
}

function tarballUrl(registry: string): string {
  const base = registry.endsWith("/") ? registry : `${registry}/`;
  const name = CLAUDE_SDK_PACKAGE.split("/").at(-1) ?? CLAUDE_SDK_PACKAGE;
  return `${base}${CLAUDE_SDK_PACKAGE}/-/${name}-${CLAUDE_SDK_VERSION}.tgz`;
}

function integrityOf(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function cString(block: Uint8Array, start: number, length: number): string {
  const part = block.subarray(start, start + length);
  const end = part.indexOf(0);
  return decodeText(end === -1 ? part : part.subarray(0, end));
}

function tarNumber(block: Uint8Array, start: number, length: number): number {
  const first = block[start] ?? 0;
  if ((first & 0x80) !== 0) {
    let value = 0;
    for (let at = 1; at < length; at += 1) value = value * 256 + (block[start + at] ?? 0);
    return value;
  }
  const text = cString(block, start, length).trim();
  if (text.length === 0) return 0;
  const value = Number.parseInt(text, 8);
  if (!Number.isFinite(value)) throw new ClaudeSdkError("claude's files are not a valid archive");
  return value;
}

function isZeroBlock(block: Uint8Array): boolean {
  for (const byte of block) if (byte !== 0) return false;
  return true;
}

function paxRecords(data: Uint8Array): Record<string, string> {
  const text = decodeText(data);
  const records: Record<string, string> = {};
  let at = 0;
  while (at < text.length) {
    const space = text.indexOf(" ", at);
    if (space === -1) break;
    const length = Number(text.slice(at, space));
    if (!Number.isInteger(length) || length <= 0 || at + length > text.length) break;
    const record = text.slice(space + 1, at + length - 1);
    const equals = record.indexOf("=");
    if (equals > 0) records[record.slice(0, equals)] = record.slice(equals + 1);
    at += length;
  }
  return records;
}

/** A path inside `destination`, after refusing every path that leaves it. */
function entryTarget(destination: string, raw: string): { readonly target: string; readonly relative: string } {
  const slashed = raw.replace(/\\/g, "/");
  if (slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed)) {
    throw new ClaudeSdkError("claude's files hold a path outside their folder");
  }
  let path = slashed;
  while (path.startsWith("./")) path = path.slice(2);
  if (path === "package" || path === "package/") return { target: destination, relative: "" };
  if (path.startsWith("package/")) path = path.slice("package/".length);
  const parts = path.split("/").filter((part) => part.length > 0 && part !== ".");
  if (parts.some((part) => part === "..")) {
    throw new ClaudeSdkError("claude's files hold a path outside their folder");
  }
  const target = resolve(destination, ...parts);
  if (target !== destination && !target.startsWith(destination + sep)) {
    throw new ClaudeSdkError("claude's files hold a path outside their folder");
  }
  return { target, relative: parts.join("/") };
}

/**
 * Unpacks a gzipped npm tarball into a fresh folder, refusing any entry that
 * would leave it. A regular file or a directory is the only entry accepted.
 */
export function extractClaudeSdkArchive(archive: Uint8Array, destination: string): void {
  let bytes: Uint8Array;
  try {
    bytes = gunzipSync(archive);
  } catch {
    throw new ClaudeSdkError("claude's files could not be read");
  }
  mkdirSync(destination, { recursive: true });
  let offset = 0;
  let nextPax: Record<string, string> = {};
  let globalPax: Record<string, string> = {};
  let longName: string | undefined;
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    offset += 512;
    if (isZeroBlock(header)) break;
    const name = cString(header, 0, 100);
    const prefix = cString(header, 345, 155);
    const headerName = prefix.length === 0 ? name : `${prefix}/${name}`;
    const headerSize = tarNumber(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    if (!Number.isSafeInteger(headerSize) || headerSize < 0 || offset + headerSize > bytes.length) {
      throw new ClaudeSdkError("claude's files are not a valid archive");
    }
    const dataStart = offset;
    const headerPadded = (headerSize + 511) & ~511;
    if (type === "x" || type === "g" || type === "L" || type === "K") {
      if (dataStart + headerPadded > bytes.length) {
        throw new ClaudeSdkError("claude's files are not a valid archive");
      }
      const headerData = bytes.subarray(dataStart, dataStart + headerSize);
      offset = dataStart + headerPadded;
      if (type === "x") {
        nextPax = paxRecords(headerData);
      } else if (type === "g") {
        globalPax = { ...globalPax, ...paxRecords(headerData) };
      } else if (type === "L") {
        longName = decodeText(headerData).replace(/\0+$/, "");
      }
      continue;
    }
    const rawPath = nextPax["path"] ?? globalPax["path"] ?? longName ?? headerName;
    const sizeText = nextPax["size"] ?? globalPax["size"];
    const size = sizeText === undefined ? headerSize : Number(sizeText);
    nextPax = {};
    longName = undefined;
    if (!Number.isSafeInteger(size) || size < 0 || dataStart + size > bytes.length) {
      throw new ClaudeSdkError("claude's files are not a valid archive");
    }
    const padded = (size + 511) & ~511;
    if (dataStart + padded > bytes.length) {
      throw new ClaudeSdkError("claude's files are not a valid archive");
    }
    const data = bytes.subarray(dataStart, dataStart + size);
    offset = dataStart + padded;
    const { target, relative } = entryTarget(destination, rawPath);
    if (type === "5") {
      if (relative.length > 0) mkdirSync(target, { recursive: true });
      continue;
    }
    if (type !== "0" && type !== "\0" && type !== "7") {
      throw new ClaudeSdkError("claude's files hold an entry outside their folder");
    }
    if (relative.length === 0) continue;
    mkdirSync(dirname(target), { recursive: true });
    const mode = tarNumber(header, 100, 8) & 0o777;
    writeFileSync(target, data, { mode: mode === 0 ? 0o644 : mode });
    if (mode !== 0) chmodSync(target, mode);
  }
}

function removeOldTemps(parent: string): void {
  let entries: string[];
  try {
    entries = readdirSync(parent);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.startsWith(TEMP_PREFIX)) rmSync(join(parent, entry), { recursive: true, force: true });
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError(signal);
}

/** Ends a promise waiting for an event when the signal aborts. */
function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      reject(abortError(signal));
    };
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      run();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

/** Reads a response body, or ends the wait and cancels it on abort. */
async function responseBytes(response: Response, signal: AbortSignal | undefined): Promise<Uint8Array> {
  if (signal === undefined) return new Uint8Array(await response.arrayBuffer());
  throwIfAborted(signal);
  const body = response.body;
  if (body === null) return new Uint8Array(await raceWithAbort(response.arrayBuffer(), signal));
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await raceWithAbort(reader.read(), signal);
      if (next.done) break;
      chunks.push(next.value);
      total += next.value.byteLength;
    }
    throwIfAborted(signal);
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    if (signal.aborted) throw abortError(signal);
    throw error;
  } finally {
    if (!signal.aborted) reader.releaseLock();
  }
}

async function download(home: string, options: ClaudeSdkOptions): Promise<string> {
  const final = homeClaudeSdkDir(home);
  const parent = dirname(final);
  const signal = options.signal;
  throwIfAborted(signal);
  mkdirSync(parent, { recursive: true });
  removeOldTemps(parent);
  const registry = options.registry ?? CLAUDE_SDK_REGISTRY;
  const fetchImpl = options.fetch ?? fetch;
  const url = tarballUrl(registry);
  const response = await raceWithAbort(signal === undefined ? fetchImpl(url) : fetchImpl(url, { signal }), signal);
  throwIfAborted(signal);
  if (!response.ok) {
    throw new Error(`the registry answered ${response.status}`);
  }
  const archive = await responseBytes(response, signal);
  throwIfAborted(signal);
  if (integrityOf(archive) !== (options.integrity ?? CLAUDE_SDK_INTEGRITY)) {
    throw new ClaudeSdkError("claude's files did not match the expected checksum");
  }
  const fresh = mkdtempSync(join(parent, TEMP_PREFIX));
  try {
    throwIfAborted(signal);
    extractClaudeSdkArchive(archive, fresh);
    throwIfAborted(signal);
    if (packageEntry(fresh) === undefined) {
      throw new ClaudeSdkError("claude's files did not hold the expected package");
    }
    throwIfAborted(signal);
    rmSync(final, { recursive: true, force: true });
    renameSync(fresh, final);
  } catch (error) {
    rmSync(fresh, { recursive: true, force: true });
    throw error;
  }
  const entry = installedClaudeSdkEntry(home);
  if (entry === undefined) throw new ClaudeSdkError("claude's files did not hold the expected package");
  return entry;
}

/**
 * Makes the pinned SDK entry available, downloading it once at first need
 * outside a source checkout. Concurrent callers wait for the one download.
 */
export async function ensureClaudeSdk(
  home: string | undefined,
  options: ClaudeSdkOptions = {},
): Promise<string> {
  const checkout = checkoutClaudeSdkEntry(options.serverRoot);
  if (checkout !== undefined) {
    if (home !== undefined) clearFailure(home);
    return checkout;
  }
  if (home === undefined) {
    throw new ClaudeSdkError(CLAUDE_SDK_DOWNLOAD_FAILED);
  }
  const existing = installedClaudeSdkEntry(home);
  if (existing !== undefined) {
    clearFailure(home);
    return existing;
  }
  return await withLockFile(
    lockPath(home),
    async () => {
      const ready = installedClaudeSdkEntry(home);
      if (ready !== undefined) {
        clearFailure(home);
        return ready;
      }
      clearFailure(home);
      try {
        const entry = await download(home, options);
        clearFailure(home);
        return entry;
      } catch (error) {
        if (options.signal?.aborted === true) throw error;
        const line = failureLine(error);
        recordFailure(home, line);
        throw new ClaudeSdkError(line);
      }
    },
    {
      label: "claude",
      timeoutMs: options.lockTimeoutMs ?? 5 * 60_000,
      ...(options.wait === undefined ? {} : { wait: options.wait }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      onLog: () => undefined,
    },
  );
}

/** Loads an SDK entry file and checks that it exports `query`. */
export async function importClaudeSdk(entry: string): Promise<ClaudeSdkModule> {
  const module: unknown = await import(pathToFileURL(entry).href);
  if (!isRecord(module) || typeof module["query"] !== "function") {
    throw new Error(`${entry} exports no query`);
  }
  return module as unknown as ClaudeSdkModule;
}

/** Makes the SDK available and loads it through the one loader. */
export async function loadClaudeSdk(
  home: string | undefined,
  options: ClaudeSdkOptions = {},
): Promise<ClaudeSdkModule> {
  return await importClaudeSdk(await ensureClaudeSdk(home, options));
}
