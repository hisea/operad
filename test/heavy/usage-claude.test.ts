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
  askClaudeUsage,
  claudeSdkEntry,
  parseClaudeUsage,
  startClaudeSession,
  stopClaudeSession,
} from "../../src/agents/index.ts";
import {
  listEnvCarriers,
  type JobHandle,
  type JobKernel,
} from "../../src/platform/index.ts";
import {
  alive,
  cleanupTempRoots,
  tempRoot,
  waitForGone,
  waitForPid,
} from "../support.ts";

const root = await tempRoot("operad-usage-claude-heavy-");
const fakeClaude = join(root, "claude");
writeFileSync(fakeClaude, "#!/bin/sh\nexit 0\n");
chmodSync(fakeClaude, 0o755);
const FAKE_LAUNCHER = fileURLToPath(new URL("../fixtures/windows-launcher-fake.ts", import.meta.url));

afterAll(cleanupTempRoots);

async function waitForCarrier(marker: string, present: boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = (await listEnvCarriers(CLAUDE_SESSION_MARKER, marker)).length;
    if ((found > 0) === present) return;
    if (Date.now() >= deadline) {
      throw new Error(`marker ${marker} was ${present ? "not found" : "still present"} after ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("the claude usage session", () => {
  test("the home's install is loaded, asks once without a prompt, and leaves no claude behind", async () => {
    const home = await tempRoot("operad-usage-sdk-");
    const project = join(home, "plugins");
    const packageDirectory = join(project, "node_modules", "@anthropic-ai", "claude-agent-sdk");
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "operad-plugins", private: true }));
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
    // reading's own stop is what ends it.
    writeFileSync(
      join(packageDirectory, "index.js"),
      [
        'import { spawn } from "node:child_process";',
        "export const calls = [];",
        "export let promptFirst;",
        "export function query(params) {",
        '  const child = spawn(process.execPath, ["-e", "await Bun.sleep(30_000)"], {',
        "    env: params.options.env,",
        '    stdio: "ignore",',
        "  });",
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
    expect(claudeSdkEntry(home)).toBe(entry);
    const answer = await askClaudeUsage(fakeClaude, 5_000, home);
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
      await waitForCarrier(start?.marker ?? "", false);
      if (start?.child !== undefined) await waitForGone(start.child, 5_000);
    } finally {
      if (start?.child !== undefined && alive(start.child)) process.kill(start.child, "SIGKILL");
    }
  });

  test("a claude that outlives its close is stopped, so no reading leaves one", async () => {
    const marker = `usage-test-${process.pid}-${Date.now()}`;
    const child = Bun.spawn({
      cmd: [process.execPath, "-e", "await Bun.sleep(30_000)"],
      env: { ...process.env, [CLAUDE_SESSION_MARKER]: marker },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const pid = child.pid;
    if (pid === undefined) throw new Error("the slow claude did not start");
    try {
      await waitForCarrier(marker, true);
      await stopClaudeSession(marker);
      expect(await listEnvCarriers(CLAUDE_SESSION_MARKER, marker)).toEqual([]);
      await waitForGone(pid, 5_000);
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
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  taskkillTree(pid: number): boolean {
    try {
      process.kill(pid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  }
}

test("on Windows the reading starts claude in a job and its close ends that job", async () => {
  const script = join(root, "windows-claude.js");
  const pidFile = join(root, "windows-claude.pid");
  writeFileSync(
    script,
    `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n` +
      "setInterval(() => undefined, 1000);\n",
  );
  // A fake SDK that starts claude with the spawn it was handed, records which
  // one that was, and answers one usage request.
  const sdkEntry = join(root, "fake-sdk-windows.mjs");
  writeFileSync(
    sdkEntry,
    [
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
      "  return {",
      "    initializationResult: async () => ({}),",
      "    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({",
      '      subscription_type: "max",',
      "      rate_limits_available: true,",
      "      rate_limits: { five_hour: { utilization: 5 } },",
      "    }),",
      "    close: () => child?.stdin?.end(),",
      "  };",
      "}",
    ].join("\n"),
  );
  const kernel = new FakeKernel();
  const session = await startClaudeSession(
    { sdkEntry, executable: "claude" },
    { platform: "win32", jobKernel: kernel, launcherPath: FAKE_LAUNCHER, warn: () => undefined },
  );
  const pid = await waitForPid(pidFile);
  expect(parseClaudeUsage(await session.askUsage())).toEqual({
    plan: "max",
    windows: [{ label: "5h", usedPercent: 5 }],
  });
  try {
    await session.close();
    // The job is the handle: the close ended it rather than looking up a marker.
    expect([...kernel.jobs.values()].map(({ terminated, closed }) => ({ terminated, closed }))).toEqual([
      { terminated: true, closed: true },
    ]);
  } finally {
    if (alive(pid)) process.kill(pid, "SIGKILL");
    await waitForGone(pid, 5_000);
  }
}, 20_000);
