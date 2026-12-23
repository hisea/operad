/**
 * Measures the server at work: its CPU time, its resident memory and the bytes
 * its store grows by, once with no ended task and once with 1,000, on homes
 * made in a temporary folder with filler text only. The store has the shape of
 * the owner's on 2026-12-22: 14 stored copies of an 8 KB row and a result of
 * 7 KB for each task, a chat of about 60 KB, and what a lead was told of each
 * task.
 *
 * An app follows the change stream and one chat and reads its lists again as
 * the desktop app does; a lead follows its MCP stream, asks for the task list
 * and opens a short task every four seconds. Each server is measured
 *  - at its start, until it has looked at the folder of every ended task;
 *  - quiet: nothing works, both clients are connected;
 *  - two leads: the same, and a second client uses the lead's token. The server
 *    keeps one stream for each session, so each closes the other's, and each
 *    opens its own again two seconds later, as `operad mcp` does;
 *  - working: five stand-in agents (`stand-in-codex.ts`), each with a reply of
 *    30 KB so far, write forty pieces a second each and three checks write
 *    about twenty lines a second each;
 *  - when a phone that was away for a fifth of the store comes back;
 *  - what three tasks store from opening to merge, each asked for in 5,400
 *    characters and answered in 1,800, the owner's averages on 2026-12-22.
 *
 * With `--long-used` it measures a home used for long instead (`made-store.ts`),
 * at two sizes side by side: an idle minute, a scheduling round with nothing
 * due, opening and ending a task, what a person's app reads over HTTP, and the
 * live output of long replies with secrets set and without.
 *
 * Run: bun scripts/measure/running.ts [--tasks 1000] [--seconds 10] [--profile <folder>]
 *      bun scripts/measure/running.ts --long-used [--idle 60] [--profile <folder>]
 * It takes about a minute. With `--profile` only the server with ended tasks
 * is measured, with a CPU profile (`profile.ts` reads it) and a heap profile of
 * its whole run in the folder; its CPU numbers then hold the profiler's cost.
 */

import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeAdapter } from "../../src/agents/fake.ts";
import { openChats } from "../../src/chats/chats.ts";
import type { BotApi } from "../../src/connection/telegram/api.ts";
import { TelegramSource } from "../../src/connection/telegram/source.ts";
import { createClientToken, createSessionToken } from "../../src/connection/tokens.ts";
import { openProjects } from "../../src/index.ts";
import {
  TASK_TEXT_OBJECT_TYPE,
  TOLD_OBJECT_TYPE,
  openStore,
  taskTextId,
  toldId,
  type JsonObject,
  type ObjectWrite,
  type Store,
} from "../../src/store/index.ts";
import { TASK_OBJECT_TYPE } from "../../src/tasks/persistence.ts";
import {
  BUN,
  callTool,
  freePort,
  isRecord,
  makeProjectRepo,
  makeTempRoot,
  median,
  round,
  runMeasurement,
  sampleProcess,
  sleep,
  spawnServe,
  waitForServe,
  type ServeChild,
} from "./lib.ts";
import { SIZES, askOpenQuestions, makeStore, type MadeStore, type Size } from "./made-store.ts";

const MIB = 1024 * 1024;
const STREAMING = 5;
const CHECKING = 3;
const ROW_CHARS = 15_000;
const ROW_COPIES = 13;
const MERGED = 3;
const ASKED_CHARS = 5_400;
/** What the server logs once it has looked at the folder of every ended task, the last work of a start. */
const SWEPT = /^removed \d+, kept with changes \d+$/m;
/** How far back a phone that was away comes back: this share of the stored facts. */
const AWAY_SHARE = 0.2;
/** How long `operad mcp` waits before it opens its stream again. */
const REOPEN_MS = 2_000;

function argument(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
}

