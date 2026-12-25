/**
 * Measures the first archiving pass over an old home: how long it takes, the
 * longest time it holds the event loop, what the store and the logs take before
 * and after, and the rewrite of the store at the next start.
 *
 * The home is made in a temporary folder (set TMPDIR to a real disk, or the
 * syncs cost nothing). The store follows the owner's of 2026-12-25: ended
 * tasks written 13 times each, a lead's notes written many times over (the one
 * row of schema 4, whose copies are still in the log), and chat messages. Every
 * text is made of random words, the same in the copies of one object only.
 *
 * Run: bun scripts/measure/archive.ts [--tasks 1100] [--log-mb 1470]
 */

import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeAdapter } from "../../src/agents/fake.ts";
import { openStore, reclaimStoreSpace, SCHEMA, SCHEMA_VERSION, taskMessageId } from "../../src/store/index.ts";
import { openRunner } from "../../src/tasks/runner.ts";
import { makeTempRoot, round, runMeasurement } from "./lib.ts";

const MB = 1024 * 1024;
const COPIES = 13;

let state = 1;
const random = (): number => {
  state = (state * 48_271) % 2_147_483_647;
  return state;
};

/** `length` characters of words drawn at random from 4,096. */
function words(length: number): string {
  let text = "";
  while (text.length < length) text += `w${(random() % 4_096).toString(36)} `;
  return text.slice(0, length);
}

function seed(path: string, tasks: number): readonly string[] {
  const database = new Database(path, { create: true });
  database.run("PRAGMA journal_mode = WAL");
  database.exec(SCHEMA);
  database.run("INSERT INTO schema_version (id, version) VALUES (1, ?)", [SCHEMA_VERSION]);
  const object = database.prepare("INSERT OR REPLACE INTO objects (type, id, data, version, cause, time) VALUES (?, ?, ?, 1, '\"measure:seed\"', 1)");
  const fact = database.prepare(
    "INSERT INTO facts (kind, object_type, object_id, payload, cause, time) VALUES (?, ?, ?, ?, '\"measure:seed\"', 1)",
  );
  const ids = Array.from({ length: tasks }, (_, index) => `261222-${index.toString(36).padStart(4, "0")}`);
  const rows = ids.map((id) => ({
    id,
    data: {
      ownerType: "project", ownerId: "p", openerType: "session", openerId: "lead", after: [], start: null, queue: "q",
      checks: [], doneBy: "accept", openerAuthorised: false, state: "done", head: 1, checked: 1, merged: 1, fails: 0,
      waived: [], accepted: true, prepareRun: 0, createdAt: 1, updatedAt: 2, title: words(60),
      lastFailure: words(14_000),
    },
  }));
  database.transaction(() => {
    // A task's steps are close together in the log, between those of the few tasks that run beside it.
    for (let first = 0; first < rows.length; first += 8) {
      for (let copy = 0; copy < COPIES; copy += 1) {
        for (const { id, data } of rows.slice(first, first + 8)) {
          const text = JSON.stringify({ ...data, head: copy + 1 });
          object.run("task", id, text);
          fact.run("object.put", "task", id, `{"data":${text}}`);
        }
      }
      // The lead is told a few times while they run.
      const told = JSON.stringify({ notes: words(32_000) });
      for (let write = 0; write < Math.round(8 * 2.86); write += 1) {
        fact.run("object.put", "mcp-told", "lead-before", `{"data":${told}}`);
      }
    }
    for (const { id } of rows) {
      const message = JSON.stringify({ text: words(9_000), time: 1 });
      object.run("task-message", taskMessageId(id, 0), message);
      fact.run("object.put", "task-message", taskMessageId(id, 0), `{"data":${message}}`);
    }
    for (let index = 0; index < 37_000; index += 1) {
      fact.run("chat.message", "chat", "bot-b", JSON.stringify({ id: `m${index}`, role: "person", text: words(5_000) }));
    }
  })();
  object.finalize();
  fact.finalize();
  database.close();
  return ids;
}

