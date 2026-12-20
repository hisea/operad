/** A marker written whole: its text goes to a file beside it, then is renamed into place. */

import { renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** What a marker write may observe before its rename. */
export interface WriteMarkerOptions {
  /** Called once the marker's text is complete, before the marker appears. */
  readonly beforeRename?: ((temporary: string, path: string) => void) | undefined;
}

/**
 * Writes a test marker whole. A reader that waits for the marker to exist sees
 * either its old text or its new text, never an empty or half-written file.
 */
export function writeMarker(
  path: string,
  text: string,
  options: WriteMarkerOptions = {},
): void {
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.part`);
  try {
    writeFileSync(temporary, text);
    options.beforeRename?.(temporary, path);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
