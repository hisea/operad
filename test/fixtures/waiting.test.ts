import { afterAll, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  alive,
  checkedPid,
  cleanupTempRoots,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
} from "../support.ts";
import { initialParent, waitingEnded } from "./waiting.ts";

afterAll(cleanupTempRoots);

const WAITING = pathToFileURL(join(import.meta.dir, "waiting.ts")).href;
const PLATFORM = pathToFileURL(join(import.meta.dir, "../../src/platform/index.ts")).href;

test("a fixture waiting for a file ends when its folder or its parent is gone", async () => {
  const root = await tempRoot();
  const release = join(root, "release");
  expect(waitingEnded(release, initialParent)).toBe(false);
  expect(waitingEnded(release)).toBe(false);
  expect(waitingEnded(release, initialParent + 1)).toBe(true);
  rmSync(root, { recursive: true, force: true });
  expect(waitingEnded(release, initialParent)).toBe(true);
});

test("a fixture whose parent is the systemd that takes in orphans ends at once", async () => {
  const release = join(await tempRoot(), "release");
  expect(waitingEnded(release, initialParent, () => "systemd")).toBe(true);
  expect(waitingEnded(release, initialParent, () => "bun")).toBe(false);
});

test("a fixture already orphaned when its module loads ends at once", async () => {
  const root = await tempRoot();
  const release = join(root, "release");
  const go = join(root, "go");
  const ready = join(root, "ready");
  const pidFile = join(root, "waiter.pid");
  const childScript = [
    'import { existsSync, writeFileSync } from "node:fs";',
    'import { basename, dirname } from "node:path";',
    `import { waitForChange } from ${JSON.stringify(PLATFORM)};`,
    "writeFileSync(process.env.WAIT_READY, String(process.pid));",
    "while (!existsSync(process.env.WAIT_GO)) {",
    "  await waitForChange(dirname(process.env.WAIT_GO), basename(process.env.WAIT_GO), 100);",
    "}",
    `const waiting = await import(${JSON.stringify(WAITING)});`,
    "if (waiting.waitingEnded(process.env.WAIT_RELEASE)) process.exit(0);",
    "setInterval(() => undefined, 1000);",
  ].join("\n");
  const hostScript = [
    'const { spawn } = require("node:child_process");',
    'const { writeFileSync } = require("node:fs");',
    `const child = spawn(process.execPath, ["-e", ${JSON.stringify(childScript)}], { env: { ...process.env, WAIT_READY: ${JSON.stringify(ready)}, WAIT_RELEASE: ${JSON.stringify(release)}, WAIT_GO: ${JSON.stringify(go)} }, stdio: "ignore" });`,
    `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    "setInterval(() => undefined, 1000);",
  ].join("\n");
  const host = Bun.spawn([process.execPath, "-e", hostScript], {
    env: { ...process.env },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const hostPid = checkedPid(host.pid, "the orphan fixture host pid");
  let waiterPid: number | undefined;
  try {
    await waitForFile(ready);
    waiterPid = await waitForPid(pidFile);
    process.kill(hostPid, "SIGKILL");
    await host.exited;
    writeFileSync(go, "");
    await waitForGone(waiterPid, 3_000);
  } finally {
    try {
      process.kill(hostPid, "SIGKILL");
    } catch {
      // Already gone.
    }
    if (waiterPid !== undefined && alive(waiterPid)) {
      try {
        process.kill(waiterPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
});
