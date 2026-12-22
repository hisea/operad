/**
 * What a bot's page lists, in one read: its own chat, its open topics, its open
 * one-off tasks and its repeating tasks, each with what its row says. The
 * order, the limits and the words are the apps' (`desktop/src/logic/botpage.ts`);
 * here is only what they are made from. A chat is read from the end of its
 * history, never whole.
 */

import { catalogModelName } from "../agents/index.ts";
import type { Bot } from "../bots/index.ts";
import type { PendingQuestion } from "../chats/index.ts";
import { isRepeatingStart } from "../tasks/rules.ts";
import { isScheduled, scheduledView } from "../tasks/scheduled.ts";
import type { Task } from "../tasks/types.ts";
import { botChatId, scheduledJson, taskSummary, type ResourcesOptions } from "./resources.ts";
import { lastLineOf, topicFields, topicIds } from "./topics.ts";

type Open = ReadonlyMap<string, readonly PendingQuestion[]>;

/** What a chat's row says: its last words, whether it works, and whether it waits for the person. */
async function chatFacts(options: ResourcesOptions, id: string, open: Open): Promise<{ readonly line?: string; readonly at?: number; readonly working: boolean; readonly waiting: boolean }> {
  if (options.chats.head(id) === undefined) return { working: false, waiting: false };
  const message = await options.chats.latestMessage(id);
  const line = message === undefined ? undefined : lastLineOf(message.text);
  return {
    ...(line === undefined ? {} : { line }),
    ...(message === undefined ? {} : { at: message.time }),
    working: await options.chats.running(id),
    waiting: open.has(id),
  };
}

export async function readBotPage(options: ResourcesOptions, bot: Bot): Promise<Record<string, unknown>> {
  const open = await options.chats.openQuestions();
  const main = await chatFacts(options, botChatId(bot.id), open);

  const topics: { readonly at: number; readonly chat: string; readonly json: Record<string, unknown> }[] = [];
  let closedTopics = 0;
  for (const id of topicIds(options, bot.id)) {
    const head = options.chats.head(id);
    if (head === undefined) continue;
    if (head.closedAt !== undefined) {
      closedTopics += 1;
      continue;
    }
    const facts = await chatFacts(options, id, open);
    const at = facts.at ?? head.createdAt;
    topics.push({ at, chat: id, json: { topic: topicFields(head, bot.id, facts.line, at), working: facts.working, waiting: facts.waiting } });
  }
  topics.sort((left, right) => right.at - left.at || (left.chat < right.chat ? 1 : -1));

  const tasks = options.tasks;
  const all: readonly Task[] = tasks === undefined ? [] : tasks.list({ owner: { type: "bot", id: bot.id } });
  const modelOf = (task: Task): string | undefined => tasks?.modelOf(task);
  const nameOf = (task: Task, model: string | undefined): string | undefined => catalogModelName(options.models, tasks?.agentOf(task) ?? bot.agent, model);
  const summary = (task: Task): Record<string, unknown> | undefined => (tasks === undefined ? undefined : taskSummary(tasks, task, options.bots, options.models));
  /** Waits for the person: it is pending, or it works and has a question open. */
  const waits = (task: Task): boolean => task.state === "pending" || (task.state === "working" && open.has(task.id));

  const oneOff = all.filter((task) => task.state !== "done" && task.state !== "closed" && task.seriesId === undefined && !isRepeatingStart(task.rules.start));
  const scheduled = all
    .filter((task) => isScheduled(task) && isRepeatingStart(task.rules.start))
    .sort((left, right) => left.createdAt - right.createdAt || (left.id < right.id ? -1 : 1));

  return {
    main: {
      ...(main.line === undefined ? {} : { lastLine: main.line }),
      ...(main.at === undefined ? {} : { lastAt: main.at }),
      working: main.working,
      waiting: main.waiting,
    },
    topics: topics.map((topic) => topic.json),
    closedTopics,
    tasks: oneOff.flatMap((task) => {
      const json = summary(task);
      return json === undefined ? [] : [{ task: json, asking: open.has(task.id) }];
    }),
    scheduled: scheduled.flatMap((task) => {
      const view = scheduledView(task, all, modelOf, nameOf);
      if (view === undefined) return [];
      // The latest run that waits, however old; the task itself when it waits to be confirmed.
      const runs = all.filter((run) => run.seriesId === task.id && waits(run)).sort((left, right) => right.createdAt - left.createdAt);
      const waiting = runs[0] ?? (waits(task) ? task : undefined);
      const json = waiting === undefined ? undefined : summary(waiting);
      return [{ scheduled: scheduledJson(view), ...(json === undefined ? {} : { waiting: json }) }];
    }),
  };
}
