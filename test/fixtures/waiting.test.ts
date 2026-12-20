import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { initialParent, waitingEnded } from "./waiting.ts";

afterAll(cleanupTempRoots);

test("a fixture waiting for a file ends when its folder or its parent is gone", async () => {
  const root = await tempRoot();
  const release = join(root, "release");
  expect(waitingEnded(release, initialParent)).toBe(false);
  expect(waitingEnded(release)).toBe(false);
  expect(waitingEnded(release, initialParent + 1)).toBe(true);
  rmSync(root, { recursive: true, force: true });
  expect(waitingEnded(release, initialParent)).toBe(true);
});

test("a fixture already orphaned when its module loads ends at once", async () => {
  const root = await tempRoot();
  const release = join(root, "release");
  expect(waitingEnded(release, 1)).toBe(true);
  expect(waitingEnded(release, 0)).toBe(true);
});
