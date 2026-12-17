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
import { startProgram } from "../../src/platform/index.ts";
import { cleanupTempRoots, tempRoot, waitForFile, waitForGone, waitForPid } from "../support.ts";

const fakes = join(import.meta.dir, "..", "agents", "usage", "fakes");
const root = await tempRoot("operad-usage-process-");

afterAll(cleanupTempRoots);

function sourceOf(id: string): Source {
  const found = SOURCES.find((source) => source.id === id);
  if (found === undefined) throw new Error(`the usage sources have no ${id}`);
  return found;
}

function script(name: string, text: string): string {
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
    ...overrides,
  });
}

describe("the platform command runner", () => {
  test("keeps every printed window and reports a failure's first stderr line", async () => {
    const windows = Array.from(
      { length: 25 },
      (_, index) => `printf 'Gemini Models\\tWindow ${index}\\t50%%\\t\\n'`,
    ).join("\n");
    const many = script("agy-many", `#!/bin/sh\n${windows}\n`);
    const found = await sourceOf("agy").read(realEnv({ agyCommand: many }));
    expect(found.windows).toHaveLength(25);
    expect([found.windows[0]?.label, found.windows[24]?.label]).toEqual(["Window 0", "Window 24"]);

    const failing = script("agy-failing", `#!/bin/sh\n${windows}\necho 'not signed in; run agy login' >&2\nexit 1\n`);
    const failed = await sourceOf("agy").read(realEnv({ agyCommand: failing }));
    expect(failed).toEqual({ windows: [], error: "agy usage: not signed in; run agy login" });
  });

  test("starts a program with stdin and stdout pipes and stderr ignored", async () => {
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
    const trigger = join(root, "late.trigger");
    const ready = join(root, "late.ready");
    const late = script(
      "codex-late",
      `#!/bin/sh\n(\n  while [ ! -f '${trigger}' ]; do sleep 0.01; done\n` +
        `  printf '%s\\n' '{"id":1,"result":{"userAgent":"late"}}'\n` +
        `  printf '%s\\n' '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":0,"windowDurationMins":300,"resetsAt":1797152609},"secondary":{"usedPercent":33,"windowDurationMins":10080,"resetsAt":1797655112},"planType":"plus","rateLimitReachedType":null}}}'\n` +
        `) &\necho ready > '${ready}'\nexit 0\n`,
    );
    const reading = sourceOf("codex").read(realEnv({ codexCommand: late, timeoutMs: 30_000 }));
    await waitForFile(ready, Date.now() + 5_000);
    writeFileSync(trigger, "go\n");
    const snapshot = await reading;
    expect(snapshot.plan).toBe("plus");
    expect(snapshot.windows).toEqual([
      { label: "5h", usedPercent: 0, resetsAt: 1797152609000 },
      { label: "7d", usedPercent: 33, resetsAt: 1797655112000 },
    ]);
  });

  test("stops an app-server that ignores TERM by killing its group", async () => {
    const pidFile = join(root, "stubborn.pid");
    const trigger = join(root, "stubborn.trigger");
    const wrapper = script(
      "codex-stubborn-wrapper",
      `#!/bin/sh\nexec '${join(fakes, "codex-stubborn")}' --pid-file '${pidFile}' --trigger-file '${trigger}' "$@"\n`,
    );
    const reading = sourceOf("codex").read(realEnv({ codexCommand: wrapper, timeoutMs: 30_000 }));
    const pid = await waitForPid(pidFile);
    try {
      writeFileSync(trigger, "go\n");
      const snapshot = await reading;
      expect(snapshot.plan).toBe("plus");
      await waitForGone(pid, 2_000);
    } finally {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }, 20_000);

  test("closes the app-server's pipes when the reading ends", async () => {
    const eof = join(root, "codex.eof");
    const wrapper = script(
      "codex-pipe-watch-wrapper",
      `#!/bin/sh\nexec '${join(fakes, "codex-pipe-watch")}' --eof-file '${eof}' "$@"\n`,
    );
    const snapshot = await sourceOf("codex").read(realEnv({ codexCommand: wrapper, timeoutMs: 30_000 }));
    expect(snapshot.plan).toBe("plus");
    await waitForFile(eof, Date.now() + 3_000);
  }, 20_000);
});
