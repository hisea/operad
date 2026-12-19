import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { McpListenerStarter } from "../../src/connection/index.ts";
import { startServe, type RunningServe } from "../../src/cli/serve.ts";
import { SLOW_START_MS, timeStartStep } from "../../src/cli/start-time.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

const running: RunningServe[] = [];

afterEach(async () => {
  for (const serve of running.splice(0)) await serve.stop();
});

afterAll(cleanupTempRoots);

function listening(onStart: () => void): McpListenerStarter {
  return (input) => {
    onStart();
    let server: Bun.Server<undefined>;
    server = Bun.serve({
      hostname: input.hostname,
      port: input.port,
      fetch: (request) => input.fetch(request, server),
    });
    return server;
  };
}

describe("start lines", () => {
  test("a step over 100 ms is named, and one at 100 ms is not", () => {
    let now = 0;
    const lines: string[] = [];
    const log = (line: string): void => {
      lines.push(line);
    };
    timeStartStep(
      () => now,
      log,
      "restoring tasks",
      () => {
        now += 41_200;
      },
    );
    timeStartStep(
      () => now,
      log,
      "settings",
      () => {
        now += SLOW_START_MS;
      },
    );
    expect(lines).toEqual(["start: restoring tasks 41.2 s"]);
  });

  test("a pending promise step names its time only after it settles", async () => {
    let now = 0;
    const lines: string[] = [];
    const log = (line: string): void => {
      lines.push(line);
    };
    const step = Promise.withResolvers<string>();
    const pending = timeStartStep(
      () => now,
      log,
      "reading chats",
      () => step.promise,
    );
    now += 41_200;
    expect(lines).toEqual([]);
    step.resolve("done");
    await expect(pending).resolves.toBe("done");
    expect(lines).toEqual(["start: reading chats 41.2 s"]);
  });

  test("a rejected promise step names its time and throws the same error", async () => {
    let now = 0;
    const lines: string[] = [];
    const log = (line: string): void => {
      lines.push(line);
    };
    const step = Promise.withResolvers<string>();
    const pending = timeStartStep(
      () => now,
      log,
      "reading chats",
      () => step.promise,
    );
    now += 1_200;
    expect(lines).toEqual([]);
    const failure = new Error("chat read failed");
    step.reject(failure);
    await expect(pending).rejects.toBe(failure);
    expect(lines).toEqual(["start: reading chats 1.2 s"]);
  });

  test("a slow start step is named and a fast one is not", async () => {
    const home = await tempRoot();
    let now = 0;
    const lines: string[] = [];
    const listen: McpListenerStarter = listening(() => {
      now += 200;
    });
    const serve = await startServe({
      home,
      port: 0,
      clock: () => now,
      log: (line) => {
        lines.push(line);
      },
      listen,
    });
    running.push(serve);
    const starts = lines.filter((line) => line.startsWith("start: "));
    expect(starts).toContain("start: listen 0.2 s");
    expect(starts.some((line) => line.startsWith("start: Telegram"))).toBe(false);
    expect(starts.some((line) => line.startsWith("start: chats and tasks"))).toBe(false);
    expect(starts).toContain("start: total 0.2 s");
    expect(serve.url.startsWith("http://127.0.0.1:")).toBe(true);
  });

  test("start lines use words a person sees, not internal module or file names", async () => {
    const home = await tempRoot();
    let now = 0;
    const lines: string[] = [];
    const serve = await startServe({
      home,
      port: 0,
      clock: () => {
        now += 200;
        return now;
      },
      log: (line) => {
        lines.push(line);
      },
      listen: listening(() => undefined),
    });
    running.push(serve);
    const starts = lines.filter((line) => line.startsWith("start: "));
    for (const internal of ["store", "agents", "projects", "stop markers", "watching settings", "run file", "tailnet"]) {
      expect(starts.some((line) => line.includes(internal))).toBe(false);
    }
    expect(starts.some((line) => line.startsWith("start: settings "))).toBe(true);
    expect(starts.some((line) => line.startsWith("start: project briefs "))).toBe(true);
    expect(starts.some((line) => line.startsWith("start: agent settings "))).toBe(true);
    expect(starts.some((line) => line.startsWith("start: network "))).toBe(true);
    expect(starts.some((line) => line.startsWith("start: server address "))).toBe(true);
    expect(starts.some((line) => line.startsWith("start: total "))).toBe(true);
  });
});
