/** Puts the scripted claude where a test's daemon finds it, as `claude`. */

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "scripted-claude.ts");

/** Writes `claude` into `bin`. */
export function installScriptedClaude(bin: string): void {
  mkdirSync(bin, { recursive: true });
  const path = join(bin, "claude");
  writeFileSync(path, `#!/bin/sh\nexec '${process.execPath}' '${SCRIPT}' "$@"\n`);
  chmodSync(path, 0o755);
}
