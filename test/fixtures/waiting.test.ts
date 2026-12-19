import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { waitingEnded } from "./waiting.ts";

afterAll(cleanupTempRoots);

test("a fixture waiting for a file ends when its folder or its parent is gone", async () => {
  const root = await tempRoot();
  const release = join(root, "release");
  expect(waitingEnded(release, process.ppid)).toBe(false);
  expect(waitingEnded(release, process.ppid + 1)).toBe(true);
  rmSync(root, { recursive: true, force: true });
  expect(waitingEnded(release, process.ppid)).toBe(true);
});