function wholeNumber(name: string, fallback: number): number {
  const value = Number(argument(name) ?? fallback);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} needs a positive whole number`);
  return value;
}

function filler(length: number, seed: number): string {
  const word = `w${seed.toString(36)} `;
  return word.repeat(Math.ceil(length / word.length)).slice(0, length);
}

interface Home {
  readonly home: string;
  readonly lead: string;
  readonly client: string;
}

function seed(home: string, count: number): Home {
  mkdirSync(home, { recursive: true });
  const repo = join(home, "repo");
  makeProjectRepo(repo, {
    // A branch with the file `steady` keeps its check writing until it is stopped.
    checks: ["if [ -f steady ]; then while :; do echo a line of the check; sleep 0.05; done; else echo ok; fi"],
    queues: { default: { agents: ["codex"], places: 12 } },
    defaultQueue: "default",
    doneBy: "accept",
  });
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: "repo" } } }));
  writeFileSync(
    join(home, "agents.json"),
    JSON.stringify({ agents: { codex: { wallTimeSecs: 3600, stallSecs: 3600 } } }),
  );
  // Made-up values: a home whose bots have tool servers masks them out of all live output.
  writeFileSync(
    join(home, "mcp-secrets.json"),
    JSON.stringify({ measure: { one: { A_VALUE: "made-up-value-one", B_VALUE: "made-up-value-two" }, two: { C_VALUE: "made-up-value-three" } } }),
    { mode: 0o600 },
  );
  const store = openStore({ path: join(home, "store.sqlite") });
  try {
    const lead = createSessionToken(store, { session: "lead", projects: ["p"] }).token;
    const client = createClientToken(store, { client: "app" }).token;
    const project = openProjects({ store, projectPath: repo, projectId: "p", home });
    let writes: ObjectWrite[] = [];
    const flush = (): void => {
      store.putMany(writes, "measure:seed");
      writes = [];
    };
    for (let index = 0; index < count; index += 1) {
      const { id } = project.openTask({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        title: `stored task ${index}`,
        message: filler(4_000, index),
      });
      const closed = project.tasks.close(id);
      const row = store.get(TASK_OBJECT_TYPE, id);
      if (row === undefined) throw new Error("the seeded task is gone");
      const data: JsonObject = {
        ...row.data,
        reports: [{ text: filler(ROW_CHARS / 2, index), time: 1, silent: true }],
      };
      writes.push({ type: TASK_TEXT_OBJECT_TYPE, id: taskTextId(id, "result"), data: { value: filler(ROW_CHARS / 2, index + 1) } });
      for (let copy = 0; copy < ROW_COPIES; copy += 1) writes.push({ type: TASK_OBJECT_TYPE, id, data });
      store.append(
        [0, 1, 2].map((at) => ({
          kind: "chat.message",
          cause: "measure:seed",
          object: { type: "chat", id },
          payload: {
            id: `${id}-m${at}`,
            role: at === 0 ? "person" : "agent",
            text: filler(20_000, index + at),
            attachments: [],
          },
        })),
      );
      const key = `closed|${closed.reason ?? ""}|${closed.head}|${closed.messages.length}`;
      writes.push({ type: TOLD_OBJECT_TYPE, id: toldId("lead", id), data: { key, reports: 1, questions: [] } });
      // What an earlier start stored when it looked at the folder of this ended task.
      writes.push({ type: "task-tree-cleanup", id, data: { result: "absent" } });
      if (index % 20 === 19) flush();
    }
    flush();
    return { home, lead, client };
  } finally {
    store.close();
  }
}

interface Counts {
  events: number;
  reads: number;
  tools: number;
  opened: number;
}

async function read(port: number, token: string, path: string): Promise<unknown> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return await response.json();
}

/** Follows one event stream from an event id until `stop`; `onEvents` gets how many events a chunk held. */
async function follow(
  port: number,
  token: string,
  path: string,
  from: string | undefined,
  stop: AbortSignal,
  onEvents: (count: number) => void,
): Promise<void> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "text/event-stream",
        ...(from === undefined ? {} : { "last-event-id": from }),
      },
      signal: stop,
    });
    if (response.status !== 200 || response.body === null) throw new Error(`${path}: ${response.status}`);
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      const lines = decoder.decode(chunk, { stream: true }).split("\n");
      const count = lines.filter((line) => line.startsWith("data:")).length;
      if (count > 0) onEvents(count);
    }
  } catch (error) {
    if (!stop.aborted) throw error;
  }
}

/** Opens the lead's stream again two seconds after each end until `stop`, as `operad mcp` does; tells each opening. */
async function reopen(port: number, token: string, stop: AbortSignal, onOpen: () => void): Promise<void> {
  while (!stop.aborted) {
    onOpen();
    await follow(port, token, "/mcp", undefined, stop, () => undefined);
    if (!stop.aborted) await sleep(REOPEN_MS);
  }
}

/** The app's reads after a change: the inbox and the open tasks, one read at a time and 250 ms apart. */
function reader(port: number, token: string, counts: Counts, stop: AbortSignal): () => void {
  let reading = false;
  let again = false;
  const run = async (): Promise<void> => {
    reading = true;
    try {
      do {
        again = false;
        await Promise.all([
          read(port, token, "/v1/inbox"),
          read(port, token, "/v1/tasks?project=p&state=working&state=pending&state=queued"),
        ]);
        counts.reads += 2;
        await sleep(250);
      } while (again && !stop.aborted);
    } catch (error) {
      if (!stop.aborted) throw error;
    } finally {
      reading = false;
    }
  };
  return () => {
    again = true;
    if (!reading) void run();
  };
}

/** How many tasks are at the work step and at the check step. */
async function atSteps(port: number, token: string): Promise<{ readonly work: number; readonly check: number }> {
  const answer = await read(port, token, "/v1/tasks?project=p&state=working");
  const tasks = isRecord(answer) && Array.isArray(answer["tasks"]) ? answer["tasks"].filter(isRecord) : [];
  return {
    work: tasks.filter((task) => task["step"] === "work").length,
    check: tasks.filter((task) => task["step"] === "check").length,
  };
}

/** Waits until each of these tasks is in a state. */
async function untilState(port: number, token: string, tasks: readonly string[], state: string): Promise<void> {
  const deadline = performance.now() + 30_000;
  for (;;) {
    const answer = await read(port, token, `/v1/tasks?project=p&state=${state}`);
    const found = isRecord(answer) && Array.isArray(answer["tasks"]) ? answer["tasks"].filter(isRecord) : [];
    if (tasks.every((id) => found.some((task) => task["id"] === id))) return;
    if (performance.now() > deadline) throw new Error(`the tasks are not all ${state}`);
    await sleep(100);
  }
}

function lastSeq(home: string): number {
  const database = new Database(join(home, "store.sqlite"), { readonly: true });
  try {
    return database.query<{ seq: number }, []>("SELECT COALESCE(MAX(seq), 0) AS seq FROM facts").get()?.seq ?? 0;
  } finally {
    database.close();
  }
}

interface Added {
  readonly what: string;
  readonly facts: number;
  readonly bytes: number;
  /** How many of them hold the same as the fact of that kind and object before. */
  readonly same: number;
}

/** What was stored after `seq`, by the kind of fact and object, largest first. */
function added(home: string, seq: number): readonly Added[] {
  const database = new Database(join(home, "store.sqlite"), { readonly: true });
  try {
    return database
      .query<Added, [number]>(
        "SELECT kind || ' ' || COALESCE(object_type, '') AS what, COUNT(*) AS facts, " +
          "SUM(LENGTH(CAST(payload AS BLOB))) AS bytes, COALESCE(SUM(payload = (SELECT payload FROM facts AS earlier INDEXED BY facts_by_object " +
          "WHERE earlier.object_type = facts.object_type AND earlier.object_id = facts.object_id " +
          "AND earlier.kind = facts.kind AND earlier.seq < facts.seq ORDER BY earlier.seq DESC LIMIT 1)), 0) AS same " +
          "FROM facts WHERE seq > ? GROUP BY what ORDER BY bytes DESC",
      )
      .all(seq);
  } finally {
    database.close();
  }
}

/** What each of these tasks stored of itself, on average: its row and the rows beside it. */
function storedPerTask(home: string, tasks: readonly string[]): readonly Omit<Added, "same">[] {
  const database = new Database(join(home, "store.sqlite"), { readonly: true });
  try {
    const rows = tasks.flatMap((id) =>
      database
        .query<Omit<Added, "same">, [string, string]>(
          "SELECT object_type AS what, COUNT(*) AS facts, SUM(LENGTH(CAST(payload AS BLOB))) AS bytes FROM facts " +
            "WHERE object_type IN ('task', 'task-message', 'task-text') AND (object_id = ? OR object_id LIKE ?) GROUP BY what",
        )
        .all(id, `${id}/%`),
    );
    return [...new Set(rows.map((row) => row.what))].map((what) => {
      const same = rows.filter((row) => row.what === what);
      return {
        what,
        facts: round(same.reduce((sum, row) => sum + row.facts, 0) / tasks.length, 1),
        bytes: round(same.reduce((sum, row) => sum + row.bytes, 0) / tasks.length, 0),
      };
    });
  } finally {
    database.close();
  }
}

/** One stretch of time: what the serve process used and what it stored. */
async function stretch(
  home: string,
  pid: number,
  ms: number,
  counts: Counts,
  each: (second: number) => Promise<void>,
): Promise<Record<string, unknown>> {
  const before = { ...counts };
  const seq = lastSeq(home);
  const first = sampleProcess(pid);
  const rss = [first.rssBytes];
  const started = performance.now();
  for (let second = 0; performance.now() - started < ms; second += 1) {
    await each(second);
    await sleep(Math.max(0, Math.min((second + 1) * 1000, ms) - (performance.now() - started)));
    rss.push(sampleProcess(pid).rssBytes);
  }
  const cpuSeconds = sampleProcess(pid).cpuSeconds - first.cpuSeconds;
  const seconds = (performance.now() - started) / 1000;
  const stored = added(home, seq);
  return {
    seconds: round(seconds, 1),
    cpuSeconds: round(cpuSeconds),
    cpuPercentOfOneCore: round((100 * cpuSeconds) / seconds, 1),
    rssMedianMiB: round(median(rss) / MIB, 0),
    rssMaxMiB: round(Math.max(...rss) / MIB, 0),
    storedBytes: stored.reduce((sum, row) => sum + row.bytes, 0),
    stored,
    clients: {
      events: counts.events - before.events,
      reads: counts.reads - before.reads,
      tools: counts.tools - before.tools,
      opened: counts.opened - before.opened,
    },
  };
}

interface Running {
  readonly made: Home;
  readonly count: number;
  readonly port: number;
  readonly serve: ServeChild;
  readonly storeMiB: number;
  readonly start: Record<string, unknown>;
}

/** Starts a server on a made home and waits until the work of its start is over. */
async function begin(root: string, made: Home, count: number, profile: string | undefined): Promise<Running> {
  const bunArgs =
    profile === undefined
      ? []
      : ["--cpu-prof", `--cpu-prof-dir=${profile}`, "--heap-prof-md", `--heap-prof-dir=${profile}`];
  const storeMiB = round(statSync(join(made.home, "store.sqlite")).size / MIB, 0);
  const seq = lastSeq(made.home);
  const port = await freePort();
  const path = `${join(root, "programs")}:${process.env["PATH"] ?? ""}`;
  const started = performance.now();
  const serve = spawnServe(made.home, port, join(root, "user-home"), { PATH: path }, bunArgs);
  const answersMs = await waitForServe(serve, port, 60_000);
  while (!SWEPT.test(serve.stderrText())) {
    if (serve.finished || performance.now() - started > 120_000) {
      throw new Error(`the start did not end: ${serve.stderrText()}`);
    }
    await sleep(100);
  }
  const sample = sampleProcess(serve.pid);
  const start = {
    answersMs: round(answersMs, 0),
    overMs: round(performance.now() - started, 0),
    cpuSeconds: sample.cpuSeconds,
    rssMiB: round(sample.rssBytes / MIB, 0),
    stored: added(made.home, seq),
  };
  return { made, count, port, serve, storeMiB, start };
}

async function measure(running: Running, ms: number): Promise<Record<string, unknown>> {
  const { made, count, port, serve, storeMiB, start } = running;
  const stop = new AbortController();
  const counts: Counts = { events: 0, reads: 0, tools: 0, opened: 0 };
  let rpc = 0;
  const tool = async (called: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    rpc += 1;
    counts.tools += 1;
    return await callTool(port, made.lead, rpc, called, args);
  };
  const open = async (title: string): Promise<string> => {
    const { task } = await tool("open_task", { project: "p", title, text: `${title}\n\n${filler(4_000, 7)}` });
    if (typeof task !== "string") throw new Error("open_task gave no task id");
    counts.opened += 1;
    return task;
  };
  try {
    const away = Math.floor(lastSeq(made.home) * (1 - AWAY_SHARE));
    const changed = reader(port, made.client, counts, stop.signal);
    void follow(port, made.client, "/v1/events", undefined, stop.signal, (events) => {
      counts.events += events;
      changed();
    });
    const alone = new AbortController();
    // The first look at every task of the lead belongs to its connect, not to the quiet server.
    const beforeConnect = sampleProcess(serve.pid);
    void follow(port, made.lead, "/mcp", undefined, alone.signal, () => undefined);
    await sleep(1_000);
    const connectCpuSeconds = round(sampleProcess(serve.pid).cpuSeconds - beforeConnect.cpuSeconds);
    const quiet = await stretch(made.home, serve.pid, Math.round(ms / 2), counts, () => Promise.resolve());

    alone.abort();
    const pair = new AbortController();
    let openings = 0;
    for (let at = 0; at < 2; at += 1) {
      void reopen(port, made.lead, pair.signal, () => {
        openings += 1;
      });
    }
    const twoLeads = await stretch(made.home, serve.pid, Math.round(ms * 0.8), counts, () => Promise.resolve());
    pair.abort();
    void follow(port, made.lead, "/mcp", undefined, stop.signal, () => undefined);
    await sleep(1_000);

    const streaming: string[] = [];
    for (let at = 0; at < STREAMING; at += 1) streaming.push(await open("steady stream"));
    for (let at = 0; at < CHECKING; at += 1) await open("steady check");
    const deadline = performance.now() + 30_000;
    for (;;) {
      const now = await atSteps(port, made.client);
      if (now.work === STREAMING && now.check === CHECKING) break;
      if (performance.now() > deadline) {
        throw new Error(`the tasks did not get to work: ${JSON.stringify(now)}\n${serve.stderrText()}`);
      }
      await sleep(100);
    }
    const shown = `/v1/chats/${streaming[0] ?? ""}`;
    const chat = await read(port, made.client, shown);
    const from = isRecord(chat) && typeof chat["lastEventId"] === "string" ? chat["lastEventId"] : undefined;
    void follow(port, made.client, `${shown}/events`, from, stop.signal, () => undefined);
    const working = await stretch(made.home, serve.pid, ms, counts, async (second) => {
      if (second % 5 === 1) await tool("list_tasks", {});
      if (second % 4 === 0) await open("quick change");
    });

    // A phone that was away asks for the changes since; a second is long enough to answer them all.
    const beforeReturn = sampleProcess(serve.pid);
    let events = 0;
    void follow(port, made.client, "/v1/events", String(away), stop.signal, (more) => {
      events += more;
    });
    await sleep(1_000);
    const afterReturn = sampleProcess(serve.pid);
    const phoneReturns = {
      factsBehind: lastSeq(made.home) - away,
      events,
      cpuSeconds: round(afterReturn.cpuSeconds - beforeReturn.cpuSeconds),
      rssBeforeMiB: round(beforeReturn.rssBytes / MIB, 0),
      rssAfterMiB: round(afterReturn.rssBytes / MIB, 0),
    };

    const merged: string[] = [];
    for (let at = 0; at < MERGED; at += 1) {
      const { task } = await tool("open_task", { project: "p", title: "merged change", text: `merged change\n\n${filler(ASKED_CHARS, at)}` });
      if (typeof task !== "string") throw new Error("open_task gave no task id");
      merged.push(task);
    }
    await untilState(port, made.client, merged, "pending");
    for (const task of merged) {
      const done = await fetch(`http://127.0.0.1:${port}/v1/tasks/${task}/done`, {
        method: "POST",
        headers: { authorization: `Bearer ${made.client}`, "content-type": "application/json" },
        body: "{}",
      });
      if (!done.ok) throw new Error(`done: ${done.status} ${await done.text()}`);
    }
    await untilState(port, made.client, merged, "done");
    const openingToMerge = storedPerTask(made.home, merged);
    return {
      endedTasks: count,
      storeMiB,
      start,
      connectCpuSeconds,
      quiet,
      twoLeads: { openings, ...twoLeads },
      working,
      phoneReturns,
      openingToMerge,
    };
  } finally {
    stop.abort();
    // A profile is written while the process ends.
    await serve.stop(20_000);
  }
}

