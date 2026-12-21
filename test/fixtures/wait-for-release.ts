/**
 * A stand-in for a program that waits for a release file. It ends when the
 * release appears, or when the release file's folder or its parent process is
 * gone, so a killed test worker leaves nothing waiting for a file that will
 * never come.
 */

import { existsSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { waitForChange } from "../../src/platform/index.ts";
import { waitingEnded } from "./waiting.ts";

const [release, ready] = process.argv.slice(2);
if (release === undefined) {
  console.error("usage: wait-for-release <release file> [ready file]");
  process.exit(2);
}
if (ready !== undefined) writeFileSync(ready, `${process.pid}\n`);

while (!existsSync(release)) {
  if (waitingEnded(release)) process.exit(0);
  await waitForChange(dirname(release), basename(release), 100);
}
