/**
 * The one way a message reaches a task (ADR 0002 D3): it is stored first, then
 * offered to the session that works on the task, and the caller waits for the
 * store only. A session may say that it took a message much later, at its next
 * step; until then the message is `offered`. One that was not taken, or whose
 * offer a killed server left open, goes to the next round.
 */

import type { ChatMessage, Chats } from "../chats/types.ts";
import { taskMessageId } from "../store/index.ts";
import { taskLinks } from "./links.ts";
import type { Task, TaskMessageSender, Tasks } from "./types.ts";

export interface StoredReply {
  /** The task the message is in: a new one after a reply to a done task. */
  readonly task: Task;
  /** A running session is offered the message now; whether it takes it is not known yet. */
  readonly offered: boolean;
}

/** Whether the task's agent works now, in a chat that can be offered a message. */
async function atWork(tasks: Tasks, chats: Chats, id: string): Promise<boolean> {
  if ((await chats.get(id)) === undefined) return false;
  const task = tasks.get(id);
  return task?.state === "working" && task.step === "work";
}

/** Stores a message of a task and offers it to the running session; resolves once it is stored. */
export async function replyToTask(
  tasks: Tasks,
  chats: Chats,
  id: string,
  text: string,
  sender?: TaskMessageSender,
): Promise<StoredReply> {
  const before = tasks.get(id);
  // A chain's open link with a task of its own is given the message by the runner, in this same way.
  const link =
    before?.state === "working" && before.step === "work"
      ? taskLinks(before).find((item) => item.state === "open")?.taskId
      : undefined;
  const offered = await atWork(tasks, chats, link ?? id);
  const task = tasks.reply(id, text, { offered: offered && link === undefined, sender });
  // A task's messages only grow, so the index stays this message's.
  const at = task.messages.length - 1;
  if (task.id !== id || task.messages[at]?.offered !== true) return { task, offered: offered && link !== undefined };
  // Not waited for. An offer that cannot be settled (the server stops) stays open and goes to the next round.
  void offer(tasks, chats, id, at, text, sender).catch(() => undefined);
  return { task, offered: true };
}

async function offer(
  tasks: Tasks,
  chats: Chats,
  id: string,
  at: number,
  text: string,
  sender: TaskMessageSender | undefined,
): Promise<void> {
  try {
    await chats.deliver(id, text, {
      sender,
      messageId: taskMessageId(id, at),
      // Before the round can end, so no next round finds a message still offered that this one took.
      taken: () => tasks.settleOffer(id, at, true),
    });
  } finally {
    // Changes nothing when it was taken.
    tasks.settleOffer(id, at, false);
  }
}

/** The messages offered and not yet settled, as the chat holds them once they are taken: the same ids. */
export function offeredMessages(task: Task): readonly Omit<ChatMessage, "seq">[] {
  return task.messages.flatMap((message, at) =>
    message.offered !== true
      ? []
      : [
          {
            id: taskMessageId(task.id, at),
            role: "person" as const,
            text: message.text,
            attachments: [],
            ...(message.sender === undefined ? {} : { sender: message.sender }),
            time: message.time,
          },
        ],
  );
}

/**
 * Settles the offers a killed server left open; called when no round of the
 * task runs. One the chat holds was taken. Answers whether there was any.
 */
export async function settleLeftOffers(tasks: Tasks, chats: Chats, task: Task): Promise<boolean> {
  if (!task.messages.some((message) => message.offered === true)) return false;
  const held = new Set((await chats.get(task.id))?.messages.map((message) => message.id));
  for (const [at, message] of task.messages.entries()) {
    if (message.offered === true) tasks.settleOffer(task.id, at, held.has(taskMessageId(task.id, at)));
  }
  return true;
}
