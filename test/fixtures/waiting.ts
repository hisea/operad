/** A fixture waiting for a file ends when the file's folder or its parent is gone. */

import { existsSync } from "node:fs";
import { dirname } from "node:path";

/** Names the variable in which a process that starts a fixture gives its own pid. */
export const STARTER_VARIABLE = "OPERAD_FIXTURE_STARTER";

/** The parent this process had when the module loaded, before any fixture could report ready. */
export const initialParent = process.ppid;

const starter = process.env[STARTER_VARIABLE];
// It names this process's parent only, so a process started from here must not inherit it.
delete process.env[STARTER_VARIABLE];

/**
 * An orphan goes to pid 1 or to a nearer subreaper (a systemd user manager,
 * tini), so only the starter's pid tells every adopter from the starter.
 * Without it, pid 1 is the one adopter known.
 */
const orphanedAtLoad = starter === undefined ? initialParent <= 1 : initialParent !== Number(starter);

/**
 * True once a fixture waiting for `path` should end: its folder or its parent
 * is gone. A process that loaded already orphaned ends at once.
 */
export function waitingEnded(path: string | undefined, parent: number = initialParent): boolean {
  if (path === undefined) return false;
  return !existsSync(dirname(path)) || orphanedAtLoad || process.ppid !== parent;
}
