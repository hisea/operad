/**
 * What the server tells a session about the tasks it opened, in the shape
 * Claude Code shows as a channel message. It is built from the task and its
 * chat, so the opener hears of it whether or not an agent reported.
 */

import { CHAT_OBJECT_TYPE, QUESTION_FACT, type Chats } from "../chats/index.ts";
import { isRecord, messageOf } from "../platform/support.ts";
import { TOLD_OBJECT_TYPE, toldId, type JsonObject, type Store } from "../store/index.ts";
import { TASK_OBJECT_TYPE } from "../tasks/persistence.ts";
import type { Task, Tasks } from "../tasks/types.ts";
import { chatOfBotSession } from "./bot-session.ts";
import { grantSees, type SessionGrant } from "./tokens.ts";
import { clipEvent, type ServedProject } from "./tools.ts";

/** The experimental capability Claude Code reads a channel declaration from. */
export const CHANNEL_CAPABILITY = "claude/channel";

/** The notification method a channel event is sent with. */
export const CHANNEL_METHOD = "notifications/claude/channel";

export const CHANNEL_INSTRUCTIONS =
  "Events about tasks you opened arrive as `<channel>` blocks with the meta attributes `id`, `project`, `state` and `reason`. `reason` is `waiting` (the task is pending or asks a question), `ended` (it is done or closed) or `report` (its agent reported something). They are one-way; use the tools to read the task, answer its question or reply.";

export interface ChannelNotification {
  readonly content: string;
  readonly meta: {
    readonly id: string;
    readonly project: string;
    readonly state: string;
    readonly reason: "waiting" | "ended" | "report";
  };
}

/** What the session was already told, so a reconnect repeats nothing. */
interface Told {
  readonly key: string;
  readonly reports: number;
  readonly questions: readonly number[];
}

export interface FeedOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly served: readonly ServedProject[];
  /** The home's tasks, where a bot's own tasks are; a bot is told of those too. */
  readonly tasks?: Tasks | undefined;
  /** The grant now, or undefined once revoked. */
  readonly grant: () => SessionGrant | undefined;
  readonly send: (notification: ChannelNotification) => void;
  /** Called when the token stopped working. */
  readonly revoked: () => void;
  readonly log: (message: string) => void;
}

export interface Feed {
  close(): void;
}

/** What `read` makes of the objects of one type, read again only after one of them was written. */
export function readOnChange<T>(store: Store, type: string, read: () => T): () => T {
  let last: { readonly stamp: string; readonly value: T } | undefined;
  return () => {
    // The stamp is taken first: a write during the read makes the next call read again.
    const stamp = store.changeStamp(type);
    if (last?.stamp !== stamp) last = { stamp, value: read() };
    return last.value;
  };
}

function decodeTold(data: JsonObject | undefined): Told | undefined {
  if (typeof data?.key !== "string" || typeof data.reports !== "number") return undefined;
  const questions = Array.isArray(data.questions)
    ? data.questions.filter((seq): seq is number => typeof seq === "number")
    : [];
  return { key: data.key, reports: data.reports, questions };
}

/**
 * What the store says a session was told of a task. The session's rows are
 * read together once, for a connect that looks at each of its tasks; after
 * any of these objects was written, only the row asked for is read.
 */
function toldReader(store: Store, session: string): (task: string) => Told | undefined {
  // The stamp is taken first: a write during the read makes the next look read again.
  const stamp = store.changeStamp(TOLD_OBJECT_TYPE);
  const rows = new Map<string, JsonObject>();
  let cursor: string | undefined;
  do {
    const page = store.list(TOLD_OBJECT_TYPE, {
      prefix: toldId(session, ""),
      ...(cursor === undefined ? {} : { cursor }),
      limit: 1000,
    });
    for (const { id, data } of page.objects) rows.set(id, data);
    cursor = page.next;
  } while (cursor !== undefined);
  return (task) => {
    const id = toldId(session, task);
    return decodeTold(store.changeStamp(TOLD_OBJECT_TYPE) === stamp ? rows.get(id) : store.get(TOLD_OBJECT_TYPE, id)?.data);
  };
}

function writeTold(store: Store, session: string, task: string, told: Told): void {
  const { key, reports, questions } = told;
  store.put(TOLD_OBJECT_TYPE, toldId(session, task), { key, reports, questions: [...questions] }, "connection:told");
}

/** Changes with each new arrival at pending, done or closed. */
function stateKey(task: Task): string {
  if (task.state !== "pending" && task.state !== "done" && task.state !== "closed") return "";
  return `${task.state}|${task.reason ?? ""}|${task.head}|${task.messages.length}`;
}

interface LastText {
  readonly text: string;
  readonly kind: "message" | "result";
  readonly index?: number;
}

async function lastMessage(chats: Chats, task: Task): Promise<LastText | undefined> {
  const chat = await chats.get(task.id);
  const messages = chat?.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (item !== undefined && item.role === "agent" && item.text.length > 0) {
      return { text: item.text, kind: "message", index };
    }
  }
  return task.result === undefined ? undefined : { text: task.result, kind: "result" };
}

