import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../../src/chats/types.ts";
import type { RunRecord } from "../../src/tasks/run-record.ts";
import type { Task, TaskMessage } from "../../src/tasks/types.ts";
import {
  addedWords,
  lastRound,
  nextRound,
  roundPosts,
  roundShape,
  type NextRound,
  type RoundRestart,
} from "../../src/tasks/work-round.ts";

const NOW = 1_000_000;

function task(messages: readonly TaskMessage[], extra: Partial<Task> = {}): Task {
  return {
    id: "t1",
    owner: { type: "project", id: "p" },
    opener: { type: "chat", id: "me" },
    rules: { after: [], queue: "default", checks: [], doneBy: "accept", openerAuthorised: false },
    state: "working",
    step: "work",
    messages,
    head: 0,
    checked: -1,
    merged: -1,
    fails: 0,
    waived: [],
    accepted: false,
    prepareRun: 0,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}

const FIRST: TaskMessage = { text: "do it", time: 1 };
const RECORD: RunRecord = { sent: 1, failures: 0, head: 0, agent: "a", posted: "m1", continues: 0, retries: 0 };
const PROMPT: ChatMessage = { id: "m1", role: "person", text: "do it", attachments: [], time: 1, seq: 1 };
const RESTART: RoundRestart = { stoppedByServer: false, restarted: false, resumable: true };

function reply(extra: Partial<ChatMessage>): ChatMessage {
  return { id: "r1", role: "agent", text: "", attachments: [], time: 2, seq: 2, replyTo: ["m1"], ...extra };
}

function next(
  record: RunRecord | undefined,
  answer: ChatMessage | undefined,
  restart: Partial<RoundRestart> = {},
  messages: readonly TaskMessage[] = [FIRST],
): NextRound {
  const at = task(messages);
  const chat = record === undefined ? [] : answer === undefined ? [PROMPT] : [PROMPT, answer];
  return nextRound(at, lastRound(at, record, chat), { ...RESTART, ...restart }, () => NOW);
}

describe("what follows the last round of an agent", () => {
  const network = { failed: true, failureReason: "failed", retryable: true } as const;
  const cancelled = { failed: true, failureReason: "cancelled" } as const;
  const none = { continues: 0, retries: 0, retryReply: undefined, retryAt: undefined };
  const round = { kind: "round", again: false, networkContinue: false, tries: none } as const;

  test("a first round, a reply that did the work, and news after it", () => {
    expect(next(undefined, undefined)).toEqual(round);
    const well = reply({ text: "done" });
    expect(next(RECORD, well)).toEqual({ kind: "finished", reply: well });
    const more: TaskMessage = { text: "and this", time: 3 };
    expect(next({ ...RECORD, retries: 2, retryReply: "r0" }, well, {}, [FIRST, more])).toEqual(round);
  });

  test("a cancelled reply is continued three times, and one the server's stop ended is not counted", () => {
    expect(next({ ...RECORD, continues: 2 }, reply(cancelled))).toEqual({ ...round, tries: { ...none, continues: 3 } });
    expect(next({ ...RECORD, continues: 3 }, reply(cancelled))).toEqual({ kind: "stopped", reason: "the agent stopped (cancelled)" });
    expect(next({ ...RECORD, continues: 3 }, reply(cancelled), { stoppedByServer: true })).toEqual({
      ...round,
      tries: { ...none, continues: 3 },
    });
  });

  test("a passing failure waits longer each time, goes on when its wait ended, and stops after three tries", () => {
    for (const [retries, waitMs] of [[0, 10_000], [1, 60_000], [2, 300_000]] as const) {
      const until = NOW + waitMs;
      expect(next({ ...RECORD, continues: 1, retries }, reply(network))).toEqual({
        kind: "wait",
        begins: true,
        until,
        record: { ...RECORD, retries: retries + 1, retryReply: "r1", retryAt: until },
      });
    }
    const waiting = { ...RECORD, retries: 1, retryReply: "r1", retryAt: 5 };
    expect(next(waiting, reply(network))).toEqual({ kind: "wait", begins: false, until: 5, record: waiting });
    expect(next({ ...RECORD, retries: 3, retryReply: "r1" }, reply(network))).toEqual({
      ...round,
      networkContinue: true,
      tries: { ...none, retries: 3, retryReply: "r1" },
    });
    expect(next({ ...RECORD, retries: 3, retryReply: "r0" }, reply({ ...network, failureMessage: "no route" }))).toEqual({
      kind: "stopped",
      reason: "the agent stopped (failed): no route",
    });
  });

  test("a session that could not be resumed after a restart begins again", () => {
    const failed = reply({ failed: true, failureReason: "failed" });
    expect(next(RECORD, failed, { restarted: true })).toEqual({ ...round, again: true });
    expect(next(RECORD, failed, { restarted: true, resumable: false }).kind).toBe("stopped");
    expect(next(RECORD, failed).kind).toBe("stopped");
  });
});

describe("what a round gives its agent", () => {
  const words = { failure: undefined, networkContinue: false, earlier: [], closing: undefined };

  test("a new session gets everything; a session that goes on only what is new", () => {
    const at = task([FIRST, { text: "note", time: 2, note: true }, { text: "taken", time: 3, delivered: true }, { text: "new", time: 4 }]);
    const last = lastRound(at, RECORD, [PROMPT]);
    const base = { agent: "a", again: false, session: "s", answeredBefore: true };
    expect(roundShape(last, base)).toEqual({ full: false, answers: false });
    expect(roundShape(last, { ...base, agent: "b" }).full).toBe(true);
    expect(roundShape(last, { ...base, session: undefined }).full).toBe(true);
    expect(roundPosts(at, 1, false, words)).toEqual([{ text: "new", indices: [3] }]);
    expect(roundPosts(at, 1, true, words)).toEqual([
      { text: "do it\n\n---\n\ntaken\n\n---\n\nnew", indices: [0, 2, 3] },
    ]);
  });

  test("the server's words follow the last message, or are the message when there is none", () => {
    const at = task([FIRST, { text: "from the server", time: 2, sender: { type: "server" } }]);
    const posts = roundPosts(at, 0, true, { ...words, failure: "it failed", closing: "work here" });
    expect(posts).toEqual([
      { text: "do it", indices: [0] },
      { text: "from the server", sender: { type: "server" }, indices: [1], appended: "it failed\n\n---\n\nwork here" },
    ]);
    expect(addedWords(at, posts)).toEqual([{ index: 1, text: "it failed\n\n---\n\nwork here" }]);
    const alone = roundPosts(at, 2, false, words);
    expect(alone).toEqual([{ text: "Continue the task.", sender: { type: "server" }, indices: [] }]);
    expect(addedWords(at, alone)).toEqual([{ index: 1, text: "Continue the task." }]);
  });
});
