/** A settings file with a setting the server no longer reads still loads, and the reader names it. */

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProjectSettings, readProjectSettingsSync } from "../../src/index.ts";
import { endsByItself } from "../../src/tasks/chain-run.ts";
import { SettingsNotes } from "../../src/tasks/home-settings.ts";
import type { Task } from "../../src/tasks/types.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const QUEUES = { default: { agents: ["fake"], places: 1 } };

async function read(review: Record<string, unknown>) {
  const root = await tempRoot();
  mkdirSync(join(root, ".operad"));
  writeFileSync(join(root, ".operad", "project.json"), JSON.stringify({ remote: null, queues: QUEUES, review }));
  const sync = readProjectSettingsSync(root);
  expect(await readProjectSettings(root)).toEqual(sync);
  return sync;
}

for (const value of [true, false]) test(`review.acceptWhenClean: ${value} is read past and named`, async () => {
  const found = await read({ queue: "default", acceptWhenClean: value });
  if (!found.ok) throw new Error(found.message);
  expect(found.settings.review).toEqual({ queue: "default", rounds: 2 });
  expect(found.ignored).toEqual(["review.acceptWhenClean"]);
});

test("an ignored setting is logged once, with its file and its name", async () => {
  const lines: string[] = [];
  const notes = new SettingsNotes(undefined, (line) => lines.push(line));
  const found = await read({ queue: "default", acceptWhenClean: false });
  if (!found.ok) throw new Error(found.message);
  notes.reportIgnored("/p/.operad/project.json", found.ignored);
  notes.reportIgnored("/p/.operad/project.json", found.ignored);
  expect(lines).toEqual(["settings ignored in /p/.operad/project.json: review.acceptWhenClean"]);
});

test("a file without it names nothing, and another unknown review setting is still refused", async () => {
  expect(Object.keys(await read({ queue: "default" }))).toEqual(["ok", "settings"]);
  expect((await read({ queue: "default", acceptWhenCleaned: true })).ok).toBe(false);
});

test("a chain's end merges by itself after a review only in a project that has the review setting", async () => {
  const found = await read({ queue: "default" });
  const task = {
    rules: { doneBy: "accept" },
    chain: [{ kind: "review", doer: "agent", changes: false, reviews: true }],
  } as unknown as Task;
  expect(endsByItself(task, found.settings)).toBe(true);
  expect(endsByItself(task, { ...found.settings, review: undefined })).toBe(false);
});
