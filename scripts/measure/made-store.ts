/**
 * The made store of a home that has been used for long, for `running.ts`:
 * ended tasks, repeating tasks with their runs, tasks that wait for the person,
 * bots with their topic chats, and one long chat. Every size is made from the
 * same counts, with filler text only.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeChatMeta, messageFactPayload, questionEndFactPayload, questionFactPayload } from "../../src/chats/persistence.ts";
import { CHAT_OBJECT_TYPE, MESSAGE_FACT, QUESTION_END_FACT, QUESTION_FACT } from "../../src/chats/types.ts";
import { createClientToken } from "../../src/connection/tokens.ts";
import { openProjects } from "../../src/index.ts";
import {
  TASK_MESSAGE_OBJECT_TYPE,
  TASK_TEXT_OBJECT_TYPE,
  openStore,
  taskMessageId,
  taskTextId,
  type JsonObject,
  type NewFact,
  type ObjectWrite,
  type Store,
} from "../../src/store/index.ts";
import { TASK_OBJECT_TYPE } from "../../src/tasks/persistence.ts";
import { makeProjectRepo } from "./lib.ts";

const DAY_MS = 86_400_000;
const WRITE_BATCH = 500;

export interface Size {
  readonly tasks: number;
  readonly repeating: number;
  readonly chats: number;
  /** How many messages the one long chat holds. */
  readonly long: number;
  readonly bots: number;
}

export const SIZES: readonly Size[] = [
  { tasks: 1_000, repeating: 10, chats: 500, long: 500, bots: 5 },
  { tasks: 10_000, repeating: 100, chats: 5_000, long: 5_000, bots: 50 },
];

export interface MadeStore {
  readonly home: string;
  readonly repo: string;
  readonly client: string;
  /** The bot with the long chat, and the long chat itself. */
  readonly bot: string;
  readonly longChat: string;
}

function filler(length: number, seed: number): string {
  const word = `w${seed.toString(36)} `;
  return word.repeat(Math.ceil(length / word.length)).slice(0, length);
}

const chatObject = (id: string): { readonly type: string; readonly id: string } => ({ type: CHAT_OBJECT_TYPE, id });

function messageFact(chat: string, at: number, text: string): NewFact {
  const agent = at % 2 === 1;
  return {
    kind: MESSAGE_FACT,
    cause: "measure:seed",
    object: chatObject(chat),
    payload: messageFactPayload({
      id: `${chat}-m${at}`,
      role: agent ? "agent" : "person",
      text,
      attachments: [],
      ...(agent ? { replyTo: [`${chat}-m${at - 1}`], sessionId: `session-${chat}` } : { sender: { type: "person" } }),
    }),
  };
}

function questionFacts(chat: string, id: string, answered: boolean): NewFact[] {
  const asked: NewFact = {
    kind: QUESTION_FACT,
    cause: "measure:seed",
    object: chatObject(chat),
    payload: questionFactPayload({ id, prompt: `may it go on? ${filler(80, 3)}`, choices: [{ label: "yes" }, { label: "no" }] }, {}, ""),
  };
  if (!answered) return [asked];
  return [asked, { kind: QUESTION_END_FACT, cause: "measure:seed", object: chatObject(chat), payload: questionEndFactPayload(id, "answered", { choices: ["yes"] }) }];
}

/** Adds open questions to a chat of a server that runs: a start closes the open questions of sessions that are gone. */
export function askOpenQuestions(home: string, chat: string, count: number): void {
  const store = openStore({ path: join(home, "store.sqlite") });
  try {
    store.append(Array.from({ length: count }, (_, index) => questionFacts(chat, `open-${index}`, false)).flat());
  } finally {
    store.close();
  }
}

interface Rows {
  readonly task: JsonObject;
  readonly message: JsonObject;
}

function rowsOf(store: Store, id: string): Rows {
  const task = store.get(TASK_OBJECT_TYPE, id);
  const message = store.get(TASK_MESSAGE_OBJECT_TYPE, taskMessageId(id, 0));
  if (task === undefined || message === undefined) throw new Error("the template task is not stored as expected");
  return { task: task.data, message: message.data };
}

