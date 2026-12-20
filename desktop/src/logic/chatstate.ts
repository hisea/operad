import {
  readEvents,
  type AnsweredQuestion,
  type Chat,
  type Context,
  type ChatEvent,
  type Message,
  type OperadClient,
  type Question,
  type QuestionEndReason,
  type StreamEvent,
  type TaskSummary,
} from "../api/operad-api";
import { withStep, type LiveStep } from "./transcript";
import { WORDS } from "./words";

/** A question that is no longer open, shown in place and read only. */
export interface EndedQuestion {
  readonly id: string;
  readonly text: string;
  readonly reason: QuestionEndReason;
  /** What was answered, when the chat's read or this window knows it. */
  readonly answer?: string;
}

/** What the chat page shows: the chat as read, with the stream's events applied in order. */
export interface ChatView {
  readonly id: string;
  readonly kind: Chat["kind"];
  readonly owner: string;
  readonly agent?: string;
  readonly model?: string;
  /** How much of the model's context is used, when the agent said both numbers: the latest agent reply's. */
  readonly context?: Context;
  readonly messages: readonly Message[];
  readonly questions: readonly Question[];
  readonly ended: readonly EndedQuestion[];
  readonly task?: TaskSummary;
  /** The agent's reply while it is written; empty when none is. */
  readonly output: string;
  /** The steps of that reply as the stream sent them; empty when none were. */
  readonly steps: readonly LiveStep[];
  /** The id of the last event applied, sent as Last-Event-ID on a reconnect. */
  readonly lastEventId: string;
}

function answerText(answered: AnsweredQuestion): string | undefined {
  const { answer } = answered;
  if (answer.skipped === true) return undefined;
  const parts = [...(answer.choices ?? []), ...(answer.text === undefined ? [] : [answer.text])];
  return parts.length === 0 ? undefined : WORDS.joined(parts);
}

export function chatView(chat: Chat): ChatView {
  return {
    id: chat.id,
    kind: chat.kind,
    owner: chat.owner,
    ...(chat.agent === undefined ? {} : { agent: chat.agent }),
    ...(chat.model === undefined ? {} : { model: chat.model }),
    ...(chat.context === undefined ? {} : { context: chat.context }),
    messages: chat.messages,
    questions: chat.questions,
    ended: chat.answered.map((answered) => {
      const answer = answerText(answered);
      return { id: answered.id, text: answered.text, reason: "answered" as const, ...(answer === undefined ? {} : { answer }) };
    }),
    ...(chat.task === undefined ? {} : { task: chat.task }),
    output: "",
    steps: [],
    lastEventId: chat.lastEventId,
  };
}

/** One event of the chat's stream applied to what the page shows. */
export function applyEvent(view: ChatView, event: StreamEvent<ChatEvent>): ChatView {
  const next = event.id === undefined ? view : { ...view, lastEventId: event.id };
  const data = event.data;
  switch (data.type) {
    case "message": {
      const known = next.messages.some((message) => message.id === data.message.id);
      // An agent's reply brings its own numbers, or none: an older reply's are never kept beside it.
      const reply = data.message.from === "agent" && !known;
      const { context: _older, ...withoutContext } = next;
      return {
        ...(reply ? withoutContext : next),
        ...(reply && data.message.context !== undefined ? { context: data.message.context } : {}),
        messages: known ? next.messages : [...next.messages, data.message],
        // The agent's message replaces its reply so far, and the steps it brings replace those sent.
        output: data.message.from === "agent" ? "" : next.output,
        steps: data.message.from === "agent" ? [] : next.steps,
      };
    }
    case "question":
      if (next.questions.some((question) => question.id === data.question.id)) return next;
      return { ...next, questions: [...next.questions, data.question] };
    case "question-end": {
      const open = next.questions.find((question) => question.id === data.question);
      const questions = next.questions.filter((question) => question.id !== data.question);
      if (open === undefined || next.ended.some((ended) => ended.id === data.question)) return { ...next, questions };
      return { ...next, questions, ended: [...next.ended, { id: open.id, text: open.text, reason: data.reason }] };
    }
    case "task":
      return { ...next, task: data.task };
    case "item":
      // A step of the reply being written, at its place and after the words before it. Words are not sent as items.
      return data.item.kind === "text"
        ? next
        : { ...next, steps: withStep(next.steps, data.index, data.item, data.at) };
    case "output":
      return { ...next, output: next.output.slice(0, data.from) + data.text };
    case "waiting":
    case "waiting-edit":
    case "waiting-end":
      // Only a client that asks for them gets these; this page shows no waiting messages yet.
      return next;
  }
}