const PIECE_CHARS = 100;
const SECRETS = 20;

/** The time one reply of `chars` takes from its first piece until it is stored, in a chats module of its own. */
async function liveOutput(chars: number, secrets: number): Promise<number> {
  const folder = makeTempRoot("operad-measure-live-");
  const store = openStore({ path: join(folder, "store.sqlite") });
  try {
    const adapter = new FakeAdapter();
    const chats = openChats({
      store,
      adapters: [adapter],
      secrets: Array.from({ length: secrets }, (_, index) => `made-up-secret-value-${index}-${"x".repeat(index)}`),
    });
    const chat = chats.open({ agent: "fake", folder });
    let shown = 0;
    chats.watchOutput(chat.id, (output) => {
      shown = output.from + output.text.length;
    });
    const sent = chats.sendMessage(chat.id, { text: "go" });
    while (adapter.lastSession === undefined) await sleep(1);
    const session = adapter.lastSession;
    const started = performance.now();
    for (let at = 0; at * PIECE_CHARS < chars; at += 1) {
      session.text(filler(PIECE_CHARS, at));
      if (at % 50 === 49) await new Promise((resolve) => setImmediate(resolve));
    }
    session.end();
    await sent;
    const ms = performance.now() - started;
    if (shown < chars - 1_000) throw new Error(`only ${shown} of ${chars} characters were sent live`);
    return round(ms, 0);
  } finally {
    store.close();
  }
}