export function makeStore(home: string, size: Size): MadeStore {
  mkdirSync(home, { recursive: true });
  const repo = join(home, "repo");
  makeProjectRepo(repo, { checks: [], queues: { default: { agents: ["codex"], places: 4 } }, defaultQueue: "default", doneBy: "accept" });
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: { p: { path: "repo" } } }));
  writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { codex: { wallTimeSecs: 3600, stallSecs: 3600 } } }));
  const bots = Array.from({ length: size.bots }, (_, index) => `b${index}`);
  writeFileSync(join(home, "bots.json"), JSON.stringify({ bots: Object.fromEntries(bots.map((id) => [id, { agent: "codex" }])) }));
  const now = Date.now();
  const store = openStore({ path: join(home, "store.sqlite") });
  try {
    const client = createClientToken(store, { client: "app" }).token;
    const project = openProjects({ store, projectPath: repo, projectId: "p", home });
    const owner = { type: "project", id: "p" } as const;
    const opener = { type: "chat", id: "project-p" } as const;
    const ordinary = project.openTask({ owner, opener, title: "template", message: filler(2_000, 1) });
    project.tasks.close(ordinary.id);
    const ended = rowsOf(store, ordinary.id);
    const repeating = project.openTask(
      { owner, opener, title: "repeating", message: filler(2_000, 2), rules: { start: { kind: "repeat", everyMs: 30 * DAY_MS } } },
      { confirmed: true },
    );
    const template = rowsOf(store, repeating.id);

    let writes: ObjectWrite[] = [];
    const flush = (): void => {
      store.putMany(writes, "measure:seed");
      writes = [];
    };
    const put = (id: string, rows: Rows, changes: JsonObject, isEnded: boolean): void => {
      writes.push({ type: TASK_MESSAGE_OBJECT_TYPE, id: taskMessageId(id, 0), data: rows.message });
      writes.push({ type: TASK_TEXT_OBJECT_TYPE, id: taskTextId(id, "result"), data: { value: filler(2_000, 4) } });
      writes.push({ type: TASK_OBJECT_TYPE, id, data: { ...rows.task, ...changes } });
      // What an earlier start stored when it looked at the folder of this ended task.
      if (isEnded) writes.push({ type: "task-tree-cleanup", id, data: { result: "absent" } });
      if (writes.length >= WRITE_BATCH) flush();
    };
    const pending = 20;
    const templates = Array.from({ length: size.repeating }, (_, index) => `rep-${index}`);
    const runs = Math.floor((size.tasks - size.repeating) / 2);
    const lastRun = new Map<string, string>();
    for (let index = 0; index < runs; index += 1) {
      const series = templates[index % templates.length] ?? "rep-0";
      const id = `run-${String(index).padStart(6, "0")}`;
      // Within the days an ended run is kept: none is old enough to be removed.
      const time = now - 6 * DAY_MS + index;
      lastRun.set(series, id);
      put(id, ended, { title: `run ${index}`, seriesId: series, repeatTime: time, createdAt: time, updatedAt: time }, true);
    }
    for (let index = runs + size.repeating; index < size.tasks; index += 1) {
      const id = `task-${String(index).padStart(6, "0")}`;
      const time = now - 30 * DAY_MS + index;
      const waits = index >= size.tasks - pending;
      put(
        id,
        ended,
        { title: `stored ${index}`, createdAt: time, updatedAt: time, ...(waits ? { state: "pending", reason: "waiting for you" } : {}) },
        !waits,
      );
    }
    for (const id of templates) {
      put(id, template, { title: id, createdAt: now - 7 * DAY_MS, updatedAt: now, repeatAfter: now, lastRunId: lastRun.get(id) ?? null }, false);
    }
    flush();
    // The two tasks that were only there to be copied are a task more each: they are closed and stay.
    project.tasks.close(repeating.id);

    const bot = bots[0] ?? "b0";
    const longChat = `bot-${bot}.topic-1`;
    const meta = encodeChatMeta({
      agent: "codex",
      folder: join(home, "bots"),
      access: {},
      createdAt: now - DAY_MS,
      updatedAt: now - DAY_MS,
    });
    let facts: NewFact[] = [];
    const append = (more: readonly NewFact[]): void => {
      facts.push(...more);
      if (facts.length >= WRITE_BATCH) {
        store.append(facts);
        facts = [];
      }
    };
    for (let index = 0; index < size.chats; index += 1) {
      const id = `bot-${bots[index % bots.length] ?? bot}.topic-${Math.floor(index / bots.length) + 1}`;
      store.put(CHAT_OBJECT_TYPE, id, meta, "measure:seed");
      const count = id === longChat ? size.long : 4;
      for (let at = 0; at < count; at += 1) {
        append([messageFact(id, at, filler(at % 2 === 1 ? 800 : 120, at))]);
        if (id === longChat && at % 25 === 1) append(questionFacts(id, `${id}-q${at}`, true));
      }
      if (id !== longChat && index % 5 === 0) append(questionFacts(id, `${id}-q`, true));
    }
    if (facts.length > 0) store.append(facts);
    return { home, repo, client, bot, longChat };
  } finally {
    store.close();
  }
}
