/** Where the server keeps its files, and the port it answers on. */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_PORT = 8766;

export type Env = Readonly<Record<string, string | undefined>>;

/** The home folder: `OPERAD_HOME`, else `~/.operad`. */
export function homeOf(env: Env = process.env): string {
  const given = env.OPERAD_HOME;
  return resolve(given !== undefined && given.length > 0 ? given : join(homedir(), ".operad"));
}

/** What this server writes at the top of its home; any one of them marks a home as this server's. */
const OWN_FILES = [
  "store.sqlite",
  "serve.json",
  "projects.json",
  "agents.json",
  "bots.json",
  "listen.json",
  "tailnet.json",
  "telegram.json",
  "worker-nodes.json",
] as const;

/**
 * True when the folder is the earlier operad's home: it has that system's
 * `config.json` (this server never writes one there) and none of this
 * server's own files. Only reads.
 */
export function isEarlierOperadHome(home: string): boolean {
  if (!existsSync(join(home, "config.json"))) return false;
  return !OWN_FILES.some((name) => existsSync(join(home, name)));
}

/** The one line `serve` and `doctor` give for such a folder, or undefined when it is fine. */
export function earlierHomeRefusal(home: string): string | undefined {
  return isEarlierOperadHome(home)
    ? `${home} belongs to the earlier operad; move that folder aside before starting this one`
    : undefined;
}

/** The port: `OPERAD_PORT`, else 8766. */
export function portOf(env: Env = process.env): number {
  const given = env.OPERAD_PORT;
  if (given === undefined || given.length === 0) return DEFAULT_PORT;
  const port = Number(given);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`OPERAD_PORT must be a port number, not "${given}"`);
  }
  return port;
}

export const storePath = (home: string): string => join(home, "store.sqlite");
export const lockPath = (home: string): string => join(home, "serve.lock");
/** Where what the server keeps only for looking back is compressed to. No session reads or writes it. */
export const archivePath = (home: string): string => join(home, "archive");
/** Written while a serve runs: its pid and port. */
export const runFilePath = (home: string): string => join(home, "serve.json");

/** What `serve.json` holds while a serve runs. */
export interface RunFile {
  readonly pid: number;
  readonly port: number;
  readonly url: string;
  /** When the server started, in milliseconds; absent from an older server. */
  readonly startedAt?: number | undefined;
  /** The version (commit) the server runs; absent from an older server. */
  readonly version?: string | undefined;
}

/** Reads a run file's text, or undefined when it is not one this serve wrote. */
export function readRunFile(text: string): RunFile | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const { pid, port, url, startedAt, version } = value as Record<string, unknown>;
    if (typeof pid !== "number" || typeof port !== "number" || typeof url !== "string") return undefined;
    return {
      pid,
      port,
      url,
      ...(typeof startedAt === "number" && Number.isFinite(startedAt) ? { startedAt } : {}),
      ...(typeof version === "string" && version.length > 0 ? { version } : {}),
    };
  } catch {
    return undefined;
  }
}