/** The median time of `times` runs, in milliseconds. */
async function timed(times: number, work: () => unknown): Promise<number> {
  const taken: number[] = [];
  for (let at = 0; at < times; at += 1) {
    const started = performance.now();
    await work();
    taken.push(performance.now() - started);
  }
  return round(median(taken), 2);
}

async function send(port: number, token: string, path: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer: unknown = await response.json();
  if (!response.ok || !isRecord(answer)) throw new Error(`${path}: ${response.status} ${JSON.stringify(answer)}`);
  return answer;
}

/**
 * What a start of Telegram does before it first asks for updates, on the made
 * store: its time, the queries it makes and the facts it is handed.
 */
async function telegramStart(made: MadeStore): Promise<Record<string, number>> {
  let queries = 0;
  let facts = 0;
  const store = openStore({ path: join(made.home, "store.sqlite"), onQuery: () => void (queries += 1) });
  const counting: Store = Object.assign(Object.create(store) as Store, {
    readSync: (options: Parameters<Store["readSync"]>[0]) => {
      const read = store.readSync(options);
      facts += read.length;
      return read;
    },
    read: async function* (options: Parameters<Store["read"]>[0]) {
      for await (const fact of store.read(options)) {
        facts += 1;
        yield fact;
      }
    },
  });
  const chats = openChats({ store: counting, adapters: [new FakeAdapter("codex")] });
  // What opening the chats does is done before the count begins.
  await chats.latestMessage(made.longChat);
  queries = 0;
  facts = 0;
  let polled = (): void => undefined;
  const first = new Promise<void>((resolve) => (polled = resolve));
  // The first ask for updates is never answered: the start is over by then.
  const api = {
    getUpdates: () => {
      polled();
      return new Promise<never>(() => undefined);
    },
  } as unknown as BotApi;
  const started = performance.now();
  new TelegramSource({ api, store: counting, chats, home: made.home, allowed: [42], defaultBot: made.bot }).start();
  await first;
  const taken = { telegramStartMs: round(performance.now() - started, 1), telegramStartQueries: queries, telegramStartFacts: facts };
  store.close();
  return taken;
}

