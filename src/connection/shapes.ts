/** The JSON shapes the HTTP resources and the tools share: a task summary, messages and questions. */

import { catalogModelName, type ModelCatalog } from "../agents/index.ts";
import type { Bots } from "../bots/index.ts";
import { isPicture, type ChatMessage, type ChatMessageItem, type PendingQuestion } from "../chats/index.ts";
import { chainProgress } from "../tasks/chain-progress.ts";
import { offeredMessages } from "../tasks/reply.ts";
import { isFullQueueReason } from "../tasks/rules.ts";
import type { Task, Tasks } from "../tasks/types.ts";
import { noteLine, scheduleZone, taskReasonLine, taskReasonLineFor } from "./lines.ts";

type Json = Record<string, unknown>;

/** The chat of a bot has this id; a task's chat has the task's id. */
export const BOT_CHAT_PREFIX = "bot-";

/**
 * The id a project's own chat had. No chat answers to it: it is still what an older app is told a project's chat
 * is (and it shows the refusal), and what a task opened from a project's page records as its opener, as stored
 * tasks do. A chat stored under it stays in the store and is never read.
 */
export function formerProjectChatId(project: string): string {
  return `project-${project}`;
}

export function botChatId(bot: string): string {
  return `${BOT_CHAT_PREFIX}${bot}`;
}

export function optional<T>(key: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}

/** Whether a task's reason is one a person is told: why it waits, not what an earlier state said. */
export function showsReason(task: Task): task is Task & { readonly reason: string } {
  return (
    task.reason !== undefined &&
    (task.state === "queued" || task.state === "pending" || (task.state === "working" && isFullQueueReason(task.reason)))
  );
}

/** What a working check is started with again: a note of why, not something it waits for. */
const CHECK_AGAIN: ReadonlySet<string> = new Set(["checks-run-again", "checks-changed-run-again"]);

/** Whether a working task's step waits, for a worker node, a place or a merge, so nothing of it runs. */
function stepWaits(task: Task): boolean {
  return task.state === "working" && task.reason !== undefined && !CHECK_AGAIN.has(taskReasonLine(task.reason).code);
}

/** What a task's bars are drawn from: its chain's links, or the steps of a task with no chain. */
function stepsJson(tasks: Tasks, task: Task): Json {
  const progress = chainProgress(task);
  return progress === undefined ? { steps: tasks.barSteps(task) } : { progress };
}

export function taskSummary(
  tasks: Tasks,
  task: Task,
  bots: Bots | undefined,
  models?: ModelCatalog,
): Json {
  const offered = offeredMessages(task);
  const agent = tasks.agentOf(task) ?? (task.owner.type === "bot" ? bots?.find(task.owner.id)?.agent : undefined);
  const model = tasks.modelOf(task);
  return {
    id: task.id,
    ...optional("title", task.title),
    owner: { type: task.owner.type, id: task.owner.id },
    state: task.state,
    ...(task.reason !== undefined && showsReason(task)
      ? { reason: task.reason, reasonLine: taskReasonLineFor(task) }
      : {}),
    ...(task.state === "working" ? optional("step", task.step) : {}),
    // The line a step waits with is listed only for a full queue; that it waits is listed for every line.
    ...(stepWaits(task) ? { stepWaits: true } : {}),
    queue: task.rules.queue,
    ...optional("agent", agent),
    ...optional("model", model),
    ...optional("modelDisplayName", catalogModelName(models, agent, model)),
    chat: task.id,
    ...optional("reviewOf", task.review?.of),
    ...stepsJson(tasks, task),
    ...(offered.length === 0 ? {} : { offered: offered.map((message) => messageJson(message, scheduleZone(task))) }),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

export function messageItemJson(item: ChatMessageItem): Json {
  if (item.kind === "text" || item.kind === "thinking") {
    return { kind: item.kind, text: item.text };
  }
  return {
    kind: "tool",
    name: item.name,
    ...optional("summary", item.summary),
    result: item.result,
    ...optional("error", item.error),
    ...optional("reason", item.reason),
  };
}

/** A message as a client reads it, with the text the server added and its sender when stored. */
export function messageJson(message: Omit<ChatMessage, "seq">, zone?: string): Json {
  const sender = message.sender;
  return {
    id: message.id,
    from: message.role,
    text: message.text,
    ...(message.role === "note" || message.sender?.type === "server" ? { line: noteLine(message.text, zone) } : {}),
    ...optional("added", message.appendedForAgent === true ? undefined : message.appended),
    ...(sender === undefined
      ? {}
      : { sender: sender.type === "session" ? { type: "session", id: sender.id } : { type: sender.type } }),
    attachments: message.attachments.map((file) => ({
      name: file.name,
      type: file.type,
      size: file.size,
      picture: isPicture(file.type),
      ...optional("caption", file.caption),
    })),
    ...(message.failed === true ? { failed: true } : {}),
    ...optional("tookMs", message.tookMs),
    ...optional("tokens", message.tokens),
    ...optional("context", message.context),
    ...(message.items === undefined ? {} : { items: message.items.map(messageItemJson) }),
    ...optional("itemsOmitted", message.itemsOmitted),
    ...(message.newSession === true || message.newAgent === true ? { newSession: true } : {}),
    ...optional("memoryHint", message.memoryHint),
    time: message.time,
  };
}

export function questionJson(question: PendingQuestion): Json {
  return {
    id: question.id,
    text: question.prompt,
    ...(question.details === undefined
      ? {}
      : { details: question.details.map((detail) => ({ label: detail.label, value: detail.value })) }),
    ...(question.choices === undefined
      ? {}
      : {
          choices: question.choices.map((choice) => ({
            label: choice.label,
            ...optional("description", choice.description),
          })),
        }),
    ...optional("multiple", question.multiple),
    ...optional("freeText", question.freeText),
    ...optional("after", question.after),
    askedAt: question.askedAt,
  };
}
