/**
 * The Claude usage reading's real process path: the home's SDK is loaded, one
 * usage control request is asked without a prompt, and the short session ends
 * with no claude left running. A test uses a fake SDK and a local child process
 * only; no provider is called and no credential is read.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CLAUDE_SDK_PACKAGE,
  CLAUDE_SESSION_MARKER,
  claudeSdkEntry,
  createClaudeAsk,
  parseClaudeUsage,
  startClaudeSession,
  stopClaudeSession,
} from "../../src/agents/index.ts";
import {
  listEnvCarriers,
  type Clock,
  type JobHandle,
  type JobKernel,
} from "../../src/platform/index.ts";
import {
  alive,
  checkedPid,
  cleanupTempRoots,
  manualClock,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
} from "../support.ts";

const FAKE_LAUNCHER = fileURLToPath(new URL("../fixtures/windows-launcher-fake.ts", import.meta.url));

function fakeClaudeIn(root: string): string {
  const path = join(root, "claude");
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
  return path;
}

afterAll(cleanupTempRoots);

describe("the claude usage session", () => {
  test("the SDK entry is loaded, asks once without a prompt, and leaves no claude behind", async () => {
    const root = await tempRoot("operad-usage-claude-heavy-");
    const fakeClaude = fakeClaudeIn(root);
    const home = await tempRoot("operad-usage-sdk-");
    const project = join(home, "plugins");
    const packageDirectory = join(project, "node_modules", "@anthropic-ai", "claude-agent-sdk");
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "operad-plugins", private: true }));
    const exitFile = join(root, "sdk-child.exit");
    writeFileSync(
      join(packageDirectory, "package.json"),
      JSON.stringify({
        name: CLAUDE_SDK_PACKAGE,
        version: "0.3.319",
        type: "module",
        exports: { ".": "./index.js" },
      }),
    );
    // A fake SDK whose close leaves the claude it started running, so the
    // reading's own stop is what ends it. The child blocks on its stdin.
    writeFileSync(
      join(packageDirectory, "index.js"),
      [
        'import { spawn } from "node:child_process";',
        'import { writeFileSync } from "node:fs";',
        "export const calls = [];",
        "export const children = [];",
        "export let promptFirst;",
        "export function query(params) {",
        '  const child = spawn(process.execPath, ["-e", "for await (const _ of Bun.stdin.stream()) {}"], {',
        "    env: params.options.env,",
        '    stdio: ["pipe", "ignore", "ignore"],',
        "  });",
        "  children.push(child);",
        `  child.once("exit", () => writeFileSync(${JSON.stringify(exitFile)}, "gone\\n"));`,
        "  promptFirst =",
        '    typeof params.prompt === "string"',
        '      ? Promise.resolve({ type: "user", content: params.prompt })',
        "      : params.prompt[Symbol.asyncIterator]().next();",
        "  calls.push({",
        "    prompt: typeof params.prompt,",
        "    options: params.options,",
        "    marker: params.options.env.OPERAD_USAGE_CLAUDE,",
        "    child: child.pid,",
        "  });",
        "  return {",
        "    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async (opts) => {",
        "      calls.push({ skipBehaviors: opts.skipBehaviors });",
        '      return { subscription_type: "max", rate_limits_available: true, rate_limits: { five_hour: { utilization: 5 } } };',
        "    },",
        "    close: () => calls.push({ closed: true }),",
        "  };",
        "}",
      ].join("\n"),
    );
    const entry = join(packageDirectory, "index.js");
    expect(claudeSdkEntry(home, root)).toBe(entry);
    const ask = createClaudeAsk(
      (start, clock) => startClaudeSession(start, {}, clock),
      () => Promise.resolve(entry),
    );
    const answer = await ask(fakeClaude, 5_000, home, manualClock());
    expect(parseClaudeUsage(answer)).toEqual({
      plan: "max",
      windows: [{ label: "5h", usedPercent: 5 }],
    });
    const loaded = (await import(pathToFileURL(entry).href)) as {
      calls: {
        prompt?: string;
        options?: Record<string, unknown>;
        marker?: string;
        child?: number;
        skipBehaviors?: boolean;
        closed?: boolean;
      }[];
      promptFirst?: Promise<unknown>;
    };
    const start = loaded.calls[0];
    expect(start?.prompt).toBe("object");
    expect(start?.options?.["persistSession"]).toBe(false);
    expect(start?.options?.["tools"]).toEqual([]);
    // The prompt is an async iterable that never yields: no model is called.
    expect(loaded.promptFirst).toBeDefined();
    expect(await Promise.race([loaded.promptFirst, Promise.resolve("no prompt")])).toBe("no prompt");
    expect(loaded.calls.slice(1)).toEqual([{ skipBehaviors: true }, { closed: true }]);
    expect(start?.marker).toBeString();
    try {
      await waitForFile(exitFile);
      expect(await listEnvCarriers(CLAUDE_SESSION_MARKER, start?.marker ?? "")).toEqual([]);
    } finally {
      if (start?.child !== undefined && alive(start.child)) {
        process.kill(checkedPid(start.child, "the fake claude child"), "SIGKILL");
      }
    }
  });

  test("a claude that outlives its close is stopped, so no reading leaves one", async () => {
    const root = await tempRoot("operad-usage-claude-heavy-");
    const marker = `usage-test-${process.pid}-${crypto.randomUUID()}`;
    const ready = join(root, "slow-claude.ready");
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        "-e",
        `const { writeFileSync } = require("node:fs");\n` +
          `process.on("SIGTERM", () => {});\n` +
          `writeFileSync(${JSON.stringify(ready)}, String(process.pid));\n` +
          "for await (const _ of Bun.stdin.stream()) {}\n" +
          "await new Promise(() => {});\n",
      ],
      env: { ...process.env, [CLAUDE_SESSION_MARKER]: marker },
      stdin: "pipe",
      stdout: "ignore",
      stderr: "ignore",
    });
    const pid = child.pid;
    if (pid === undefined) throw new Error("the slow claude did not start");
    const timers = manualClock();
    let sleeps = 0;
    const clock: Clock = {
      setTimeout: (handler, ms) => timers.setTimeout(handler, ms),
      clearTimeout: (handle) => timers.clearTimeout(handle),
      sleep: async () => {
        sleeps += 1;
        child.kill("SIGKILL");
        await child.exited;
      },
    };
    try {
      expect(await waitForPid(ready)).toBe(pid);
      await stopClaudeSession(marker, clock);
      expect(sleeps).toBe(1);
      await child.exited;
      expect(await listEnvCarriers(CLAUDE_SESSION_MARKER, marker)).toEqual([]);
    } finally {
      if (alive(pid)) child.kill("SIGKILL");
    }
  });
});

/** A job kernel that records what was asked of it, for a Windows test on another system. */
class FakeKernel implements JobKernel {
  readonly jobs = new Map<string, { readonly members: Set<number>; terminated: boolean; closed: boolean }>();

