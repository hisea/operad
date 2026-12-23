// What the server answers, for the view tests of the desktop and the phone:
// each is the interface's own type, so a changed field fails the type check
// here. A test says only what matters to it.
import type { Bot, Chat, Message, TaskDetail, TaskSummary } from "../src/api/operad-api";

/** A task of project p1 whose chat is `chat-<id>`. */
export const task = (id: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  owner: { type: "project", id: "p1" },
  state: "pending",
  queue: "default",
  chat: `chat-${id}`,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

/** What a task's detail says when a test says nothing else of it, beyond its summary. */
export const UNTOLD: Pick<TaskDetail, "after" | "checks" | "doneBy" | "openerMayAccept" | "instructions" | "reports"> = {
  after: [],
  checks: [],
  doneBy: "accept",
  openerMayAccept: false,
  instructions: [],
  reports: [],
};

/** A task's detail: its summary, `UNTOLD`, and what `extra` says. */
export const taskDetail = (summary: TaskSummary, extra: Partial<TaskDetail> = {}): TaskDetail => ({
  ...UNTOLD,
  ...summary,
  ...extra,
});

/** A message of the agent's, unless `extra` says another. */
export const message = (id: string, text: string, extra: Partial<Message> = {}): Message => ({
  id,
  from: "agent",
  text,
  attachments: [],
  time: 1,
  ...extra,
});

/** The chat of bot b1, with nothing in it. */
export const chat = (extra: Partial<Chat> = {}): Chat => ({
  id: "chat-b1",
  kind: "bot",
  owner: "b1",
  agent: "claude",
  messages: [],
  questions: [],
  answered: [],
  lastEventId: "5",
  ...extra,
});

/** Bot b1, whose chat is `chat-b1`. */
export const bot = (extra: Partial<Bot> = {}): Bot => ({
  id: "b1",
  name: "Scout",
  agent: "claude",
  chat: "chat-b1",
  ...extra,
});