/** A scheduling round with nothing due, and the open questions alone, asked of the modules on the store. */
async function inProcess(made: MadeStore): Promise<Record<string, unknown>> {
  const store = openStore({ path: join(made.home, "store.sqlite") });
  try {
    const project = openProjects({ store, projectPath: made.repo, projectId: "p", home: made.home });
    const chats = openChats({ store, adapters: [new FakeAdapter("codex")] });
    askOpenQuestions(made.home, made.longChat, 2);
    // The first round reads the store into memory and writes what each repeating task waits for.
    project.tasks.tick();
    return {
      roundMs: await timed(5, () => project.tasks.tick()),
      openQuestionsMs: await timed(5, () => chats.openQuestions()),
      longChatOpenQuestionsMs: await timed(5, () => chats.openQuestions(made.longChat)),
    };
  } finally {
    store.close();
  }
}

/** Requests of each route: the median of a few is that of a server that has only just woken. */
const HTTP_ASKS = 31;

/** One made home used for long: its server idle, then asked what a person's app asks. */
async function longUsed(root: string, size: Size, made: MadeStore, idleMs: number, profile: string | undefined): Promise<Record<string, unknown>> {
  const bunArgs = profile === undefined ? [] : ["--cpu-prof", `--cpu-prof-dir=${profile}/${size.tasks}`];
  const port = await freePort();
  const started = performance.now();
  const path = `${join(root, "programs")}:${process.env["PATH"] ?? ""}`;
  const serve = spawnServe(made.home, port, join(root, "user-home"), { PATH: path }, bunArgs);
  try {
    const answersMs = await waitForServe(serve, port, 120_000);
    while (!SWEPT.test(serve.stderrText())) {
      if (serve.finished || performance.now() - started > 180_000) throw new Error(`the start did not end: ${serve.stderrText()}`);
      await sleep(100);
    }
    const sweptMs = performance.now() - started;
    const before = sampleProcess(serve.pid);
    await sleep(idleMs);
    const after = sampleProcess(serve.pid);
    askOpenQuestions(made.home, made.longChat, 2);
    const get = (asked: string): Promise<number> => timed(HTTP_ASKS, () => read(port, made.client, asked));
    const opened: string[] = [];
    const http = {
      openTaskMs: await timed(HTTP_ASKS, async () => {
        const task = await send(port, made.client, "/v1/projects/p/tasks", {
          title: "measured",
          text: "measured",
          start: { kind: "at", at: Date.now() + 86_400_000 },
        });
        opened.push(String(task["id"]));
      }),
      endTaskMs: await timed(HTTP_ASKS, async () => await send(port, made.client, `/v1/tasks/${opened.pop() ?? ""}/close`, {})),
      inboxMs: await get("/v1/inbox"),
      tasksMs: await get("/v1/tasks"),
      scheduledMs: await get("/v1/scheduled"),
      chatsMs: await get(`/v1/bots/${made.bot}/topics`),
      longChatMs: await get(`/v1/chats/${made.longChat}`),
    };
    await serve.stop(20_000);
    return {
      ...size,
      storeMiB: round(statSync(join(made.home, "store.sqlite")).size / MIB, 0),
      answersMs: round(answersMs, 0),
      sweptMs: round(sweptMs, 0),
      idle: {
        seconds: round(idleMs / 1000, 0),
        cpuSeconds: round(after.cpuSeconds - before.cpuSeconds),
        rssMiB: round(after.rssBytes / MIB, 0),
      },
      ...http,
      ...(await telegramStart(made)),
      ...(await inProcess(made)),
    };
  } finally {
    await serve.stop(20_000);
  }
}

