import {
  OperadStreamTooLargeError,
  readEvents,
  type AnsweredQuestion,
  type Chat,
  type Context,
  type ChatEvent,
  type ChatSettings,
  type Message,
  type OperadClient,
  type Question,
  type QuestionEndReason,
  type StreamEvent,
  type TaskSummary,
} from "../api/operad-api";
import { modelNameIn } from "./modelnames";
import { choiceWord } from "./serverquestion";
import { withStep, type LiveStep } from "./transcript";
import { WORDS } from "./words";

/** A question that is no longer open, shown in place and read only. */
export interface EndedQuestion {
  readonly id: string;
  readonly text: string;
  readonly reason: QuestionEndReason;
  /** What was answered, when the chat's read or this window knows it. */
  readonly answer?: string;
  /** The id of the message before it ("" before the first): where it stays in the transcript; absent from an older server. */
  readonly after?: string;
}

/** What the chat page shows: the chat as read, with the stream's events applied in order. */
export interface ChatView {
  readonly id: string;
  readonly kind: Chat["kind"];
  readonly owner: string;
  readonly agent?: string;
  readonly model?: string;
  /** The name to show of the model, when its agent gives one. */
  readonly modelDisplayName?: string;
  /** How much of the model's context is used, when the agent said both numbers: the latest agent reply's. */
  readonly context?: Context;
  readonly messages: readonly Message[];
  /** The server left out messages older than the first of these: they are read when the person scrolls up. */
  readonly earlier?: boolean;
  /** The place of the first message among those the page has held, below 0 once older ones came: a message keeps its place. */
  readonly base?: number;
  /**
   * Messages the page showed before older ones came, whose head stays as it was: none goes under the sender named
   * above it, and none turns into the chat's first. Otherwise its height would change under the person reading it.
   */
  readonly settled?: readonly string[];
  /**
   * The messages that wait for the reply to end, in the order they are sent. Absent when the server does not
   * tell (an older one): the page then shows none and offers nothing for them.
   */
  readonly waiting?: readonly Message[];
  /** What a bot's chat runs with and what can be chosen; absent from an older server and from a chat that is not a bot's. */
  readonly settings?: ChatSettings;
  /** The next message starts a new session: the chat shows where, after its last message. */
  readonly fresh?: boolean;
  /** The messages a new session began after (an empty id: before the first), as far as this page has seen. */
  readonly begins: readonly string[];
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
  const parts = [...(answer.choices ?? []).map((label) => choiceWord(answered, label)), ...(answer.text === undefined ? [] : [answer.text])];
  return parts.length === 0 ? undefined : WORDS.joined(parts);
}

/** Where the stored messages say a new session began: after the message before each that started one ("" for the first). */
export function beginsOf(messages: readonly Message[]): readonly string[] {
  return messages.flatMap((message, index) => (message.newSession === true ? [messages[index - 1]?.id ?? ""] : []));
}

export function chatView(chat: Chat): ChatView {
  const modelDisplayName = modelNameIn(chat);
  return {
    id: chat.id,
    kind: chat.kind,
    owner: chat.owner,
    ...(chat.agent === undefined ? {} : { agent: chat.agent }),
    ...(chat.model === undefined ? {} : { model: chat.model }),
    ...(modelDisplayName === undefined ? {} : { modelDisplayName }),
    ...(chat.context === undefined ? {} : { context: chat.context }),
    messages: chat.messages,
    ...(chat.earlier === true ? { earlier: true } : {}),
    ...(chat.waiting === undefined ? {} : { waiting: chat.waiting }),
    ...(chat.settings === undefined ? {} : { settings: chat.settings }),
    ...(chat.newSession === true ? { fresh: true } : {}),
    begins: beginsOf(chat.messages),
    questions: chat.questions,
    // The questions that ended, in the order they ended.
    ended: endedOf(chat),
    ...(chat.task === undefined ? {} : { task: chat.task }),
    output: "",
    steps: [],
    lastEventId: chat.lastEventId,
  };
}

