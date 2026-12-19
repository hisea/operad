import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  acquireCheckPlace,
  releaseCheckPlace,
  setCheckQueueForProject,
  validateProjectSettings,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

function settingsWithPlaces(places: number) {
  return validateProjectSettings({
    defaultQueue: "default",
    queues: {
      default: { agents: ["pi"], places: 10 },
      checks: { places },
    },
    checksQueue: "checks",
  });
}

describe("the checks queue capacity", () => {
  test("a new run with an old queue size does not widen a smaller size while runs wait", async () => {
    const root = await tempRoot();
    const projectPath = join(root, "project");
    mkdirSync(projectPath, { recursive: true });
    const first = await acquireCheckPlace({
      projectPath,
      queue: "checks",
      places: 2,
      kind: "task",
    });
    expect(first).toBe(true);
    setCheckQueueForProject(projectPath, settingsWithPlaces(1));
    const waitingAbort = new AbortController();
    let waitingResolved = false;
    const waiting = acquireCheckPlace({
      projectPath,
      queue: "checks",
      places: 1,
      kind: "task",
      signal: waitingAbort.signal,
    }).then((value) => {
      waitingResolved = true;
      return value;
    });
    const staleAbort = new AbortController();
    const stale = acquireCheckPlace({
      projectPath,
      queue: "checks",
      places: 2,
      kind: "task",
      signal: staleAbort.signal,
    });
    await Promise.resolve();
    try {
      expect(waitingResolved).toBe(false);
      staleAbort.abort();
      expect(await stale).toBe(false);
      releaseCheckPlace(projectPath);
      expect(await waiting).toBe(true);
      expect(waitingResolved).toBe(true);
    } finally {
      waitingAbort.abort();
      staleAbort.abort();
      releaseCheckPlace(projectPath);
    }
  });
});
