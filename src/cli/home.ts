/** Where the server keeps its files, and the port it answers on. */

import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_PORT = 8766;

export type Env = Readonly<Record<string, string | undefined>>;

/** The home folder: `OPERAD_HOME`, else `~/.operad-next` (never the old system's `~/.operad`). */
export function homeOf(env: Env = process.env): string {
  const given = env.OPERAD_HOME;
  return resolve(given !== undefined && given.length > 0 ? given : join(homedir(), ".operad-next"));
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
/** Written while a serve runs: its pid and port. */
export const runFilePath = (home: string): string => join(home, "serve.json");
