import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fakeRadian } from "./radian/support.ts";
import { fakeSpawn } from "./claude/fake-claude.ts";
import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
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
import { STARTER_VARIABLE } from "../fixtures/waiting.ts";

afterAll(cleanupTempRoots);

const FAKE_AGY = fileURLToPath(new URL("./agy/fake-agy-acp-server.ts", import.meta.url));
const FAKE_GROK = fileURLToPath(new URL("./grok/fake-grok-acp-server.ts", import.meta.url));
const SUPPORT = pathToFileURL(join(import.meta.dir, "support.ts")).href;
const PLATFORM = pathToFileURL(join(import.meta.dir, "../../src/platform/index.ts")).href;

const RPC = [
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/w", mcpServers: [] } }),
  JSON.stringify({
    jsonrpc: "2.0",
    id: 3,
    method: "session/prompt",
    params: { sessionId: "s", prompt: [{ type: "text", text: "hello" }] },
  }),
  "",
].join("\n");

function gatedEnv(marker: string, release: string, prefix: "FAKE_AGY" | "FAKE_GROK" | "FAKE_RADIAN"): Record<string, string> {
  return {
    [`${prefix}_MODE`]: "gated",
    [`${prefix}_MARKER`]: marker,
    [`${prefix}_RELEASE`]: release,
  };
}

async function assertEndsWhenFolderGone(
  root: string,
  fixture: () => Promise<string>,
  environment: Record<string, string>,
  marker: string,
): Promise<void> {
  const path = await fixture();
  const child = Bun.spawn([process.execPath, path], {
    env: { ...process.env, ...environment },
    cwd: process.cwd(),
    stdin: "pipe",
    stdout: "ignore",
    stderr: "ignore",
  });
  const pid = checkedPid(child.pid, "the gated fixture pid");
  try {
    child.stdin.write(RPC);
    await waitForFile(marker);
    rmSync(root, { recursive: true, force: true });
    await waitForGone(pid, 3_000);
    expect(await child.exited).toBe(0);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
      await child.exited;
    }
  }
}

