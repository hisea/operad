/** A fixture waiting for a file ends when the file's folder or its parent is gone. */

import { existsSync } from "node:fs";
import { dirname } from "node:path";

/** The parent this process had when the module loaded, before any fixture could report ready. */
export const initialParent = process.ppid;

/**
 * True once a fixture waiting for `path` should end: its folder or its parent
 * is gone. A process that loaded already orphaned (parent 1) ends at once.
 */
export function waitingEnded(path: string | undefined, parent: number = initialParent): boolean {
  if (path === undefined) return false;
  return !existsSync(dirname(path)) || parent <= 1 || process.ppid !== parent;
}
