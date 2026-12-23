/**
 * Which version of operad runs here: the commit of its source folder. A
 * daemon's copy of the server's code has no git folder; its commit is written
 * beside the code when it is unpacked, in `OPERAD_COMMIT`. Read by the daemon
 * on a worker node: it imports only what Bun itself has.
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { COMMIT } from "./node-crypto.ts";

/** The file that names an unpacked copy's commit. */
export const COMMIT_FILE = "OPERAD_COMMIT";

/** The source folder this code runs from. */
export const SOURCE_ROOT = resolve(import.meta.dir, "../..");

/** The commit of a source folder, or undefined when it cannot be told. */
export function sourceCommit(root: string = SOURCE_ROOT): string | undefined {
  try {
    const written = readFileSync(join(root, COMMIT_FILE), "utf8").trim();
    if (COMMIT.test(written)) return written;
  } catch {
    // Not an unpacked copy: ask git.
  }
  try {
    const done = Bun.spawnSync({ cmd: ["git", "-C", root, "rev-parse", "HEAD"], stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const commit = done.stdout.toString().trim();
    return done.exitCode === 0 && COMMIT.test(commit) ? commit : undefined;
  } catch {
    return undefined;
  }
}

/** The commit as `sourceCommit` reads it, without blocking the process its caller runs in. */
export async function sourceCommitAsync(root: string = SOURCE_ROOT, signal?: AbortSignal): Promise<string | undefined> {
  try {
    const written = await Bun.file(join(root, COMMIT_FILE)).text();
    const trimmed = written.trim();
    if (COMMIT.test(trimmed)) return trimmed;
  } catch {
    // Not an unpacked copy: ask git.
  }
  try {
    const child = Bun.spawn({
      cmd: ["git", "-C", root, "rev-parse", "HEAD"],
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      ...(signal === undefined ? {} : { signal }),
    });
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    const commit = out.trim();
    return code === 0 && COMMIT.test(commit) ? commit : undefined;
  } catch {
    return undefined;
  }
}
