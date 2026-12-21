/** A fixture waiting for a file ends when the file's folder or its parent is gone. */

import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

/** The parent this process had when the module loaded, before any fixture could report ready. */
export const initialParent = process.ppid;

/** A process's name as Linux gives it; undefined where there is no /proc, or no such process. */
function nameOf(pid: number): string | undefined {
  try {
    return readFileSync(`/proc/${pid}/comm`, "utf8").trim();
  } catch {
    return undefined;
  }
}

/**
 * True once a fixture waiting for `path` should end: its folder or its parent
 * is gone. A process that loaded already orphaned ends at once: its parent is
 * then pid 1 or, on Linux under a user service, the user's systemd manager.
 */
export function waitingEnded(
  path: string | undefined,
  parent: number = initialParent,
  name: (pid: number) => string | undefined = nameOf,
): boolean {
  if (path === undefined) return false;
  return !existsSync(dirname(path)) || parent <= 1 || process.ppid !== parent || name(parent) === "systemd";
}
