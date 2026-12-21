import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JobHandle, JobKernel } from "../../src/platform/index.ts";
import { spawnWatched } from "../../src/agents/claude/worker.ts";
import { checkedPid, cleanupTempRoots, tempRoot, waitForFile, waitForGone, waitForPid } from "../support.ts";

afterAll(cleanupTempRoots);

const FAKE_LAUNCHER = fileURLToPath(new URL("../fixtures/windows-launcher-fake.ts", import.meta.url));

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

  taskkillTree(pid: number): boolean {
    const valid = checkedPid(pid, "the fake kernel pid");
    try {
      process.kill(valid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  }
}

describe("spawnWatched", () => {
  test.skipIf(process.platform === "win32")(
    "the watcher and leftover group children end with the command even when the parent stays alive",
    async () => {
      const root = await tempRoot();
      const pidFile = join(root, "sleep.pid");
      const proc = spawnWatched({
        command: "/bin/sh",
        args: ["-c", `sleep 5 & echo $! > ${pidFile}; exit 0`],
        cwd: root,
        env: { ...process.env },
        signal: new AbortController().signal,
      });
      const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
      const pid = await waitForPid(pidFile);
      await exited;
      await waitForGone(pid, 3_000);
    },
    15_000,
  );

  test("on Windows it starts through the launcher in a job and closes the job when the program exits", async () => {
    const root = await tempRoot();
    const marker = join(root, "started");
    const script = join(root, "claude.js");
    writeFileSync(
      script,
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "yes");\nprocess.exit(0);\n`,
    );
    const kernel = new FakeKernel();
    const proc = spawnWatched(
      {
        command: script,
        args: [],
        cwd: root,
        env: { ...process.env },
        signal: new AbortController().signal,
      },
      { platform: "win32", jobKernel: kernel, launcherPath: FAKE_LAUNCHER, warn: () => undefined },
    );
    const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
    await waitForFile(marker);
    await exited;
    expect(kernel.jobs.size).toBe(1);
    expect([...kernel.jobs.values()][0]?.closed).toBe(true);
  }, 20_000);

  test("on Windows a kill asked of the process ends its job", async () => {
    const root = await tempRoot();
    const marker = join(root, "running");
    const die = join(root, "die");
    const script = join(root, "claude.js");
    writeFileSync(
      script,
      `const fs = require("node:fs");\n` +
        `fs.writeFileSync(${JSON.stringify(marker)}, String(process.pid));\n` +
        // It also ends once its launcher is gone: the test kills the launcher, and a test stopped
        // before it writes `die` must not leave this running for good.
        `const parent = process.ppid;\n` +
        `setInterval(() => { if (fs.existsSync(${JSON.stringify(die)}) || process.ppid !== parent) process.exit(0); }, 10);\n`,
    );
    const kernel = new FakeKernel();
    const proc = spawnWatched(
      {
        command: script,
        args: [],
        cwd: root,
        env: { ...process.env },
        signal: new AbortController().signal,
      },
      { platform: "win32", jobKernel: kernel, launcherPath: FAKE_LAUNCHER, warn: () => undefined },
    );
    const child = proc as ChildProcess;
    const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
    let scriptPid: number | undefined;
    try {
      scriptPid = await waitForPid(marker);
      expect(proc.kill("SIGKILL")).toBe(true);
      expect([...kernel.jobs.values()][0]?.terminated).toBe(true);
      expect([...kernel.jobs.values()][0]?.closed).toBe(true);
    } finally {
      writeFileSync(die, "go");
      await exited;
      if (child.pid !== undefined) {
        try {
          process.kill(checkedPid(child.pid, "the launcher child pid"), "SIGKILL");
        } catch {
          // The launcher already ended.
        }
      }
      if (scriptPid !== undefined) await waitForGone(scriptPid);
    }
  }, 20_000);
});
