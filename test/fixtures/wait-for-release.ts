/**
 * A stand-in for a program that waits for a release file. It ends when the
 * release appears, or when the release file's folder or its parent process is
 * gone, so a killed test worker leaves nothing waiting for a file that will
 * never come.
 */

import { existsSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const [release, ready] = process.argv.slice(2);
if (release === undefined) {
  console.error("usage: wait-for-release <release file> [ready file]");
  process.exit(2);
}
if (ready !== undefined) writeFileSync(ready, `${process.pid}\n`);

const parent = process.ppid;
while (!existsSync(release)) {
  if (!existsSync(dirname(release)) || process.ppid !== parent) process.exit(0);
  await Bun.sleep(10);
}