async function assertEndsWhenParentGone(
  root: string,
  fixture: string,
  environment: Record<string, string>,
  marker: string,
): Promise<void> {
  const pidFile = join(root, "fixture.pid");
  const hostScript = [
    'const { spawn } = require("node:child_process");',
    'const { writeFileSync } = require("node:fs");',
    `const child = spawn(process.execPath, [${JSON.stringify(fixture)}], { env: { ...process.env, ...${JSON.stringify(environment)}, ${STARTER_VARIABLE}: String(process.pid) }, cwd: ${JSON.stringify(process.cwd())}, stdio: ["pipe", "ignore", "ignore"] });`,
    `child.stdin.write(${JSON.stringify(RPC)});`,
    `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    "setInterval(() => undefined, 1000);",
  ].join("\n");
  const host = Bun.spawn([process.execPath, "-e", hostScript], {
    env: { ...process.env },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const hostPid = checkedPid(host.pid, "the fixture host pid");
  let fixturePid: number | undefined;
  try {
    await waitForFile(marker);
    fixturePid = await waitForPid(pidFile);
    process.kill(hostPid, "SIGKILL");
    await host.exited;
    await waitForGone(fixturePid, 5_000);
  } finally {
    try {
      process.kill(hostPid, "SIGKILL");
    } catch {
      // Already gone.
    }
    if (fixturePid !== undefined && alive(fixturePid)) {
      try {
        process.kill(fixturePid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
}

describe("gated fake servers", () => {
  test("the gated fake agy server ends when its folder or parent is gone", async () => {
    const folderRoot = await tempRoot();
    const folderMarker = join(folderRoot, "marker");
    const folderRelease = join(folderRoot, "release");
    const folderEnv = gatedEnv(folderMarker, folderRelease, "FAKE_AGY");
    await assertEndsWhenFolderGone(folderRoot, async () => FAKE_AGY, folderEnv, folderMarker);

    const parentRoot = await tempRoot();
    const parentMarker = join(parentRoot, "marker");
    const parentRelease = join(parentRoot, "release");
    await assertEndsWhenParentGone(
      parentRoot,
      FAKE_AGY,
      gatedEnv(parentMarker, parentRelease, "FAKE_AGY"),
      parentMarker,
    );
  });

  test("the gated fake grok server ends when its folder or parent is gone", async () => {
    const folderRoot = await tempRoot();
    const folderMarker = join(folderRoot, "marker");
    const folderRelease = join(folderRoot, "release");
    const folderEnv = gatedEnv(folderMarker, folderRelease, "FAKE_GROK");
    await assertEndsWhenFolderGone(folderRoot, async () => FAKE_GROK, folderEnv, folderMarker);

    const parentRoot = await tempRoot();
    const parentMarker = join(parentRoot, "marker");
    const parentRelease = join(parentRoot, "release");
    await assertEndsWhenParentGone(
      parentRoot,
      FAKE_GROK,
      gatedEnv(parentMarker, parentRelease, "FAKE_GROK"),
      parentMarker,
    );
  });

  test("the gated fake radian server ends when its folder or parent is gone", async () => {
    const folderRoot = await tempRoot();
    const folderMarker = join(folderRoot, "marker");
    const folderRelease = join(folderRoot, "release");
    const folderEnv = gatedEnv(folderMarker, folderRelease, "FAKE_RADIAN");
    await assertEndsWhenFolderGone(folderRoot, async () => {
      const directory = await fakeRadian(folderRoot);
      return join(directory, "radian");
    }, folderEnv, folderMarker);

    const parentRoot = await tempRoot();
    const parentMarker = join(parentRoot, "marker");
    const parentRelease = join(parentRoot, "release");
    const directory = await fakeRadian(parentRoot);
    await assertEndsWhenParentGone(
      parentRoot,
      join(directory, "radian"),
      gatedEnv(parentMarker, parentRelease, "FAKE_RADIAN"),
      parentMarker,
    );
  });
});

describe("the release wait helper", () => {
  const script = [
    'import { writeFileSync } from "node:fs";',
    `import { waitForRelease } from ${JSON.stringify(SUPPORT)};`,
    "writeFileSync(process.env.WAIT_READY, String(process.pid));",
    "await waitForRelease(process.env.WAIT_RELEASE);",
  ].join("\n");

  test("it ends when the release file's folder is gone", async () => {
    const root = await tempRoot();
    const ready = join(root, "ready");
    const release = join(root, "release");
    const child = Bun.spawn([process.execPath, "-e", script], {
      env: { ...process.env, [STARTER_VARIABLE]: String(process.pid), WAIT_READY: ready, WAIT_RELEASE: release },
      cwd: process.cwd(),
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const pid = checkedPid(child.pid, "the release waiter pid");
    try {
      await waitForFile(ready);
      rmSync(root, { recursive: true, force: true });
      await waitForGone(pid, 3_000);
      expect(await child.exited).toBe(0);
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });

  test("it ends when its parent is gone", async () => {
    const root = await tempRoot();
    const ready = join(root, "ready");
    const release = join(root, "release");
    const pidFile = join(root, "waiter.pid");
    const hostScript = [
      'const { spawn } = require("node:child_process");',
      'const { writeFileSync } = require("node:fs");',
      `const child = spawn(process.execPath, ["-e", ${JSON.stringify(script)}], { env: { ...process.env, ${STARTER_VARIABLE}: String(process.pid), WAIT_READY: ${JSON.stringify(ready)}, WAIT_RELEASE: ${JSON.stringify(release)} }, stdio: "ignore" });`,
      `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      "setInterval(() => undefined, 1000);",
    ].join("\n");
    const host = Bun.spawn([process.execPath, "-e", hostScript], {
      env: { ...process.env },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const hostPid = checkedPid(host.pid, "the waiter host pid");
    let waiterPid: number | undefined;
    try {
      await waitForFile(ready);
      waiterPid = await waitForPid(pidFile);
      process.kill(hostPid, "SIGKILL");
      await host.exited;
      await waitForGone(waiterPid, 5_000);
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

  test("it ends when its parent was already gone before it began waiting", async () => {
    const root = await tempRoot();
    const ready = join(root, "ready");
    const release = join(root, "release");
    const go = join(root, "go");
    const pidFile = join(root, "waiter.pid");
    const heldScript = [
      'import { existsSync, writeFileSync } from "node:fs";',
      'import { basename, dirname } from "node:path";',
      `import { waitForChange } from ${JSON.stringify(PLATFORM)};`,
      `import { waitForRelease } from ${JSON.stringify(SUPPORT)};`,
      "writeFileSync(process.env.WAIT_READY, String(process.pid));",
      "while (!existsSync(process.env.WAIT_GO)) {",
      "  if (!existsSync(dirname(process.env.WAIT_GO))) process.exit(0);",
      "  await waitForChange(dirname(process.env.WAIT_GO), basename(process.env.WAIT_GO), 100);",
      "}",
      "await waitForRelease(process.env.WAIT_RELEASE);",
    ].join("\n");
    const hostScript = [
      'const { spawn } = require("node:child_process");',
      'const { writeFileSync } = require("node:fs");',
      `const child = spawn(process.execPath, ["-e", ${JSON.stringify(heldScript)}], { env: { ...process.env, ${STARTER_VARIABLE}: String(process.pid), WAIT_READY: ${JSON.stringify(ready)}, WAIT_RELEASE: ${JSON.stringify(release)}, WAIT_GO: ${JSON.stringify(go)} }, stdio: "ignore" });`,
      `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      "setInterval(() => undefined, 1000);",
    ].join("\n");
    const host = Bun.spawn([process.execPath, "-e", hostScript], {
      env: { ...process.env },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const hostPid = checkedPid(host.pid, "the waiter host pid");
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
});

describe("the fake claude wait step", () => {
  test("ends when the wait file's folder is gone", async () => {
    const root = await tempRoot();
    const release = join(root, "release");
    const record = join(root, "record.jsonl");
    const script = { steps: [{ wait: release }] };
    const spawn = fakeSpawn(script, record);
    const options: SpawnOptions = {
      command: "claude",
      args: ["--print"],
      env: { ...process.env },
      signal: new AbortController().signal,
    };
    const fake = spawn(options);
    const exited = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>(
      (resolve) => {
        fake.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
          resolve({ code, signal });
        });
      },
    );
    fake.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: "hi" } })}\n`);
    await waitUntil(() => {
      try {
        return readFileSync(record, "utf8").includes('"user"');
      } catch {
        return false;
      }
    });
    rmSync(root, { recursive: true, force: true });
    await waitUntil(() => fake.exitCode !== null || fake.signalCode !== null, 2_000);
    expect(await exited).toEqual({ code: 0, signal: null });
  });
});