/** The questions of a read that ended, in the order they ended. */
function endedOf(chat: Chat): readonly EndedQuestion[] {
  return [
    ...chat.answered.map((answered) => {
      const answer = answerText(answered);
      return {
        at: answered.answeredAt,
        ended: {
          id: answered.id,
          text: answered.text,
          reason: "answered" as const,
          ...(answer === undefined ? {} : { answer }),
          ...(answered.after === undefined ? {} : { after: answered.after }),
        },
      };
    }),
    ...(chat.closed ?? []).map((closed) => ({
      at: closed.closedAt,
      ended: { id: closed.id, text: closed.text, reason: "closed" as const, ...(closed.after === undefined ? {} : { after: closed.after }) },
    })),
  ]
    .sort((a, b) => a.at - b.at)
    .map((one) => one.ended);
}

/**
 * The page with the messages before those it holds, as a read of them gave them: they come first, and the
 * ended questions asked among them with them. A server from before reads in parts gives the whole chat
 * again: what the page holds already is added no second time.
 */
export function withEarlier(view: ChatView, read: Chat): ChatView {
  const held = new Set(view.messages.map((message) => message.id));
  const older = read.messages.filter((message) => !held.has(message.id));
  const known = new Set(view.ended.map((ended) => ended.id));
  const messages = [...older, ...view.messages];
  // What was at the top of the page, and the first message of a person there, look as they did.
  const heads = older.length === 0 ? [] : [view.messages[0], view.messages.find((message) => message.from === "person")].flatMap((message) => (message === undefined ? [] : [message.id]));
  const { earlier: _was, ...rest } = view;
  return {
    ...rest,
    ...(read.earlier === true ? { earlier: true } : {}),
    base: (view.base ?? 0) - older.length,
    messages,
    ...(heads.length === 0 ? {} : { settled: [...new Set([...(view.settled ?? []), ...heads])] }),
    ended: [...endedOf(read).filter((ended) => !known.has(ended.id)), ...view.ended],
    // A new session that began with what was the first message held is now placed after the one before it.
    begins: [...new Set([...beginsOf(messages), ...view.begins.filter((after) => after !== "")])],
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
      const base = reply ? withoutContext : next;
      return {
        // A message the page holds is added no second time; told again, it may say a new session began with it.
        ...withMessage(base, data.message),
        ...(reply && data.message.context !== undefined ? { context: data.message.context } : {}),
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
      return { ...next, questions, ended: [...next.ended, { id: open.id, text: open.text, reason: data.reason, ...(open.after === undefined ? {} : { after: open.after }) }] };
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
      return withWaiting(next, data.message);
    case "waiting-edit":
      return next.waiting === undefined ? next : { ...next, waiting: next.waiting.map((message) => (message.id === data.message ? { ...message, text: data.text } : message)) };
    case "waiting-end":
      // A message that was sent comes as a message event too, which puts it among the messages.
      return withoutWaiting(next, data.message);
  }
}

/** A message that waits, once, at the end of those that wait. An older server tells nothing of waiting messages: then none is kept. */
export function withWaiting(view: ChatView, message: Message): ChatView {
  if (view.waiting === undefined || view.waiting.some((one) => one.id === message.id)) return view;
  // A message that took the request for a new session ends the wait for one: the line comes when it is sent, and not at all when it is withdrawn.
  const { fresh: _taken, ...rest } = view;
  return { ...(message.newSession === true ? rest : view), waiting: [...view.waiting, message] };
}

/** A message no longer waits: it was withdrawn or sent. */
export function withoutWaiting(view: ChatView, id: string): ChatView {
  if (view.waiting === undefined || !view.waiting.some((message) => message.id === id)) return view;
  return { ...view, waiting: view.waiting.filter((message) => message.id !== id) };
}

/**
 * A message added to the chat, once, in its place. The person's message that follows the start of a new session is
 * where the page records it began: after the message before.
 */
export function withMessage(view: ChatView, message: Message): ChatView {
  const held = view.messages.findIndex((one) => one.id === message.id);
  if (held >= 0) return message.newSession === true ? withBegin(view, held) : view;
  // The message says it began a session when the server stored that; from an older server, the first person's message after the request does.
  const began = message.newSession === true || (view.fresh === true && message.from === "person");
  const { fresh: _taken, ...rest } = view;
  return {
    ...withoutWaiting(began ? rest : view, message.id),
    ...(began ? { begins: [...view.begins, view.messages.at(-1)?.id ?? ""] } : {}),
    messages: [...view.messages, message],
  };
}

/**
 * A message the page holds, told again as the one a new session began with: the server knows that only when an agent
 * takes it. A page that already has the line there keeps it once.
 */
function withBegin(view: ChatView, at: number): ChatView {
  const message = view.messages[at];
  if (message === undefined || message.newSession === true) return view;
  const after = view.messages[at - 1]?.id ?? "";
  return {
    ...view,
    messages: view.messages.map((one, index) => (index === at ? { ...one, newSession: true } : one)),
    ...(view.begins.includes(after) ? {} : { begins: [...view.begins, after] }),
  };
}

/** The next message starts a new session: the chat shows where. */
export function withFresh(view: ChatView): ChatView {
  return view.fresh === true ? view : { ...view, fresh: true };
}

/** What the chat runs with now, as the server said. */
export function withSettings(view: ChatView, settings: ChatSettings): ChatView {
  const agent = settings.agent?.value;
  if (agent === undefined || agent === view.agent) return { ...view, settings };
  // The model the chat named is the earlier agent's.
  const { model: _earlier, ...rest } = view;
  return { ...rest, agent, settings };
}

/** Records the answer this window gave, so the question shows it once it ends. */
export function rememberAnswer(view: ChatView, question: string, answer: string): ChatView {
  const open = view.questions.find((item) => item.id === question);
  if (open === undefined) return view;
  return {
    ...view,
    questions: view.questions.filter((item) => item.id !== question),
    ended: [...view.ended.filter((item) => item.id !== question), { id: open.id, text: open.text, reason: "answered", answer, ...(open.after === undefined ? {} : { after: open.after }) }],
  };
}

export type FollowState = "live" | "reconnecting";

export interface FollowOptions {
  readonly client: OperadClient;
  readonly chat: string;
  /** The event id to follow from: the chat read's `lastEventId`. */
  readonly from: string;
  /** Ask for the events of waiting messages too. */
  readonly include?: "waiting";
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
    open: (last, signal) => options.client.chatEvents(options.chat, last, options.include === undefined ? undefined : { include: options.include }, signal),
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
 * last event id it saw, so no event is applied twice or missed. An event too
 * large to keep comes again on every connect, after events that would put the
 * wait back to its shortest, so those waits grow on their own count.
 */
export async function followStream<T>(options: FollowStreamOptions<T>): Promise<void> {
  const wait = options.wait ?? sleep;
  let last = options.from;
  let attempt = 0;
  let tooLarge = 0;
  while (!options.signal.aborted) {
    let overLimit = false;
    try {
      const response = await options.open(last === "" ? undefined : last, options.signal);
      options.onState?.("live");
      for await (const event of readEvents<T>(response)) {
        if (options.signal.aborted) return;
        attempt = 0;
        if (event.id !== undefined) last = event.id;
        options.onEvent(event);
      }
    } catch (error) {
      // The stream failed: reconnect below.
      overLimit = error instanceof OperadStreamTooLargeError;
    }
    if (options.signal.aborted) return;
    options.onState?.("reconnecting");
    if (overLimit) attempt = tooLarge;
    tooLarge = overLimit ? tooLarge + 1 : 0;
    await wait(reconnectDelay(attempt), options.signal);
    attempt += 1;
  }
}
