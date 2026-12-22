/** The daemon's own work on folders, without a daemon. */

import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeRuns } from "../../src/cli/node-runs.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

test("a daemon that ends waits for the work on folders that goes on", async () => {
  const dir = await tempRoot("operad-node-runs-");
  const project = "0123456789abcdef";
  const folder = join(dir, "work", project, "tasks", "fedcba9876543210");
  mkdirSync(join(folder, "tree"), { recursive: true });
  writeFileSync(join(folder, "server.json"), "{}");
  const runs = new NodeRuns({ dir, server: "http://127.0.0.1:1", log: () => undefined });

  // The server names no task: the folder goes, after git has been asked about its tree.
  runs.handle({ type: "keep", project, tasks: [] });
  expect(existsSync(folder)).toBe(true);
  await runs.stopAll();
  expect(existsSync(folder)).toBe(false);
});
