/**
 * One round of a task's agent (ADR 0002 D3), decided from what is stored: what
 * the end of the last round means, what the next one is given, and in which
 * session. Pure functions: the runner reads the record and the chat, does what
 * is answered here, and writes the record.
 */

import { unansweredMessages } from "../chats/persistence.ts";
import type { ChatMessage } from "../chats/types.ts";
import { taskLinks } from "./links.ts";
import { unsent, type RunRecord } from "./run-record.ts";
import type { Task, TaskMessage } from "./types.ts";

/** How many cancelled rounds in a row are continued before a person is asked. */
const MAX_CONTINUES = 3;

/** How many passing failures in a row are tried again before a person is asked. */
const MAX_NETWORK_RETRIES = 3;

/** How long each try after a passing failure waits, growing with each try. */
const NETWORK_RETRY_WAIT_MS = [10_000, 60_000, 300_000] as const;

const CONTINUE_PROMPT = "Continue the task.";
const NETWORK_CONTINUE_PROMPT =
  "The last round stopped on a network error. Go on from what is in the worktree.";
const COMMIT_LINE = "Work in this folder, and commit your changes before you finish.";
/** What an agent is told when the server commits what it leaves. */
const SERVER_COMMITS_LINE = "Work in this folder.";

export function sessionOf(messages: readonly ChatMessage[]): string | undefined {
  return messages.findLast((item) => item.role === "agent" && item.sessionId !== undefined)
    ?.sessionId;
}

/** Where a task's agent stands: what it was given, how that ended, and what it does not have yet. */
export interface LastRound {
  readonly record: RunRecord | undefined;
  /** The agent's reply to the last prompt. */
  readonly reply: ChatMessage | undefined;
  /** The checks failed since the agent was last told of a failure. */
  readonly failed: boolean;
  /** The agent has something to be told. */
  readonly news: boolean;
  /** Messages in the chat that no reply answered. */
  readonly unanswered: readonly ChatMessage[];
}

export function lastRound(
  task: Task,
  record: RunRecord | undefined,
  messages: readonly ChatMessage[],
): LastRound {
  const failed = task.lastFailure !== undefined && (task.failures ?? 0) > (record?.failures ?? 0);
  const reply =
    record === undefined
      ? undefined
      : messages.findLast(
          (item) => item.role === "agent" && item.replyTo?.includes(record.posted) === true,
        );
  return {
    record,
    reply,
    failed,
    news: unsent(task, record).length > 0 || failed,
    unanswered: unansweredMessages(messages),
  };
}

/** The tries a round begins with, as the record keeps them. */
export type RoundTries = Pick<RunRecord, "continues" | "retries" | "retryReply" | "retryAt">;

export type NextRound =
  /** The last round did the work: its step ends with this reply. */
  | { readonly kind: "finished"; readonly reply: ChatMessage }
  /** A passing failure is tried again at `record.retryAt`; a new wait is stored first. */
  | { readonly kind: "wait"; readonly record: RunRecord; readonly until: number; readonly begins: boolean }
  /** The agent stopped and a person has to look. */
  | { readonly kind: "stopped"; readonly reason: string }
  | {
      readonly kind: "round";
      /** The session could not be resumed: the agent starts again from the record. */
      readonly again: boolean;
      /** The agent is told that a network error stopped it. */
      readonly networkContinue: boolean;
      readonly tries: RoundTries;
    };

/** What a restart says about the last round, beside what is stored of it. */
export interface RoundRestart {
  /** The server's own stop ended the round. */
  readonly stoppedByServer: boolean;
  /** No round ended well since the server started. */
  readonly restarted: boolean;
  /** The agent's session can go on here. */
  readonly resumable: boolean;
}

/** What follows the last round: its step ends, it waits, it stopped, or a new round begins. */
export function nextRound(
  task: Task,
  last: LastRound,
  restart: RoundRestart,
  now: () => number,
): NextRound {
  const { record, reply } = last;
  const ended = last.news || last.unanswered.length > 0 || record?.head !== task.head ? undefined : reply;
  if (ended !== undefined && record !== undefined) {
    return ended.failed === true
      ? afterFailedReply(record, ended, restart, now)
      : { kind: "finished", reply: ended };
  }
  const well = reply !== undefined && reply.failed !== true;
  return {
    kind: "round",
    again: false,
    networkContinue: triedAgain(record, reply),
    tries: {
      continues: 0,
      retries: well ? 0 : (record?.retries ?? 0),
      retryReply: well ? undefined : record?.retryReply,
      retryAt: well ? undefined : record?.retryAt,
    },
  };
}

