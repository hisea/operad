/**
 * The server as the desktop app's release build carries it (ADR 0002 D10):
 * a folder with its own Bun, told apart from a source checkout by the
 * `server.json` the packaging writes at its root: `{ "version": "1.2.3" }`.
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const PACKAGED_SERVER_FILE = "server.json";

/** The folder this code runs from. */
export const OWN_ROOT = resolve(import.meta.dir, "../..");

export interface PackagedServer {
  /** The app version the server was packaged with: `major.minor.build`. */
  readonly version: string;
}

const VERSION = /^\d+\.\d+\.\d+$/;

/** Whether `text` is a version a packaged server carries. */
export function isServerVersion(text: string): boolean {
  return VERSION.test(text);
}

/** What `server.json` of `root` says; undefined for a source checkout, or a folder that is not a whole server. */
export function packagedServer(root: string = OWN_ROOT): PackagedServer | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(join(root, PACKAGED_SERVER_FILE), "utf8"));
    if (typeof value !== "object" || value === null) return undefined;
    const version: unknown = Reflect.get(value, "version");
    return typeof version === "string" && isServerVersion(version) ? { version } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The version a server says it is, for a person: a packaged one the app version
 * it was packaged with, a source checkout the first twelve letters of its
 * commit, as `operad doctor` says it. Undefined when neither can be told.
 */
export function saidVersion(root: string, commit: string | undefined): string | undefined {
  return packagedServer(root)?.version ?? commit?.slice(0, 12);
}

/** Negative, zero or positive as version `a` is below, equal to or above `b`. */
export function compareServerVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const difference = (left[at] ?? 0) - (right[at] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The command line of every process of this machine, one each; undefined when they cannot be listed. */
export async function processCommands(): Promise<readonly string[] | undefined> {
  try {
    const child = Bun.spawn({ cmd: ["/bin/ps", "-axww", "-o", "command="], stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return code === 0 ? out.split("\n").filter((line) => line !== "") : undefined;
  } catch {
    return undefined;
  }
}
