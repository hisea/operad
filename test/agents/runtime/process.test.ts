import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentProcess } from "../../../src/agents/runtime/process.ts";
import { AcpUpdateTracker } from "../../../src/agents/acp/session.ts";
import { SessionRuntime } from "../../../src/agents/runtime/session.ts";
import type { AgentEvent } from "../../../src/agents/index.ts";
import type { JobHandle, JobKernel } from "../../../src/platform/index.ts";
import { checkedPid, cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

class FakeKernel implements JobKernel {
  readonly jobs = new Map<string, { terminated: boolean; closed: boolean }>();
  readonly taskkills: number[] = [];

  create(name: string): JobHandle {
    this.jobs.set(name, { terminated: false, closed: false });
    return { name };
  }

  open(name: string): JobHandle | undefined {
    return this.jobs.has(name) ? { name } : undefined;
  }

  assign(_job: JobHandle, _pid: number): void {}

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
    this.taskkills.push(pid);
    const valid = checkedPid(pid, "the fake kernel pid");
    try {
      process.kill(valid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  }
}

const FAKE_LAUNCHER = fileURLToPath(
  new URL("../../fixtures/windows-launcher-fake.ts", import.meta.url),
);

describe("the process runtime", () => {
  test("stdout and stderr are decoded independently across split multibyte characters", async () => {
    const root = await tempRoot();
    const lines: string[] = [];
    const proc = new AgentProcess({
      program: process.execPath,
      args: [
        "-e",
        [
          "process.stdout.write(Buffer.from([0xe4]));",
          "process.stderr.write('an error between the bytes');",
          "setImmediate(() => {",
          "  process.stdout.write(Buffer.from([0xb8, 0xad]));",
          "  process.stdout.write('\\n');",
          "});",
        ].join("\n"),
      ],
      cwd: root,
      onLine: (line) => {
        lines.push(line);
      },
    });
    const exit = await proc.done;
    expect(exit.spawnError).toBeUndefined();
    expect(lines).toEqual(["中"]);
    expect(exit.stderrTail).toContain("an error between the bytes");
  });

  test("stdout is drained before the pipe is destroyed", async () => {
    const root = await tempRoot();
    const count = 200;
    const lines: string[] = [];
    const proc = new AgentProcess({
      program: process.execPath,
      args: [
        "-e",
        [
          `const lines = Array.from({ length: ${count} }, (_, i) => "line-" + i + "-" + "x".repeat(80)).join("\\n") + "\\n";`,
          "process.stdout.write(lines, () => process.exit(0));",
        ].join("\n"),
      ],
      cwd: root,
      onLine: async (line) => {
        lines.push(line);
        if (lines.length === 1) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      },
    });
    const exit = await proc.done;
    expect(exit.spawnError).toBeUndefined();
    expect(lines).toHaveLength(count);
    expect(lines.at(-1)).toBe(`line-${count - 1}-${"x".repeat(80)}`);
  });

  test("terminate sends SIGTERM and lets the program flush before it ends", async () => {
    const root = await tempRoot();
    const marker = join(root, "flushed");
    const started = join(root, "started");
    const proc = new AgentProcess({
      program: process.execPath,
      args: [
        "-e",
        [
          `const { writeFileSync } = require("node:fs");`,
          `process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(marker)}, "flushed"); process.exit(0); });`,
          `writeFileSync(${JSON.stringify(started)}, "started");`,
          "setInterval(() => undefined, 1000);",
        ].join("\n"),
      ],
      cwd: root,
      onLine: () => undefined,
    });
    await waitForFile(started);
    await proc.terminate();
    const exit = await proc.done;
    expect(existsSync(marker)).toBe(true);
    expect(readFileSync(marker, "utf8")).toBe("flushed");
    expect(exit.code === 0 || exit.signal === "SIGTERM").toBe(true);
  });

  test("a run on Windows starts through the launcher and closes its job", async () => {
    const kernel = new FakeKernel();
    const lines: string[] = [];
    const proc = new AgentProcess({
      program: process.execPath,
      args: ["-e", "console.log('hi'); process.exit(4)"],
      cwd: process.cwd(),
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      onLine: (line) => {
        lines.push(line);
      },
    });
    const exit = await proc.done;
    expect(exit.spawnError).toBeUndefined();
    expect(exit.code).toBe(4);
    expect(lines).toEqual(["hi"]);
    expect(kernel.jobs.size).toBe(1);
    expect([...kernel.jobs.values()][0]?.closed).toBe(true);
  }, 20_000);

  test("ACP thought chunks emit a thinking event", async () => {
    const runtime = new SessionRuntime();
    const events: AgentEvent[] = [];
    const ended = (async () => {
      for await (const event of runtime.events) events.push(event);
    })();
    const tracker = new AcpUpdateTracker({
      runtime,
      profile: {},
      cwd: "/work",
      now: () => 1,
      secrets: ["secret"],
      mapCall: (_name, input) => ({ mapped: "read", input }),
    });
    tracker.update({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "thinking with secret" },
    });
    runtime.end("done", { sessionId: null });
    await ended;
    expect(events).toEqual([
      { type: "thinking", text: "thinking with ***" },
      { type: "end", reason: "done", sessionId: null },
    ]);
  });
});