/** Whether the failure of this reply has had its wait and is tried again now. */
function triedAgain(record: RunRecord | undefined, reply: ChatMessage | undefined): boolean {
  return (
    record?.retryReply !== undefined &&
    record.retryAt === undefined &&
    reply?.id === record.retryReply &&
    reply.failed === true &&
    reply.retryable === true
  );
}

/** A reply that failed, with nothing new to tell the agent: continued, tried again, begun again, or a person looks. */
function afterFailedReply(
  record: RunRecord,
  reply: ChatMessage,
  restart: RoundRestart,
  now: () => number,
): NextRound {
  const tries = { retries: record.retries, retryReply: record.retryReply, retryAt: record.retryAt };
  const networkContinue = triedAgain(record, reply);
  if (reply.failureReason === "cancelled" && (restart.stoppedByServer || record.continues < MAX_CONTINUES)) {
    const continues = restart.stoppedByServer ? record.continues : record.continues + 1;
    return { kind: "round", again: false, networkContinue, tries: { ...tries, continues } };
  }
  const known = record.retryReply === reply.id;
  if (
    reply.failureReason === "failed" &&
    reply.retryable === true &&
    (known || record.retries < MAX_NETWORK_RETRIES)
  ) {
    if (!known) return newWait(record, reply.id, now());
    if (record.retryAt !== undefined) {
      return { kind: "wait", record: { ...record, continues: 0 }, until: record.retryAt, begins: false };
    }
    return { kind: "round", again: false, networkContinue: true, tries: { ...tries, continues: 0 } };
  }
  if (restart.restarted && reply.text.length === 0 && restart.resumable) {
    // The agent could not resume its session: start again from the record.
    return { kind: "round", again: true, networkContinue, tries: { ...tries, continues: 0 } };
  }
  const detail = reply.failureMessage === undefined ? "" : `: ${reply.failureMessage}`;
  return { kind: "stopped", reason: `the agent stopped (${reply.failureReason ?? "failed"})${detail}` };
}

function newWait(record: RunRecord, reply: string, now: number): NextRound {
  const retries = record.retries + 1;
  const waitMs =
    NETWORK_RETRY_WAIT_MS[retries - 1] ??
    NETWORK_RETRY_WAIT_MS[NETWORK_RETRY_WAIT_MS.length - 1] ??
    0;
  const until = now + waitMs;
  return {
    kind: "wait",
    record: { ...record, continues: 0, retries, retryReply: reply, retryAt: until },
    until,
    begins: true,
  };
}

/** How the next prompt reaches the agent. */
export interface RoundShape {
  /** A new session is given everything the task says, not only what is new. */
  readonly full: boolean;
  /** The messages already in the chat are answered as they are; nothing is posted. */
  readonly answers: boolean;
}

/**
 * Messages still unanswered are answered first, in the session they can
 * resume; without one, only a first round holds everything recorded.
 */
export function roundShape(
  last: LastRound,
  round: {
    readonly agent: string;
    readonly again: boolean;
    readonly session: string | undefined;
    /** The agent replied in this chat before. */
    readonly answeredBefore: boolean;
  },
): RoundShape {
  const changedAgent = last.record !== undefined && last.record.agent !== round.agent;
  return {
    full: round.again || changedAgent || round.session === undefined,
    answers:
      last.unanswered.length > 0 &&
      !last.news &&
      !changedAgent &&
      (round.session !== undefined || !round.answeredBefore),
  };
}

/** What the record keeps of a round that posts nothing: the last prompt stays, or in a first round the message there. */
export function answeredAsTheyAre(task: Task, last: LastRound): Pick<RunRecord, "posted" | "sent"> {
  const { record } = last;
  if (record !== undefined && record.posted !== "") return { posted: record.posted, sent: record.sent };
  return { posted: last.unanswered.at(-1)?.id ?? "", sent: task.messages.length };
}

/** One message of a prompt, and which of the task's messages it holds. */
export interface RoundPost {
  readonly text: string;
  readonly sender?: TaskMessage["sender"];
  /** What the server adds after the text. */
  readonly appended?: string | undefined;
  readonly indices: readonly number[];
}