  create(name: string): JobHandle {
    this.jobs.set(name, { members: new Set(), terminated: false, closed: false });
    return { name };
  }

  open(name: string): JobHandle | undefined {
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(job: JobHandle, pid: number): void {
    this.jobs.get(job.name)?.members.add(pid);
  }

  terminate(job: JobHandle): boolean {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.terminated = true;
    return found !== undefined;
  }

  members(job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [...(this.jobs.get(job.name)?.members ?? [])].map((pid) => ({ pid, image: undefined }));
  }

  close(job: JobHandle): void {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.closed = true;
  }

  isProcessLive(pid: number): boolean {
    const valid = checkedPid(pid, "the fake kernel pid");
    try {
      process.kill(valid, 0);
      return true;
    } catch {
      return false;
    }
  }

  taskkillTree(): boolean {
    // The fake kernel cannot end a real tree; the test kills its child itself.
    return true;
  }
}

interface WindowsUsage {
  readonly session: Awaited<ReturnType<typeof startClaudeSession>>;
  readonly kernel: FakeKernel;
  readonly pidFile: string;
  readonly doneFile: string;
}

async function startWindowsUsage(root: string): Promise<WindowsUsage> {
  const script = join(root, "windows-claude.js");
  const pidFile = join(root, "windows-claude.pid");
  const doneFile = join(root, "windows-claude.done");
  writeFileSync(
    script,
    `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n` +
      "for await (const _ of Bun.stdin.stream()) {}\n",
  );
  // A fake SDK that starts claude with the spawn it was handed, records which
  // one that was, and answers one usage request. The launcher exits when its
  // child exits; that exit is the event the test waits for after killing it.
  const sdkEntry = join(root, "fake-sdk-windows.mjs");
  writeFileSync(
    sdkEntry,
    [
      'import { writeFileSync } from "node:fs";',
      "export const calls = [];",
      "export function query(params) {",
      "  calls.push({ spawn: typeof params.options.spawnClaudeCodeProcess });",
      "  const child = params.options.spawnClaudeCodeProcess?.({",
      `    command: ${JSON.stringify(process.execPath)},`,
      `    args: [${JSON.stringify(script)}],`,
      "    cwd: process.cwd(),",
      "    env: { ...process.env },",
      "    signal: new AbortController().signal,",
      "  });",
      `  child?.once("exit", () => writeFileSync(${JSON.stringify(doneFile)}, "gone\\n"));`,
      "  return {",
      "    initializationResult: async () => ({}),",
      "    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({",
      '      subscription_type: "max",',
      "      rate_limits_available: true,",
      "      rate_limits: { five_hour: { utilization: 5 } },",
      "    }),",
      "    close: () => calls.push({ closed: true }),",
      "  };",
      "}",
    ].join("\n"),
  );
  const kernel = new FakeKernel();
  const session = await startClaudeSession(
    { sdkEntry, executable: "claude" },
    { platform: "win32", jobKernel: kernel, launcherPath: FAKE_LAUNCHER, warn: () => undefined },
    manualClock(),
  );
  return { session, kernel, pidFile, doneFile };
}

async function closeWindowsClaude(
  session: Awaited<ReturnType<typeof startClaudeSession>>,
  pid: number | undefined,
  doneFile: string,
): Promise<void> {
  await session.close();
  if (pid === undefined) return;
  if (alive(pid)) {
    process.kill(checkedPid(pid, "the windows claude child"), "SIGTERM");
  }
  await waitForFile(doneFile);
  await waitForGone(pid);
}

test("on Windows the reading starts claude in a job and its close ends that job", async () => {
  const root = await tempRoot("operad-usage-claude-heavy-");
  const { session, kernel, pidFile, doneFile } = await startWindowsUsage(root);
  let pid: number | undefined;
  try {
    pid = await waitForPid(pidFile);
    expect(parseClaudeUsage(await session.askUsage())).toEqual({
      plan: "max",
      windows: [{ label: "5h", usedPercent: 5 }],
    });
    await session.close();
    // The job is the handle: the close ended it rather than looking up a marker.
    expect([...kernel.jobs.values()].map(({ terminated, closed }) => ({ terminated, closed }))).toEqual([
      { terminated: true, closed: true },
    ]);
  } finally {
    await closeWindowsClaude(session, pid, doneFile);
  }
}, 20_000);

test("closing a Windows usage session from a failed test ends its claude", async () => {
  const root = await tempRoot("operad-usage-claude-heavy-");
  const previous = process.env.OPERAD_TEST_ROOT;
  process.env.OPERAD_TEST_ROOT = root;
  let started: WindowsUsage;
  try {
    started = await startWindowsUsage(root);
  } finally {
    if (previous === undefined) delete process.env.OPERAD_TEST_ROOT;
    else process.env.OPERAD_TEST_ROOT = previous;
  }
  const { session, kernel, pidFile, doneFile } = started;
  let pid: number | undefined;
  try {
    pid = await waitForPid(pidFile);
    await closeWindowsClaude(session, pid, doneFile);
    await waitForGone(pid);
    expect(alive(pid)).toBe(false);
    expect([...kernel.jobs.values()].map(({ terminated, closed }) => ({ terminated, closed }))).toEqual([
      { terminated: true, closed: true },
    ]);
  } finally {
    await closeWindowsClaude(session, pid, doneFile).catch(() => undefined);
    if (pid !== undefined && alive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    if (pid !== undefined) {
      await waitForFile(doneFile);
      await waitForGone(pid);
    }
  }
}, 20_000);
