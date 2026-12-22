/**
 * Measures how tasks are read and written on a store shaped like a busy
 * home, with filler text only: by default 964 tasks of two messages (5,000
 * and 4,300 characters, about the 9.3 KB of messages an owner's task held on
 * 2026-12-21), closed except those the steps reply to. Each also holds the
 * opener's text (5,400 characters) and a closed one its result (1,800).
 *
 *  - a full read: `list()` of every task, the first one after opening the
 *    store and then again with nothing changed (median of 50);
 *  - a step: reply to one task, then read every task (200 times), with the
 *    CPU time, the median read time and the process's peak RSS;
 *  - the bytes the store's fact log grew by per reply.
 *
 * It uses only `openStore` and `openTasks`, so the same file runs on an older
 * build for a before/after.
 *
 * Run: bun scripts/measure/tasks-read.ts [--tasks 964]
 */

import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, openTasks, type Store, type Tasks } from "../../src/index.ts";

const MIB = 1024 * 1024;
const STEPS = 200;

// The task a step replies to.
function stepTask(ids: readonly string[], step: number): string {
  return ids[(step * 37) % ids.length] ?? "";
}

function argument(name: string, fallback: number): number {
  const at = process.argv.indexOf(name);
  if (at < 0) return fallback;
  const value = Number(process.argv[at + 1]);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} needs a positive integer`);
  return value;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? 0);
}

function round(value: number, digits = 2): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function filler(length: number, seed: number): string {
  const word = `w${seed.toString(36)} `;
  return word.repeat(Math.ceil(length / word.length)).slice(0, length);
}

function tasksOf(store: Store): Tasks {
  let next = 1;
  return openTasks({
    store,
    clock: () => 1_000,
    newId: () => `m${String(next++).padStart(5, "0")}`,
    projectSettings: { defaultQueue: "q", queues: { q: { agents: ["fake"], places: 2 } }, checks: [] },
    queuePlaces: { q: 2 },
    agents: { agents: { fake: { sessions: 4, wallTimeSecs: 60, stallSecs: 10 } } },
    checks: { run: () => ({ passed: true }) },
    merge: { merge: () => ({ ok: true }) },
  });
}

function factBytes(path: string): number {
  const database = new Database(path, { readonly: true });
  try {
    return database.query<{ bytes: number }, []>("SELECT COALESCE(SUM(LENGTH(payload)), 0) AS bytes FROM facts").get()?.bytes ?? 0;
  } finally {
    database.close();
  }
}

function timed(work: () => void): number {
  const start = performance.now();
  work();
  return performance.now() - start;
}

function main(): void {
  const count = argument("--tasks", 964);
  const root = mkdtempSync(join(realpathSync(tmpdir()), "operad-measure-tasks-"));
  const path = join(root, "store.sqlite");
  try {
    const seeding = openStore({ path });
    const seeded = tasksOf(seeding);
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const task = seeded.open({
        owner: { type: "project", id: "p" },
        opener: { type: "chat", id: "c" },
        message: filler(5_000, index),
        openerText: filler(5_400, index),
        rules: {},
      });
      seeded.reply(task.id, filler(4_300, index + count));
      ids.push(task.id);
    }
    // Most of an owner's tasks have ended; the ones the steps reply to stay open.
    const replied = new Set(Array.from({ length: STEPS }, (_, step) => stepTask(ids, step)));
    for (const [index, id] of ids.entries()) {
      if (replied.has(id)) continue;
      seeded.start(id);
      seeded.finishWork(id, { result: filler(1_800, index) });
      seeded.close(id);
    }
    seeding.close();

    const store = openStore({ path });
    let tasks: Tasks | undefined;
    const firstMs = timed(() => {
      tasks = tasksOf(store);
      tasks.list();
    });
    if (tasks === undefined) throw new Error("no tasks");
    const opened = tasks;
    if (opened.list().length !== count) throw new Error("the store lost tasks");
    const unchanged = Array.from({ length: 50 }, () => timed(() => opened.list()));

    const beforeSteps = factBytes(path);
    const cpu = process.cpuUsage();
    let peakRss = process.memoryUsage().rss;
    const steps: number[] = [];
    const wall = performance.now();
    for (let step = 0; step < STEPS; step += 1) {
      const id = stepTask(ids, step);
      opened.reply(id, `step ${step}`);
      steps.push(timed(() => opened.list()));
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }
    const wallMs = performance.now() - wall;
    const used = process.cpuUsage(cpu);
    const grown = factBytes(path) - beforeSteps;
    store.close();

    process.stdout.write(
      `${JSON.stringify(
        {
          bun: process.versions.bun,
          tasks: count,
          storeMiB: round(statSync(path).size / MIB, 1),
          fullRead: { firstMs: round(firstMs, 1), unchangedMedianMs: round(median(unchanged), 3) },
          steps: {
            count: steps.length,
            readAfterReplyMedianMs: round(median(steps), 3),
            cpuSeconds: round((used.user + used.system) / 1e6, 2),
            wallSeconds: round(wallMs / 1000, 2),
            peakRssMiB: round(peakRss / MIB, 1),
            factBytesPerReply: Math.round(grown / steps.length),
          },
        },
        undefined,
        2,
      )}\n`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

main();
