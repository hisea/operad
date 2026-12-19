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
      "store",
      () => {
        now += SLOW_START_MS;
      },
    );
    expect(lines).toEqual(["start: restoring tasks 41.2 s"]);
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
    expect(starts.some((line) => line.startsWith("start: store"))).toBe(false);
    expect(starts).toContain("start: total 0.2 s");
    expect(serve.url.startsWith("http://127.0.0.1:")).toBe(true);
  });
});
