/**
 * The inbox's entries: pending tasks, the questions agents ask the person,
 * and a Tailscale login link when the node waits for one. The HTTP inbox and
 * the today answer both read this one function.
 */

import { botOfChat, type Bots } from "../bots/index.ts";
import type { ModelCatalog } from "../agents/index.ts";
import type { Chats } from "../chats/index.ts";
import { tailnetLoginItem } from "./tailnet/index.ts";
import type { Store } from "../store/index.ts";
import { readTasksStored } from "../tasks/persistence.ts";
import type { Task, Tasks } from "../tasks/types.ts";
import {
  BOT_CHAT_PREFIX,
  PROJECT_CHAT_PREFIX,
  botChatId,
  projectChatId,
  questionJson,
  taskSummary,
} from "./shapes.ts";
import type { ServedProject } from "./tools.ts";

type Json = Record<string, unknown>;

/** One active task of a project or a bot with the tasks it belongs to. */
export interface InboxTaskFound {
  readonly task: Task;
  readonly tasks: Tasks;
  readonly project?: ServedProject | undefined;
}

/** One inbox entry with what the today answer needs to place it in its project. */
export interface InboxEntry {
  readonly time: number;
  readonly key: string;
  readonly item: Json;
  readonly project?: string | undefined;
  readonly task?: Task | undefined;
}

export interface InboxSources {
  readonly store: Store;
  readonly chats: Chats;
  readonly projects: readonly ServedProject[];
  /** The tasks of the home, where the bots' own tasks are. */
  readonly tasks?: Tasks | undefined;
  readonly bots?: Bots | undefined;
  readonly models?: ModelCatalog | undefined;
}

export interface InboxRead {
  readonly entries: readonly InboxEntry[];
  /** Every pending or working task the inbox looked at, in id order. */
  readonly active: readonly InboxTaskFound[];
}

function byTimeThenKey(leftTime: number, leftKey: string, rightTime: number, rightKey: string): number {
  if (leftTime !== rightTime) return leftTime - rightTime;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

function ownChatIds(sources: InboxSources): string[] {
  const bots = (sources.bots?.list() ?? []).map((bot) => botChatId(bot.id));
  // The chats a bot has beside its own (one per Telegram topic).
  const beside = sources.chats
    .ids()
    .filter(
      (id) =>
        id.startsWith(BOT_CHAT_PREFIX) &&
        id.includes(".") &&
        bots.includes(botChatId(botOfChat(id) ?? "")),
    );
  return [...sources.projects.map((project) => projectChatId(project.id)), ...bots, ...beside];
}

/** The pending and working tasks of the served projects and the bots, read from their rows only. */
function activeTasks(sources: InboxSources): readonly InboxTaskFound[] {
  const projectById = new Map(sources.projects.map((project) => [project.id, project]));
  const botIds = new Set((sources.bots?.list() ?? []).map((bot) => bot.id));
  const found: InboxTaskFound[] = [];
  for (const state of ["pending", "working"]) {
    for (const task of readTasksStored(sources.store, { state })) {
      if (task.owner.type === "project") {
        const project = projectById.get(task.owner.id);
        if (project !== undefined) found.push({ task, tasks: project.projects.tasks, project });
      } else if (sources.tasks !== undefined && botIds.has(task.owner.id)) {
        found.push({ task, tasks: sources.tasks });
      }
    }
  }
  return found.sort((left, right) => (left.task.id < right.task.id ? -1 : left.task.id > right.task.id ? 1 : 0));
}

/** The inbox entries with their place, in the inbox's order. */
export async function inboxRead(sources: InboxSources): Promise<InboxRead> {
  const active = activeTasks(sources);
  const open = await sources.chats.openQuestions();
  const entries: InboxEntry[] = [];
  for (const { task, tasks, project } of active) {
    if (task.state === "pending") {
      entries.push({
        time: task.updatedAt,
        key: task.id,
        item: { kind: "task", task: taskSummary(tasks, task, sources.bots, sources.models) },
        ...(project === undefined ? {} : { project: project.id }),
        task,
      });
    } else {
      for (const question of open.get(task.id) ?? []) {
        entries.push({
          time: question.askedAt,
          key: `${task.id}\u0000${question.id}`,
          item: {
            kind: "question",
            chat: task.id,
            question: questionJson(question),
            task: taskSummary(tasks, task, sources.bots, sources.models),
          },
          ...(project === undefined ? {} : { project: project.id }),
          task,
        });
      }
    }
  }
  for (const id of ownChatIds(sources)) {
    const project = id.startsWith(PROJECT_CHAT_PREFIX) ? id.slice(PROJECT_CHAT_PREFIX.length) : undefined;
    for (const question of open.get(id) ?? []) {
      entries.push({
        time: question.askedAt,
        key: `${id}\u0000${question.id}`,
        item: { kind: "question", chat: id, question: questionJson(question) },
        ...(project === undefined ? {} : { project }),
      });
    }
  }
  const login = tailnetLoginItem(sources.store);
  if (login !== undefined) {
    entries.push({
      time: login.checkedAt,
      key: "\u0000login",
      item: { kind: "login", prompt: login.prompt, url: login.url },
    });
  }
  entries.sort((left, right) => byTimeThenKey(left.time, left.key, right.time, right.key));
  return { entries, active };
}
