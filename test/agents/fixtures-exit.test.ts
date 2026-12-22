import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cleanStandInRoots, standInRoot } from "./stand-in-root.ts";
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

/**
 * Starts `args` under a host of its own, which also writes `input` to it. Once
 * `ready` exists the host is killed; `after` then runs, and the program must be
 * gone within `goneMs`.
 */
async function assertEndsWhenHostKilled(
  root: string,
  args: readonly string[],
  environment: Record<string, string>,
  input: string,
  ready: string,
  goneMs: number,
  after: () => void = () => undefined,
): Promise<void> {
  const pidFile = join(root, "started.pid");
  const hostScript = [
    'const { spawn } = require("node:child_process");',
    'const { writeFileSync } = require("node:fs");',
    `const child = spawn(process.execPath, ${JSON.stringify(args)}, { env: { ...process.env, ...${JSON.stringify(environment)}, ${STARTER_VARIABLE}: String(process.pid) }, cwd: ${JSON.stringify(process.cwd())}, stdio: ["pipe", "ignore", "ignore"] });`,
    `child.stdin.write(${JSON.stringify(input)});`,
    `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    "setInterval(() => undefined, 1000);",
  ].join("\n");
  const host = Bun.spawn([process.execPath, "-e", hostScript], {
    env: { ...process.env },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const hostPid = checkedPid(host.pid, "the host pid");
  let startedPid: number | undefined;
  try {
    await waitForFile(ready);
    startedPid = await waitForPid(pidFile);
    process.kill(hostPid, "SIGKILL");
    await host.exited;
    after();
    await waitForGone(startedPid, goneMs);
  } finally {
    try {
      process.kill(hostPid, "SIGKILL");
    } catch {
      // Already gone.
    }
    if (startedPid !== undefined && alive(startedPid)) {
      try {
        process.kill(startedPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
}

/** Each stand-in that can wait for a release, and where its program is once made under `root`. */
const GATED: readonly (readonly [string, "FAKE_AGY" | "FAKE_GROK" | "FAKE_RADIAN", (root: string) => Promise<string>])[] = [
  ["agy", "FAKE_AGY", async () => FAKE_AGY],
  ["grok", "FAKE_GROK", async () => FAKE_GROK],
  ["radian", "FAKE_RADIAN", async (root) => join(await fakeRadian(root), "radian")],
];

describe("gated fake servers", () => {
  for (const [name, prefix, fixture] of GATED) {
    test(`the gated fake ${name} server ends when its folder or parent is gone`, async () => {
      const folderRoot = await tempRoot();
      const folderMarker = join(folderRoot, "marker");
      const folderEnv = gatedEnv(folderMarker, join(folderRoot, "release"), prefix);
      await assertEndsWhenFolderGone(folderRoot, () => fixture(folderRoot), folderEnv, folderMarker);

      const parentRoot = await tempRoot();
      const marker = join(parentRoot, "marker");
      const environment = gatedEnv(marker, join(parentRoot, "release"), prefix);
      await assertEndsWhenHostKilled(parentRoot, [await fixture(parentRoot)], environment, RPC, marker, 5_000);
    });
  }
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
    const environment = { WAIT_READY: ready, WAIT_RELEASE: join(root, "release") };
    await assertEndsWhenHostKilled(root, ["-e", script], environment, "", ready, 5_000);
  });

  test("it ends when its parent was already gone before it began waiting", async () => {
    const root = await tempRoot();
    const ready = join(root, "ready");
    const go = join(root, "go");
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
    const environment = { WAIT_READY: ready, WAIT_RELEASE: join(root, "release"), WAIT_GO: go };
    await assertEndsWhenHostKilled(root, ["-e", heldScript], environment, "", ready, 3_000, () => writeFileSync(go, ""));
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

test("cleaning up the stand-in folders ends a fake server left by a failed test", async () => {
  const root = await standInRoot();
  const marker = join(root, "started");
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => undefined, 1000);`,
    ],
    { env: { ...process.env }, stdin: "ignore", stdout: "ignore", stderr: "ignore" },
  );
  const pid = checkedPid(child.pid, "the fake server pid");
  try {
    await waitForFile(marker);
    await cleanStandInRoots();
    await waitForGone(pid);
    expect(alive(pid)).toBe(false);
  } finally {
    if (alive(pid)) {
      process.kill(pid, "SIGKILL");
      await child.exited;
    }
  }
});
