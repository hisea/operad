/**
 * The real process path of the usage sources: the platform command runner
 * reads a command's whole output and its stderr line, and the codex app-server
 * keeps a late answer, stops a process that ignores TERM, and closes its pipes.
 * Every process is a local fake script; no provider is called.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  SOURCES,
  platformCommandRunner,
  usageEnv,
  type Source,
  type SourceEnv,
} from "../../src/agents/index.ts";
import { KILL_GRACE_MS, startProgram, type Clock } from "../../src/platform/index.ts";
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

const fakes = join(import.meta.dir, "..", "agents", "usage", "fakes");

afterAll(cleanupTempRoots);

function sourceOf(id: string): Source {
  const found = SOURCES.find((source) => source.id === id);
  if (found === undefined) throw new Error(`the usage sources have no ${id}`);
  return found;
}

function script(root: string, name: string, text: string): string {
  const path = join(root, name);
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
}

function realEnv(overrides: Partial<SourceEnv> = {}): SourceEnv {
  return usageEnv({
    agyCommand: "agy",
    codexCommand: "codex",
    grokCommand: "grok",
    claudeCommand: "claude",
    runner: platformCommandRunner,
    clock: manualClock(),
    ...overrides,
  });
}

/** A clock whose grace waits end when the test releases them. */
function gatedClock(): { readonly clock: Clock; readonly release: () => void } {
  const timers = manualClock();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    clock: {
      setTimeout: (handler, ms) => timers.setTimeout(handler, ms),
      clearTimeout: (handle) => timers.clearTimeout(handle),
      sleep: async () => {
        await gate;
      },
    },
    release: () => release(),
  };
}

describe("the platform command runner", () => {
  test("keeps every printed window and reports a failure's first stderr line", async () => {
    const root = await tempRoot("operad-usage-process-");
    const windows = Array.from(
      { length: 25 },
      (_, index) => `printf 'Gemini Models\\tWindow ${index}\\t50%%\\t\\n'`,
    ).join("\n");
    const many = script(root, "agy-many", `#!/bin/sh\n${windows}\n`);
    const found = await sourceOf("agy").read(realEnv({ agyCommand: many }));
    expect(found.windows).toHaveLength(25);
    expect([found.windows[0]?.label, found.windows[24]?.label]).toEqual(["Window 0", "Window 24"]);

    const failing = script(root, "agy-failing", `#!/bin/sh\n${windows}\necho 'not signed in; run agy login' >&2\nexit 1\n`);
    const failed = await sourceOf("agy").read(realEnv({ agyCommand: failing }));
    expect(failed).toEqual({ windows: [], error: "agy usage: not signed in; run agy login" });
  });

  test("stops a command that ignores TERM when its timeout fires on the injected clock", async () => {
    const root = await tempRoot("operad-usage-process-");
    const ready = join(root, "grok-stuck.ready");
    const stuck = script(
      root,
      "grok-stuck-wrapper",
      `#!/bin/sh\nexec '${join(fakes, "grok-stuck")}' --ready-file '${ready}' "$@"\n`,
    );
    const clock = manualClock();
    const reading = sourceOf("grok").read(
      realEnv({ grokCommand: stuck, timeoutMs: 300, clock }),
    );
    const pid = await waitForPid(ready);
    try {
      await clock.when(() => clock.pending > 0);
      clock.fireTimeouts();
      expect(await reading).toEqual({ windows: [], error: "grok usage: the command took too long" });
      expect(clock.sleeps).toBeGreaterThan(0);
      await waitForGone(pid);
    } finally {
      if (alive(pid)) process.kill(checkedPid(pid, "the grok child pid"), "SIGKILL");
    }
  });

  test("starts a program with stdin and stdout pipes and stderr ignored", async () => {
    const root = await tempRoot("operad-usage-process-");
    const child = startProgram({
      program: process.execPath,
      args: ["-e", "console.log('hello'); console.error('ignored')"],
      cwd: root,
      env: process.env,
    });
    expect(child.stderr).toBeNull();
    let output = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
    });
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    expect(code).toBe(0);
    expect(output).toBe("hello\n");
  });
});

describe("the real codex app-server process", () => {
  test("answers the two requests and is stopped", async () => {
    const snapshot = await sourceOf("codex").read(
      realEnv({ codexCommand: join(fakes, "codex"), timeoutMs: 30_000 }),
    );
    expect(snapshot.plan).toBe("plus");
    expect(snapshot.windows).toEqual([
      { label: "5h", usedPercent: 0, resetsAt: 1797152609000 },
      { label: "7d", usedPercent: 33, resetsAt: 1797655112000 },
    ]);
  });

  test("keeps an answer that arrives after the app-server itself exits", async () => {
    const snapshot = await sourceOf("codex").read(
      realEnv({ codexCommand: join(fakes, "codex-late"), timeoutMs: 30_000 }),
    );
    expect(snapshot.plan).toBe("plus");
    expect(snapshot.windows).toEqual([
      { label: "5h", usedPercent: 0, resetsAt: 1797152609000 },
      { label: "7d", usedPercent: 33, resetsAt: 1797655112000 },
    ]);
  });

  test("stops an app-server that ignores TERM by killing its group", async () => {
    const root = await tempRoot("operad-usage-process-");
    const pidFile = join(root, "stubborn.pid");
    const wrapper = script(
      root,
      "codex-stubborn-wrapper",
      `#!/bin/sh\nexec '${join(fakes, "codex-stubborn")}' --pid-file '${pidFile}' "$@"\n`,
    );
    const clock = manualClock();
    let markClosed: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      markClosed = resolve;
    });
    let markAnswered: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      markAnswered = resolve;
    });
    const started = platformCommandRunner.start({
      argv: [wrapper, "app-server"],
      cwd: root,
      clock,
      onLine: (line) => {
        const message = JSON.parse(line) as { id?: number };
        if (message.id === 2) markAnswered();
      },
      onClose: () => markClosed(),
    });
    const pid = await waitForPid(pidFile);
    try {
      started.writeLine(JSON.stringify({ id: 1, method: "initialize", params: {} }));
      started.writeLine(JSON.stringify({ id: 2, method: "account/rateLimits/read" }));
      await answered;
      await started.stop();
      await closed;
      expect(clock.sleeps).toBe(Math.ceil(KILL_GRACE_MS / 10));
      await waitForGone(pid);
    } finally {
      if (alive(pid)) process.kill(checkedPid(pid, "the codex child pid"), "SIGKILL");
    }
  }, 20_000);

  test("closes the app-server's pipes when the reading ends", async () => {
    const root = await tempRoot("operad-usage-process-");
    const eof = join(root, "codex.eof");
    const wrapper = script(
      root,
      "codex-pipe-watch-wrapper",
      `#!/bin/sh\nexec '${join(fakes, "codex-pipe-watch")}' --eof-file '${eof}' "$@"\n`,
    );
    const gated = gatedClock();
    const reading = sourceOf("codex").read(
      realEnv({ codexCommand: wrapper, timeoutMs: 30_000, clock: gated.clock }),
    );
    try {
      await waitForFile(eof);
    } finally {
      gated.release();
    }
    const snapshot = await reading;
    expect(snapshot.plan).toBe("plus");
  }, 20_000);
});