function named(task: Task): string {
  return task.title === undefined ? task.id : `${task.id} "${task.title.replace(/[\r\n]+/g, " ")}"`;
}

function notification(
  task: Task,
  reason: ChannelNotification["meta"]["reason"],
  content: string,
): ChannelNotification {
  return { content, meta: { id: task.id, project: task.owner.id, state: task.state, reason } };
}

/** Whether this session opened the task: by its own id, or, for a bot, as the chat that opened it. */
function openedBy(task: Task, grant: SessionGrant): boolean {
  if (task.opener.type === "session") return task.opener.id === grant.session;
  return task.opener.type === "chat" && grant.bot !== undefined && task.opener.id === chatOfBotSession(grant.session);
}

/** Sends what the session has not heard yet, then each change as it is stored. */
export function openFeed(options: FeedOptions): Feed {
  const { store } = options;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();
  const toldBy = new Map<string, (task: string) => Told | undefined>();
  const toldOf = (session: string, task: string): Told | undefined => {
    const read = toldBy.get(session) ?? toldReader(store, session);
    toldBy.set(session, read);
    return read(task);
  };

  const tell = async (id: string): Promise<void> => {
    if (closed) return;
    const grant = options.grant();
    if (grant === undefined) {
      options.revoked();
      return;
    }
    const project = options.served.find((item) => grantSees(grant, item.id));
    const found = project?.projects.tasks.get(id) ?? options.tasks?.get(id);
    // A project's task the grant sees, or a task of the bot itself: never another bot's.
    const task =
      found !== undefined &&
      ((found.owner.type === "project" && grantSees(grant, found.owner.id)) ||
        (found.owner.type === "bot" && grant.bot !== undefined && found.owner.id === grant.bot))
        ? found
        : undefined;
    if (task === undefined || !openedBy(task, grant)) return;
    const before = toldOf(grant.session, id);
    const key = stateKey(task);
    const reports = task.reports ?? [];
    const openQuestions = (await options.chats.openQuestions(id)).get(id) ?? [];
    const toldQuestions = new Set(before?.questions ?? []);
    const newQuestions = openQuestions.filter((question) => !toldQuestions.has(question.seq));
    // A task nothing was told of has no entry, which reads as this one: none is written for it.
    if (
      (before?.key ?? "") === key &&
      (before?.reports ?? 0) === reports.length &&
      newQuestions.length === 0
    ) {
      return;
    }
    const out: ChannelNotification[] = [];
    for (const report of reports.slice(before?.reports ?? 0)) {
      if (report.silent) continue;
      out.push(notification(task, "report", `${named(task)} reports:\n\n${clipEvent(report.text, task.id, "report")}`));
    }
    if (key !== "" && key !== before?.key) {
      const last = await lastMessage(options.chats, task);
      const why = task.state === "pending" && task.reason !== undefined ? `: ${task.reason}` : "";
      const said = last === undefined ? "" : `\n\n${clipEvent(last.text, task.id, last.kind, last.index)}`;
      out.push(
        notification(
          task,
          task.state === "pending" ? "waiting" : "ended",
          `${named(task)} is ${task.state}${why}${said}`,
        ),
      );
    }
    for (const question of newQuestions) {
      out.push(notification(task, "waiting", clipEvent(question.prompt, task.id, "question")));
    }
    if (closed) return;
    for (const item of out) options.send(item);
    writeTold(store, grant.session, id, {
      key,
      reports: reports.length,
      questions: [...toldQuestions, ...newQuestions.map((question) => question.seq)],
    });
  };

  const later = (id: string): void => {
    queue = queue.then(() => tell(id)).catch((error: unknown) => {
      options.log(`telling about task ${id} failed: ${messageOf(error)}`);
    });
  };

  const stop = store.watch((fact) => {
    if (fact.object?.type === TASK_OBJECT_TYPE) later(fact.object.id);
    else if (fact.object?.type === CHAT_OBJECT_TYPE && fact.kind === QUESTION_FACT) {
      later(fact.object.id);
    }
  });
  const grant = options.grant();
  for (const project of options.served) {
    if (grant === undefined || !grantSees(grant, project.id)) continue;
    const mine = project.projects.tasks.list({
      owner: { type: "project", id: project.id },
      opener: { type: "session", id: grant.session },
    });
    for (const task of mine) later(task.id);
  }
  if (grant?.bot !== undefined && options.tasks !== undefined) {
    const own = options.tasks.list({
      owner: { type: "bot", id: grant.bot },
      opener: { type: "session", id: grant.session },
    });
    for (const task of own) later(task.id);
    const chat = chatOfBotSession(grant.session);
    if (chat !== undefined) {
      for (const task of options.tasks.list({ owner: { type: "bot", id: grant.bot }, opener: { type: "chat", id: chat } })) later(task.id);
    }
  }
  return {
    close() {
      if (closed) return;
      closed = true;
      stop();
    },
  };
}