/** Records the answer this window gave, so the question shows it once it ends. */
export function rememberAnswer(view: ChatView, question: string, answer: string): ChatView {
  const open = view.questions.find((item) => item.id === question);
  if (open === undefined) return view;
  return {
    ...view,
    questions: view.questions.filter((item) => item.id !== question),
    ended: [...view.ended.filter((item) => item.id !== question), { id: open.id, text: open.text, reason: "answered", answer }],
  };
}

export type FollowState = "live" | "reconnecting";

export interface FollowOptions {
  readonly client: OperadClient;
  readonly chat: string;
  /** The event id to follow from: the chat read's `lastEventId`. */
  readonly from: string;
  readonly onEvent: (event: StreamEvent<ChatEvent>) => void;
  readonly onState?: (state: FollowState) => void;
  readonly signal: AbortSignal;
  /** Waits before a reconnect; a test passes one that does not wait. */
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The wait before the n-th reconnect: 0.5 s doubling up to 15 s. */
export function reconnectDelay(attempt: number): number {
  return Math.min(15_000, 500 * 2 ** attempt);
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((done) => {
    const id = setTimeout(done, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(id);
        done();
      },
      { once: true },
    );
  });

/** What following any stream takes: how to open it from an event id, and what to do with its events. */
export interface FollowStreamOptions<T> {
  /** Opens the stream; `last` is the id of the last event seen, if any. */
  readonly open: (last: string | undefined, signal: AbortSignal) => Promise<Response>;
  /** The event id to follow from; empty to start without one. */
  readonly from: string;
  readonly onEvent: (event: StreamEvent<T>) => void;
  readonly onState?: (state: FollowState) => void;
  readonly signal: AbortSignal;
  /** Waits before a reconnect; a test passes one that does not wait. */
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Follows a chat's stream (see `followStream`). */
export function followChat(options: FollowOptions): Promise<void> {
  return followStream<ChatEvent>({
    open: (last, signal) => options.client.chatEvents(options.chat, last, undefined, signal),
    from: options.from,
    onEvent: options.onEvent,
    ...(options.onState === undefined ? {} : { onState: options.onState }),
    signal: options.signal,
    ...(options.wait === undefined ? {} : { wait: options.wait }),
  });
}

/**
 * Follows a stream until `signal` stops it. Each event goes to
 * `onEvent` in order; when the stream ends or fails it reconnects with the
 * last event id it saw, so no event is applied twice or missed.
 */
export async function followStream<T>(options: FollowStreamOptions<T>): Promise<void> {
  const wait = options.wait ?? sleep;
  let last = options.from;
  let attempt = 0;
  while (!options.signal.aborted) {
    try {
      const response = await options.open(last === "" ? undefined : last, options.signal);
      options.onState?.("live");
      for await (const event of readEvents<T>(response)) {
        if (options.signal.aborted) return;
        attempt = 0;
        if (event.id !== undefined) last = event.id;
        options.onEvent(event);
      }
    } catch {
      // The stream failed: reconnect below.
    }
    if (options.signal.aborted) return;
    options.onState?.("reconnecting");
    await wait(reconnectDelay(attempt), options.signal);
    attempt += 1;
  }
}
