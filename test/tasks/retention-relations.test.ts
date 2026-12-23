// The relations one cleanup pass keeps (src/tasks/retention.ts) against a plain
// version that scans all tasks for every run, over made-up task sets.
import { expect, test } from "bun:test";
import { expiredRuns } from "./expired-runs.ts";
import { expiredFamily } from "../../src/tasks/retention.ts";
import { TaskIndex } from "../../src/tasks/task-index.ts";
import type { Task } from "../../src/tasks/types.ts";

const DAY = 86_400_000;
const NOW = 100 * DAY;
const days = (): number => 7;

const ended = (task: Task): boolean => task.state === "done" || task.state === "closed";

function slow(all: readonly Task[]): readonly (readonly Task[])[] {
  const latest = new Map<string, Task>();
  for (const task of all) {
    if (task.seriesId === undefined) continue;
    const other = latest.get(task.seriesId);
    const later = (than: Task): number =>
      (task.createdOrder ?? 0) - (than.createdOrder ?? 0) || task.createdAt - than.createdAt || (task.id > than.id ? 1 : -1);
    if (other === undefined || later(other) > 0) {
      latest.set(task.seriesId, task);
    }
  }
  const last = new Set([...[...latest.values()].map((task) => task.id), ...all.map((task) => task.lastRunId)]);
  const out: (readonly Task[])[] = [];
  for (const run of all) {
    if (run.seriesId === undefined || last.has(run.id) || !ended(run) || NOW - run.updatedAt < days() * DAY) continue;
    const family = new Map<string, Task>([[run.id, run]]);
    for (const member of family.values()) {
      const ran = (member.links ?? []).map((link) => link.taskId);
      for (const child of all) {
        if (child.review?.of === member.id || child.treeOf === member.id || ran.includes(child.id)) family.set(child.id, child);
      }
    }
    if (![...family.values()].every(ended)) continue;
    const named = all.some(
      (task) =>
        !family.has(task.id) &&
        !ended(task) &&
        (task.rules.after.some((id) => family.has(id)) ||
          family.has(task.review?.of ?? "") ||
          family.has(task.treeOf ?? "") ||
          family.has(task.opener?.id ?? "")),
    );
    if (!named) out.push([...family.values()].reverse());
  }
  return out;
}

// The same numbers for the same seed (mulberry32).
function seeded(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

// A task that names others at random, some of which there are none of.
function madeUp(random: (below: number) => number, id: string, ids: number): Task {
  const other = (): string => `t${random(ids + 2)}`;
  const sometimes = <T>(value: () => T): T | undefined => (random(6) === 0 ? value() : undefined);
  const fields = {
    id,
    state: random(8) === 0 ? "queued" : random(2) === 0 ? "done" : "closed",
    createdAt: random(4),
    createdOrder: random(3) === 0 ? undefined : 1 + random(20),
    updatedAt: random(8) === 0 ? NOW : 0,
    seriesId: random(3) === 0 ? undefined : `s${random(3)}`,
    rules: { after: random(6) === 0 ? [other(), other()] : [] },
    review: sometimes(() => ({ of: other(), commit: "c" })),
    treeOf: sometimes(other),
    opener: sometimes(() => ({ type: "session", id: other() })),
    links: sometimes(() => [{ taskId: other() }, {}, { taskId: other() }]),
    lastRunId: sometimes(other),
  };
  // Only the fields the rule reads.
  return fields as unknown as Task;
}

// The order of the task list: by id, so `t10` stands before `t2`.
const byId = (tasks: Task[]): Task[] => tasks.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

const ids = (families: readonly (readonly Task[])[]): readonly (readonly string[])[] =>
  families.map((family) => family.map((task) => task.id));

function madeUpSet(random: (below: number) => number): Task[] {
  const count = 1 + random(30);
  return byId(Array.from({ length: count }, (_, index) => madeUp(random, `t${index}`, count)));
}

test("the runs to remove are those a scan of all tasks finds, in the same order", () => {
  const random = seeded(428);
  let families = 0;
  let together = 0;
  for (let round = 0; round < 3000; round += 1) {
    const all = madeUpSet(random);
    const expected = slow(all);
    expect(ids(expiredRuns(all, days, NOW))).toEqual(ids(expected));
    families += expected.length;
    together += expected.filter((family) => family.length > 2).length;
  }
  // The made-up sets do reach what is compared.
  expect(families).toBeGreaterThan(1000);
  expect(together).toBeGreaterThan(100);
});

test("relations told of each change say what a scan of all tasks finds", () => {
  const random = seeded(261222);
  for (let round = 0; round < 300; round += 1) {
    let all: Task[] = madeUpSet(random);
    const relations = new TaskIndex(all);
    for (let change = 0; change < 20; change += 1) {
      const id = `t${random(35)}`;
      const next = random(3) === 0 ? undefined : madeUp(random, id, 35);
      const before = all.find((task) => task.id === id);
      // A run keeps its repeating task and the time and order it was made in.
      const kept =
        next && before
          ? { ...next, seriesId: before.seriesId, createdAt: before.createdAt, createdOrder: before.createdOrder }
          : next;
      relations.set(id, kept);
      if (kept === undefined) all = all.filter((task) => task.id !== id);
      // A task added during a pass stands where its id puts it, which may be before others.
      else if (before === undefined) all = byId([...all, kept]);
      else all[all.indexOf(before)] = kept;
      const told = all.flatMap((task) => {
        const family = expiredFamily(relations, task.id, days, NOW);
        return family === undefined ? [] : [family];
      });
      expect(ids(told)).toEqual(ids(slow(all)));
    }
  }
});
