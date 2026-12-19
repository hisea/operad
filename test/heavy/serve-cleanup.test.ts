import { afterAll, expect, test } from "bun:test";
import { startServe } from "../../src/cli/serve.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

test("the listener answers while the cleanup pass is held open", async () => {
  const home = await tempRoot();
  const clock = manualClock();
  const serve = await startServe({ home, port: 0, clock, log: () => undefined });
  const held = Promise.withResolvers<void>();
  let started = false;
  serve.runner.sweepEnded = () => {
    started = true;
    return held.promise;
  };
  try {
    expect(started).toBe(false);
    expect(clock.fireTimeoutsOf(0)).toBeGreaterThan(0);
    expect(started).toBe(true);
    const response = await fetch(serve.url);
    expect(response.status).toBeGreaterThan(0);
  } finally {
    held.resolve();
    await serve.stop();
  }
});
