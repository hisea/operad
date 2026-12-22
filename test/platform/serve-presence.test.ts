import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SERVE_STOP_FILE,
  clearServeStopRequest,
  readServeStopRequest,
  serveStopRequestPath,
  watchServeStopRequest,
  writeServeStopRequest,
} from "../../src/platform/index.ts";

const directories: string[] = [];

afterAll(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function directory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "operad-presence-")));
  directories.push(path);
  return path;
}

describe("the stop request file", () => {
  test("is written whole and names each pid once, in order", () => {
    const home = directory();
    expect(readServeStopRequest(home)).toBeUndefined();
    writeServeStopRequest(home, [9, 4, 9]);
    expect(serveStopRequestPath(home)).toBe(join(home, SERVE_STOP_FILE));
    expect(readServeStopRequest(home)).toEqual([4, 9]);
    clearServeStopRequest(home);
    expect(readServeStopRequest(home)).toBeUndefined();
  });

  test("a broken or foreign file names nobody", () => {
    const home = directory();
    writeFileSync(serveStopRequestPath(home), "{");
    expect(readServeStopRequest(home)).toBeUndefined();
    writeFileSync(serveStopRequestPath(home), JSON.stringify({ pids: [0, "x"] }));
    expect(readServeStopRequest(home)).toBeUndefined();
  });

  test("a fallback read sees a request the watch missed, and a reissued one", () => {
    const home = directory();
    writeServeStopRequest(home, [12]);
    const seen: number[][] = [];
    let tick: (() => void) | undefined;
    let period: number | undefined;
    const stop = watchServeStopRequest(
      home,
      (pids) => seen.push([...pids]),
      {
        watch: () => () => undefined,
        repeat: (ms, callback) => {
          period = ms;
          tick = callback;
          return () => {
            tick = undefined;
          };
        },
        pollMs: 40,
      },
    );
    expect(period).toBe(40);
    expect(seen).toEqual([[12]]);
    // Removed by a stop that finished, then written again with the same pids:
    // a stop the watch never saw is still acted on.
    clearServeStopRequest(home);
    tick?.();
    writeServeStopRequest(home, [12]);
    tick?.();
    expect(seen).toEqual([[12], [12]]);
    stop();
    expect(tick).toBeUndefined();
  });

  test("a watcher looks once at start and again when the request changes", () => {
    const home = directory();
    writeServeStopRequest(home, [12]);
    const seen: number[][] = [];
    let changed: ((name: string | null) => void) | undefined;
    const stop = watchServeStopRequest(
      home,
      (pids) => seen.push([...pids]),
      {
        watch: (_directory, onChange) => {
          changed = onChange;
          return () => {
            changed = undefined;
          };
        },
      },
    );
    expect(seen).toEqual([[12]]);
    writeServeStopRequest(home, [12, 13]);
    changed?.(SERVE_STOP_FILE);
    expect(seen).toEqual([[12], [12, 13]]);
    // The same request read again is not a new one.
    changed?.(SERVE_STOP_FILE);
    expect(seen).toEqual([[12], [12, 13]]);
    stop();
    expect(changed).toBeUndefined();
  });
});