// Keep one joined message when the sender is the same; only different
// senders need separate messages so read_task reports each one.
function senderKey(sender: TaskMessage["sender"]): string {
  return sender === undefined || sender.type === "person"
    ? "person"
    : sender.type === "session"
      ? `session:${sender.id}`
      : "server";
}

const PARTS = "\n\n---\n\n";

/** The task's messages a round gives, the ones of one sender after another joined. */
function givenMessages(task: Task, sent: number, full: boolean): RoundPost[] {
  const sources = task.messages
    .map((item, index) => ({ item, index }))
    .slice(full ? 0 : sent)
    .filter(({ item }) => item.note !== true && (full || item.delivered !== true));
  const posts: RoundPost[] = [];
  for (const { item, index } of sources) {
    const last = posts.at(-1);
    // A person's line that may name a skill stays the start of its own message, where it is read.
    const typedLine = task.owner.type === "bot" && senderKey(item.sender) === "person" && item.text.startsWith("/");
    if (last !== undefined && !typedLine && senderKey(last.sender) === senderKey(item.sender)) {
      posts[posts.length - 1] = {
        ...last,
        text: `${last.text}${PARTS}${item.text}`,
        indices: [...last.indices, index],
      };
    } else {
      posts.push({
        text: item.text,
        indices: [index],
        ...(item.sender === undefined ? {} : { sender: item.sender }),
      });
    }
  }
  return posts;
}

/** What the server says in a prompt, each undefined when it does not hold. */
export interface ServerWords {
  readonly failure: string | undefined;
  readonly networkContinue: boolean;
  /** The result of the link before the task's own, and the commit it is on. */
  readonly earlier: readonly string[];
  /** How the agent works in its folder, for a new session. */
  readonly closing: string | undefined;
}

/** The messages one round posts, in order; there is always one. */
export function roundPosts(
  task: Task,
  sent: number,
  full: boolean,
  words: ServerWords,
): readonly RoundPost[] {
  const posts = givenMessages(task, sent, full);
  const trailing = [
    ...(words.failure === undefined ? [] : [words.failure]),
    ...(words.networkContinue ? [NETWORK_CONTINUE_PROMPT] : []),
    ...words.earlier,
  ];
  if (posts.length === 0) {
    posts.push({
      text: trailing.shift() ?? CONTINUE_PROMPT,
      sender: { type: "server" },
      indices: [],
    });
  }
  if (words.closing !== undefined) trailing.push(words.closing);
  const last = posts.at(-1);
  if (last !== undefined && trailing.length > 0) {
    posts[posts.length - 1] = { ...last, appended: trailing.join(PARTS) };
  }
  return posts;
}

/** What the first round of a task's own link is told of the separate link before it. */
export function earlierLink(
  task: Task,
  resultOf: (id: string) => string | undefined,
  commit: string | undefined,
): readonly string[] {
  const previous = taskLinks(task).findLast((item) => item.state === "passed" && item.taskId !== undefined);
  if (previous?.taskId === undefined) return [];
  const result = resultOf(previous.taskId);
  return [
    ...(result === undefined ? [] : [`${previous.kind}:\n${result}`]),
    ...(commit === undefined ? [] : [`Commit: ${commit}`]),
  ];
}

/** How an agent works in its folder: it may write, and who commits, or it only reads a commit. */
export function closingLine(
  access: { readonly mayWrite: boolean; readonly serverCommits: boolean },
  commit: string | undefined,
): string {
  if (!access.mayWrite) return `Read only: change no file. The commit to review is ${commit ?? ""}.`;
  return access.serverCommits ? SERVER_COMMITS_LINE : COMMIT_LINE;
}

/** The server's words in a prompt, by the task message they are kept with. */
export function addedWords(
  task: Task,
  posts: readonly RoundPost[],
): readonly { readonly index: number; readonly text: string }[] {
  return posts.flatMap((post) => {
    const index = post.indices.at(-1) ?? task.messages.length - 1;
    const text =
      post.indices.length === 0
        ? [post.text, post.appended].filter((part) => part !== undefined).join(PARTS)
        : (post.appended ?? "");
    return index >= 0 && text.length > 0 ? [{ index, text }] : [];
  });
}
