/** A fixture waiting for a file ends when the file's folder or its parent is gone. */

import { existsSync } from "node:fs";
import { dirname } from "node:path";

/** True once a fixture waiting for `path` should end: its folder or its parent is gone. */
export function waitingEnded(path: string | undefined, parent: number): boolean {
  if (path === undefined) return false;
  return !existsSync(dirname(path)) || process.ppid !== parent;
}
