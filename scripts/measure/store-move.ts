/**
 * Measures the move of a schema 4 store to schema 5: how long the first open
 * takes, how large the write-ahead log grows (the disk it needs for the time
 * of the move) and how much the store file has grown after it.
 *
 * The store is made in a temporary folder with filler text only. Each task has
 * the average texts of the owner's on 2026-12-22 (openerText 5,400 characters,
 * result 1,800, findings 800) and 1,000 characters of other fields, its two
 * messages and one stored copy of its row; one lead was told of every task.
 * The history makes no difference to the move, which reads and writes only the
 * current rows.
 *
 * Run: bun scripts/measure/store-move.ts [--tasks 1200]
 */

import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { SCHEMA, openStore, taskMessageId } from "../../src/store/index.ts";
import { readTasks } from "../../src/tasks/persistence.ts";
import { makeTempRoot, round, runMeasurement } from "./lib.ts";

const MIB = 1024 * 1024;

function filler(length: number, seed: number): string {
  const word = `w${seed.toString(36)} `;
  return word.repeat(Math.ceil(length / word.length)).slice(0, length);
}

function seed(path: string, count: number): void {
  const database = new Database(path, { create: true });
  database.run("PRAGMA journal_mode = WAL");
  database.exec(SCHEMA);
  database.run("INSERT INTO schema_version (id, version) VALUES (1, 4)");
  const object = database.prepare("INSERT INTO objects (type, id, data, version, cause, time) VALUES (?, ?, ?, 13, '\"measure:seed\"', 1)");
  const fact = database.prepare(
    "INSERT INTO facts (kind, object_type, object_id, payload, cause, time) VALUES ('object.put', ?, ?, ?, '\"measure:seed\"', 1)",
  );
  const put = (type: string, id: string, data: unknown): void => {
    const text = JSON.stringify(data);
    object.run(type, id, text);
    fact.run(type, id, `{"data":${text}}`);
  };
  const told: Record<string, unknown> = {};
  database.transaction(() => {
    for (let index = 0; index < count; index += 1) {
      const id = `261222-${index.toString(36).padStart(4, "0")}`;
      put("task", id, {
        ownerType: "project", ownerId: "p", openerType: "session", openerId: "lead", after: [], start: null, queue: "q",
        checks: [], doneBy: "accept", openerAuthorised: false, state: "done", head: 1, checked: 1, merged: 1, fails: 0,
        waived: [], accepted: true, prepareRun: 0, createdAt: 1, updatedAt: 2, title: filler(60, index),
        openerText: filler(5_400, index),
        findings: [{ severity: "minor", file: "a.ts", line: 1, summary: filler(400, index), fix: filler(400, index) }],
        lastFailure: filler(500, index),
        result: filler(1_800, index),
      });
      put("task-message", taskMessageId(id, 0), { text: filler(9_000, index), time: 1 });
      put("task-message", taskMessageId(id, 1), { text: filler(300, index), time: 2 });
      told[id] = { key: `done||1|2`, reports: 1, questions: [] };
    }
    put("mcp-told", "lead", { tasks: told });
  })();
  object.finalize();
  fact.finalize();
  database.close();
}

await runMeasurement("store-move", () => {
  const at = process.argv.indexOf("--tasks");
  const count = at < 0 ? 1_200 : Number(process.argv[at + 1]);
  if (!Number.isInteger(count) || count < 1) throw new Error("--tasks needs a positive whole number");
  const path = join(makeTempRoot("operad-measure-move-"), "store.sqlite");
  seed(path, count);
  const before = statSync(path).size;
  const started = performance.now();
  const store = openStore({ path });
  const moveMs = performance.now() - started;
  const wal = existsSync(`${path}-wal`) ? statSync(`${path}-wal`).size : 0;
  const tasks = readTasks(store);
  if (tasks.length !== count || tasks.some((task) => task.openerText?.length !== 5_400)) throw new Error("the move lost a text");
  store.close();
  process.stdout.write(
    `${JSON.stringify({
      tasks: count,
      storeMiB: round(before / MIB, 1),
      moveMs: round(moveMs, 0),
      logMiB: round(wal / MIB, 1),
      grownMiB: round((statSync(path).size - before) / MIB, 1),
    })}\n`,
  );
  return Promise.resolve();
});