/** Check logs of ended tasks: lines that differ in their numbers, as a test run's do. */
function seedLogs(directory: string, ids: readonly string[], bytes: number): void {
  mkdirSync(directory, { recursive: true });
  const each = Math.ceil(bytes / ids.length);
  const cases = Array.from({ length: 3_000 }, () => `suite ${words(30)}> case ${words(50)}`);
  for (const id of ids) {
    let text = "";
    while (text.length < each) text += `(pass) ${cases[random() % cases.length]}[${random() % 900}.${random() % 100}ms]\n`;
    writeFileSync(join(directory, `task-${id}-r1-check.log`), text);
  }
}

const sizeOf = (directory: string): number =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((total, entry) => total + statSync(join(entry.parentPath, entry.name)).size, 0);

const megabytes = (bytes: number): string => `${round(bytes / MB, 1)} MB`;

/** Runs `work` and tells how long it took and the longest time nothing else got a turn. */
async function stalls(work: () => Promise<void>): Promise<string> {
  let last = performance.now();
  let longest = 0;
  let running = true;
  const probe = (): void => {
    const at = performance.now();
    longest = Math.max(longest, at - last);
    last = at;
    if (running) setImmediate(probe);
  };
  setImmediate(probe);
  const began = performance.now();
  await work();
  running = false;
  longest = Math.max(longest, performance.now() - last);
  return `${round((performance.now() - began) / 1000, 2)} s, longest stall ${round(longest, 1)} ms`;
}

const option = (name: string, fallback: number): number => {
  const at = process.argv.indexOf(name);
  return at < 0 ? fallback : Number(process.argv[at + 1]);
};

await runMeasurement("archive", async () => {
  const home = makeTempRoot("operad-measure-archive-");
  const path = join(home, "store.sqlite");
  const logs = join(home, "logs");
  const ids = seed(path, option("--tasks", 1_100));
  seedLogs(join(logs, "p"), ids, option("--log-mb", 1_470) * MB);
  const before = { store: statSync(path).size, logs: sizeOf(logs) };
  console.log(`made: store ${megabytes(before.store)}, logs ${megabytes(before.logs)}`);

  const store = openStore({ path });
  const failures: string[] = [];
  const runner = openRunner({
    store,
    adapters: [new FakeAdapter("fake")],
    agents: { agents: { fake: { wallTimeSecs: 600, stallSecs: 600 } } },
    projects: [],
    home,
    attachmentsDir: join(home, "attachments"),
    watchOptions: { follow: false },
    log: (line) => failures.push(line),
  });
  // A server has read its tasks before its first tick.
  if (runner.tasks.list().length !== ids.length) throw new Error("the made tasks cannot be read");

  // The store's part alone first: the same pass with the logs put aside.
  renameSync(logs, `${logs}-aside`);
  console.log(`first pass, store: ${await stalls(() => runner.expireRuns())}`);
  renameSync(`${logs}-aside`, logs);
  console.log(`first pass, logs: ${await stalls(() => runner.expireRuns())}`);
  console.log(`a later hour: ${await stalls(() => runner.expireRuns())}`);
  await runner.stop();
  store.close();
  if (failures.length > 0) throw new Error(failures.join("\n"));

  const archive = sizeOf(join(home, "archive"));
  console.log(`archive ${megabytes(archive)} in ${readdirSync(join(home, "archive", "store")).length} files`);
  console.log(`store file before the next start ${megabytes(statSync(path).size)}`);
  const began = performance.now();
  reclaimStoreSpace({ path, log: (line) => console.log(line) });
  console.log(`the next start: ${round((performance.now() - began) / 1000, 2)} s for that`);
  console.log(`after: store ${megabytes(statSync(path).size)}, logs ${megabytes(sizeOf(logs))}`);
});
