/** Real platform watches: one check each for watchFile and parent mode. */

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { watchDirectory, watchFile } from "../../src/platform/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

test("watchFile reports a change through the real platform watch", async () => {
  const root = await tempRoot();
  const folder = join(root, ".operad");
  mkdirSync(folder);
  const file = join(folder, "project.json");
  writeFileSync(file, "one");
  let reports = 0;
  let stop = (): void => undefined;
  const reported = new Promise<void>((resolve) => {
    stop = watchFile(file, () => {
      reports += 1;
      resolve();
    });
  });
  try {
    writeFileSync(file, "two");
    await reported;
    expect(reports).toBeGreaterThanOrEqual(1);
  } finally {
    stop();
  }
});

test("watchDirectory in parent mode reports a missing directory appearing through the real platform watch", async () => {
  const root = await tempRoot();
  const folder = join(root, "later");
  let stop = (): void => undefined;
  const reported = new Promise<string | null>((resolve) => {
    stop = watchDirectory(
      folder,
      (name) => {
        resolve(name);
      },
      { parent: true },
    );
  });
  try {
    mkdirSync(folder);
    expect(await reported).toBeNull();
  } finally {
    stop();
  }
});
