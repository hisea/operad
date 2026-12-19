import { expect, test } from "bun:test";
import { sweepCleanup, type RemovalResult } from "../src/projects/cleanup.ts";

test("sweeps three at a time and prunes and reports once", async () => {
  const started: number[] = [];
  const pending = Array.from({ length: 4 }, () => Promise.withResolvers<RemovalResult>());
  const firstThree = Promise.withResolvers<void>();
  const fourth = Promise.withResolvers<void>();
  const logs: string[] = [];
  let pruned = 0;
  const sweep = sweepCleanup([0, 1, 2, 3], (id) => {
    started.push(id);
    if (id === 2) firstThree.resolve();
    if (id === 3) fourth.resolve();
    const item = pending[id];
    if (item === undefined) throw new Error("missing test item");
    return item.promise;
  }, () => { pruned += 1; }, (line) => logs.push(line));
  await firstThree.promise;
  expect(started).toEqual([0, 1, 2]);
  pending[0]?.resolve("removed");
  pending[1]?.resolve("changes");
  pending[2]?.resolve("failed");
  await fourth.promise;
  expect(started).toEqual([0, 1, 2, 3]);
  pending[3]?.resolve("removed");
  await sweep;
  expect(pruned).toBe(1);
  expect(logs).toEqual(["removed 2, kept with changes 1"]);
});


test("continues the pass when a removal throws", async () => {
  const logs: string[] = [];
  let pruned = 0;
  await sweepCleanup([1, 2], (id) => {
    if (id === 1) throw new Error("failed");
    return Promise.resolve("removed");
  }, () => { pruned += 1; }, (line) => logs.push(line));
  expect(pruned).toBe(1);
  expect(logs).toEqual(["removed 1, kept with changes 0"]);
});
