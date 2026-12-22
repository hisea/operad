import { afterAll, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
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
  waitUntil,
} from "../support.ts";
import { initialParent, STARTER_VARIABLE, waitingEnded } from "./waiting.ts";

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

test("a fixture whose starter is its live parent goes on waiting", async () => {
  const release = join(await tempRoot(), "release");
  const script = [
    `const waiting = await import(${JSON.stringify(WAITING)});`,
    "process.stdout.write(String(waiting.waitingEnded(process.env.WAIT_RELEASE)));",
  ].join("\n");
  const child = Bun.spawn([process.execPath, "-e", script], {
    env: { ...process.env, [STARTER_VARIABLE]: String(process.pid), WAIT_RELEASE: release },
    stdout: "pipe",
    stderr: "inherit",
  });
  expect(await new Response(child.stdout).text()).toBe("false");
});

/**
 * Makes itself a child subreaper (PR_SET_CHILD_SUBREAPER, 36), then starts the
 * host, so the host's orphan is given to this process and not to pid 1.
 */
function subreaperScript(hostScript: string): string {
  return [
    'import { dlopen, FFIType } from "bun:ffi";',
    "const { u64, i32 } = FFIType;",
    'const libc = dlopen("libc.so.6", { prctl: { args: [i32, u64, u64, u64, u64], returns: i32 } });',
    "if (libc.symbols.prctl(36, 1n, 0n, 0n, 0n) !== 0) process.exit(1);",
    `Bun.spawn([process.execPath, "-e", ${JSON.stringify(hostScript)}], { env: { ...process.env }, stdio: ["ignore", "ignore", "ignore"] });`,
    "setInterval(() => undefined, 1000);",
  ].join("\n");
}

/** The state letter and parent pid of a live or unreaped process, from Linux's process files. */
function procStat(pid: number): { readonly state: string; readonly parent: number } {
  const text = readFileSync(join("/proc", String(pid), "stat"), "utf8");
  const [state = "", parent = ""] = text.slice(text.lastIndexOf(")") + 2).split(" ");
  return { state, parent: Number(parent) };
}

/**
 * Starts a waiter from a host, kills the host before the waiter loads the
 * module, and resolves when the waiter has ended. With `subreaper`, the orphan
 * is adopted by a process of this test's, which does not reap it: the waiter
 * has ended once it is a zombie, and is reaped after that process is killed.
 */
async function orphanedAtLoadEnds(subreaper: boolean): Promise<void> {
  const root = await tempRoot();
  const release = join(root, "release");
  const go = join(root, "go");
  const ready = join(root, "ready");
  const hostFile = join(root, "host.pid");
  const pidFile = join(root, "waiter.pid");
  const childScript = [
    'import { existsSync, writeFileSync } from "node:fs";',
    'import { basename, dirname } from "node:path";',
    `import { waitForChange } from ${JSON.stringify(PLATFORM)};`,
    "writeFileSync(process.env.WAIT_READY, String(process.pid));",
    "while (!existsSync(process.env.WAIT_GO)) {",
    "  if (!existsSync(dirname(process.env.WAIT_GO))) process.exit(0);",
    "  await waitForChange(dirname(process.env.WAIT_GO), basename(process.env.WAIT_GO), 100);",
    "}",
    `const waiting = await import(${JSON.stringify(WAITING)});`,
    "if (waiting.waitingEnded(process.env.WAIT_RELEASE)) process.exit(0);",
    "setInterval(() => undefined, 1000);",
  ].join("\n");
  const hostScript = [
    'const { spawn } = require("node:child_process");',
    'const { writeFileSync } = require("node:fs");',
    `const child = spawn(process.execPath, ["-e", ${JSON.stringify(childScript)}], { env: { ...process.env, ${STARTER_VARIABLE}: String(process.pid), WAIT_READY: ${JSON.stringify(ready)}, WAIT_RELEASE: ${JSON.stringify(release)}, WAIT_GO: ${JSON.stringify(go)} }, stdio: "ignore" });`,
    `writeFileSync(${JSON.stringify(hostFile)}, String(process.pid));`,
    `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    "setInterval(() => undefined, 1000);",
  ].join("\n");
  const script = subreaper ? subreaperScript(hostScript) : hostScript;
  const started = Bun.spawn([process.execPath, "-e", script], {
    env: { ...process.env },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const startedPid = checkedPid(started.pid, "the orphan fixture's first process");
  let hostPid: number | undefined;
  let waiterPid: number | undefined;
  try {
    await waitForFile(ready);
    hostPid = await waitForPid(hostFile);
    const waiter = await waitForPid(pidFile);
    waiterPid = waiter;
    process.kill(hostPid, "SIGKILL");
    // Gone means reaped, so the waiter has its new parent by now.
    await waitForGone(hostPid);
    if (subreaper) expect(procStat(waiter).parent).toBe(startedPid);
    writeFileSync(go, "");
    if (subreaper) await waitUntil(() => procStat(waiter).state === "Z", 3_000);
    else await waitForGone(waiter, 3_000);
  } finally {
    // The waiter first: killing its adopter gives it to another process.
    for (const pid of [waiterPid, hostPid, startedPid]) {
      if (pid !== undefined && alive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }
    await started.exited;
    if (waiterPid !== undefined) await waitForGone(waiterPid);
  }
}

test("a fixture already orphaned when its module loads ends at once", async () => {
  await orphanedAtLoadEnds(false);
});

test.skipIf(process.platform !== "linux")(
  "a fixture orphaned to a subreaper when its module loads ends at once",
  async () => {
    await orphanedAtLoadEnds(true);
  },
);