async function measureLongUsed(root: string, idleMs: number, profile: string | undefined): Promise<Record<string, unknown>> {
  const homes = SIZES.map((size) => ({ size, made: makeStore(join(root, `long-${size.tasks}`), size) }));
  // Side by side, so that the idle minute is waited for once.
  const runs = await Promise.all(homes.map(async ({ size, made }) => await longUsed(root, size, made, idleMs, profile)));
  const live: Record<string, number> = {};
  for (const secrets of [0, SECRETS]) {
    for (const kib of [200, 1024]) live[`${kib}KiB_${secrets}secretsMs`] = await liveOutput(kib * 1024, secrets);
  }
  return { bun: process.versions.bun, runs, liveOutput: { pieceChars: PIECE_CHARS, ...live } };
}

await runMeasurement("running", async () => {
  const count = wholeNumber("--tasks", 1_000);
  const ms = wholeNumber("--seconds", 10) * 1000;
  const profile = argument("--profile");
  const root = makeTempRoot("operad-measure-running-");
  mkdirSync(join(root, "programs"), { recursive: true });
  mkdirSync(join(root, "user-home"), { recursive: true });
  const codex = join(root, "programs", "codex");
  writeFileSync(codex, `#!/bin/sh\nexec "${BUN}" "${join(import.meta.dir, "stand-in-codex.ts")}" "$@"\n`);
  chmodSync(codex, 0o755);
  if (process.argv.includes("--long-used")) {
    const idleMs = wholeNumber("--idle", 60) * 1000;
    process.stdout.write(`${JSON.stringify(await measureLongUsed(root, idleMs, profile), undefined, 2)}\n`);
    return;
  }
  const sizes = profile === undefined ? [0, count] : [count];
  const homes = sizes.map((size) => ({ size, made: seed(join(root, `home-${size}`), size) }));
  // Both servers go side by side: CPU time and memory are read for each process, and neither is near a core.
  const runs = await Promise.all(
    homes.map(async ({ size, made }) => await measure(await begin(root, made, size, profile), ms)),
  );
  process.stdout.write(`${JSON.stringify({ bun: process.versions.bun, runs }, undefined, 2)}\n`);
});
