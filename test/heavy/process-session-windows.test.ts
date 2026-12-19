import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent, AgentSession } from "../../src/agents/index.ts";
import { listEnvCarriers, WINDOWS_NO_JOB_NOTICE, type JobHandle, type JobKernel } from "../../src/platform/index.ts";
import { createWorkerProcessSession, type WorkerProcessProgram } from "../../src/agents/worker/process-session.ts";
import { alive, checkedPid, cleanupTempRoots, endEnvCarriers, tempRoot, waitForFile, waitForGone, waitForPid } from "../support.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("../fixtures/agent-worker-fake.ts", import.meta.url));
const FAKE_LAUNCHER = fileURLToPath(new URL("../fixtures/windows-launcher-fake.ts", import.meta.url));

class FakeKernel implements JobKernel {
  readonly jobs = new Map<string, { terminated: boolean; closed: boolean }>();

  create(name: string): JobHandle {
    this.jobs.set(name, { terminated: false, closed: false });
    return { name };
  }

  open(name: string): JobHandle | undefined {
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(_job: JobHandle, _pid: number): void {
    // The fake launcher does not join through this stand-in kernel.
  }

  terminate(job: JobHandle): boolean {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.terminated = true;
    return found !== undefined;
  }

  members(_job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [];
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

function program(mode: string, marker?: string): WorkerProcessProgram {
  return { command: process.execPath, args: [FAKE, mode, ...(marker === undefined ? [] : [marker])] };
}

async function runCollect(session: AgentSession): Promise<{
  readonly events: AgentEvent[];
  readonly end: Extract<AgentEvent, { type: "end" }>;
}> {
  const events: AgentEvent[] = [];
  let end: Extract<AgentEvent, { type: "end" }> | undefined;
  for await (const event of session.events) {
    events.push(event);
    if (event.type === "end") end = event;
  }
  if (end === undefined) throw new Error("the session ended without an end event");
  return { events, end };
}

async function stopWorkerSession(
  session: AgentSession,
  running: Promise<unknown>,
  workerPid?: number,
): Promise<void> {
  await session.stop();
  await running;
  if (workerPid !== undefined && alive(workerPid)) {
    try {
      process.kill(checkedPid(workerPid, "the worker pid"), "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

describe("the Windows worker process path", () => {
  test("runs the worker in a job and stops it after the stop line and grace period", async () => {
    const root = await tempRoot();
    const marker = join(root, "cleaned");
    const kernel = new FakeKernel();
    const session = createWorkerProcessSession({
      agent: "claude",
      input: { cwd: process.cwd(), prompt: "hello", access: {} },
      cwd: process.cwd(),
      workerProgram: program("win-cleanup", marker),
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      warn: () => undefined,
    });
    const running = runCollect(session);
    try {
      await waitForFile(`${marker}.started`);
      expect(kernel.jobs.size).toBe(1);
      const job = [...kernel.jobs.values()][0];
      expect(job?.terminated).toBe(false);
      await session.stop();
      const { end } = await running;
      expect(readFileSync(marker, "utf8")).toBe("cleaned");
      expect(end).toMatchObject({ type: "end", reason: "cancelled", sessionId: "win-session" });
      expect(job?.terminated).toBe(true);
      expect(job?.closed).toBe(true);
    } finally {
      await stopWorkerSession(session, running);
    }
  }, 20_000);

  test("logs the launcher fallback notice when no warn callback is given", async () => {
    const kernel = new FakeKernel();
    const messages: string[] = [];
    const previous = console.error;
    console.error = (...args: unknown[]): void => {
      messages.push(args.map(String).join(" "));
    };
    try {
      const session = createWorkerProcessSession({
        agent: "claude",
        input: { cwd: process.cwd(), prompt: "hello", access: {} },
        cwd: process.cwd(),
        env: { FAKE_LAUNCHER_FALLBACK: "1" },
        workerProgram: program("done"),
        platform: "win32",
        jobKernel: kernel,
        launcherPath: FAKE_LAUNCHER,
      });
      const running = runCollect(session);
      try {
        const { end } = await running;
        expect(end.reason).toBe("done");
        expect(messages).toContain(WINDOWS_NO_JOB_NOTICE);
      } finally {
        await stopWorkerSession(session, running);
      }
    } finally {
      console.error = previous;
    }
  }, 20_000);

  test("a worker that ignores the stop line is ended only after the grace period", async () => {
    const root = await tempRoot();
    const marker = join(root, "worker.pid");
    const kernel = new FakeKernel();
    const session = createWorkerProcessSession({
      agent: "pi",
      input: { cwd: process.cwd(), prompt: "hello", access: {} },
      cwd: process.cwd(),
      workerProgram: program("win-ignore", marker),
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      warn: () => undefined,
    });
    const running = runCollect(session);
    let workerPid: number | undefined;
    const job = [...kernel.jobs.values()][0];
    try {
      workerPid = await waitForPid(marker);
      const stopping = session.stop();
      // The stop line was sent, but the job is not ended before the grace passes.
      expect(job?.terminated).toBe(false);
      await stopping;
      const { end } = await running;
      expect(end).toMatchObject({ type: "end", reason: "cancelled" });
      expect(job?.terminated).toBe(true);
      expect(job?.closed).toBe(true);
    } finally {
      await stopWorkerSession(session, running, workerPid);
    }
  }, 20_000);
});

test("stopping a worker session from a failed test ends its worker and launcher", async () => {
  const root = await tempRoot();
  const marker = join(root, "worker.pid");
  const kernel = new FakeKernel();
  const session = createWorkerProcessSession({
    agent: "pi",
    input: { cwd: process.cwd(), prompt: "hello", access: {} },
    cwd: process.cwd(),
    env: { OPERAD_TEST_ROOT: root },
    workerProgram: program("win-ignore", marker),
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
    warn: () => undefined,
  });
  const running = runCollect(session);
  let workerPid: number | undefined;
  try {
    workerPid = await waitForPid(marker);
    expect(await listEnvCarriers("OPERAD_TEST_ROOT", root)).not.toEqual([]);
    await stopWorkerSession(session, running, workerPid);
    await waitForGone(workerPid, 3_000);
    expect(await listEnvCarriers("OPERAD_TEST_ROOT", root)).toEqual([]);
  } finally {
    await stopWorkerSession(session, running, workerPid).catch(() => undefined);
    if (workerPid !== undefined && alive(workerPid)) {
      try {
        process.kill(workerPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    await endEnvCarriers("OPERAD_TEST_ROOT", root);
  }
}, 20_000);
