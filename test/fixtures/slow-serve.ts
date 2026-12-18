/** A serve that holds its home's lock and stops slowly: on SIGTERM it waits for a release line. */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomicSync } from "../../src/platform/atomic-write.ts";
import { withLockFile } from "../../src/platform/index.ts";

const [home, readyPath, stoppingPath] = process.argv.slice(2);
if (home === undefined || readyPath === undefined || stoppingPath === undefined) {
  console.error("usage: slow-serve <home> <ready file> <stopping file>");
  process.exit(2);
}

mkdirSync(home, { recursive: true });
const release = Promise.withResolvers<void>();
void (async () => {
  for await (const line of console) {
    if (line.trim() === "release") {
      release.resolve();
      return;
    }
  }
})().catch(() => undefined);

await withLockFile(
  join(home, "serve.lock"),
  async () => {
    process.on("SIGTERM", () => {
      writeFileSync(stoppingPath, String(process.pid));
      process.stdout.write(`stopping ${process.pid}\n`);
    });
    writeJsonAtomicSync(join(home, "serve.json"), {
      pid: process.pid,
      port: 0,
      url: "http://127.0.0.1:1/mcp",
    });
    writeFileSync(readyPath, String(process.pid));
    process.stdout.write(`ready ${process.pid}\n`);
    await release.promise;
    rmSync(join(home, "serve.json"), { force: true });
  },
  { timeoutMs: 0, label: "serve" },
);
process.exit(0);
