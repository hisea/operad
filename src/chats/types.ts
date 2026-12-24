/** The public shapes of the chats module: messages, questions, attachments and events. */

import type { SecretMask } from "./secret-mask.ts";
import type {
  AgentAdapter,
  AgentAnswer,
  AgentEndReason,
  AgentMcpServer,
  AgentNode,
  AgentOperadServer,
  SessionClaim,
  AgentQuestion,
  AgentSessions,
  AgentsSettings,
} from "../agents/index.ts";
import type { AccessLevel, AccessProfile } from "../agents/index.ts";
import type { Clock } from "../platform/index.ts";
import type { NewFact, Store } from "../store/index.ts";
import type { ChatUpload, UploadClaim } from "./uploads.ts";

/** The store object type of a chat. */
export const CHAT_OBJECT_TYPE = "chat";

/** The fact kind of one message on a chat, from the person or the agent. */
export const MESSAGE_FACT = "chat.message";

/** The fact kind of a question an agent asks while it runs. */
export const QUESTION_FACT = "chat.question";

/**
 * The choice of a command question that also sets the chat's access to full (ADR 0002 D2). It is one more plain
 * choice with the person's words as its label, between `allow_once` and `reject_once`, which stay as they were: an
 * app that does not know it shows the question with all three and can still allow once or refuse.
 */
export const ALLOW_ALL_CHOICE = "Allow all in this chat";

/** The fact kind of a question that was answered or closed. */
export const QUESTION_END_FACT = "chat.question-end";

/** The fact kind of a message that waits for the running reply to end; it carries a message's payload. */
export const WAITING_FACT = "chat.waiting";

/** The fact kind of a new text for a waiting message. */
export const WAITING_EDIT_FACT = "chat.waiting-edit";

/** The fact kind that ends a waiting message: withdrawn, or sent as a message. */
export const WAITING_END_FACT = "chat.waiting-end";

/** A stored message again, marked as the first a newly chosen agent reads; written by the round that takes it. */
export const NEW_AGENT_FACT = "chat.new-agent";

/** Who wrote a message; a note is a line the server adds, which no agent answers. */
export type ChatMessageRole = "person" | "agent" | "note";

/** Who sent a message beyond its role: a person, a session over MCP, or the server. */
export type ChatMessageSender =
  | {
      readonly type: "person";
      /** A message that came from Telegram: the private chat it came in and who wrote it there, when Telegram said. */
      readonly telegram?: { readonly chat: number; readonly from?: number | undefined } | undefined;
    }
  | { readonly type: "session"; readonly id: string }
  | { readonly type: "server" };

/** One file stored with a message. */
export interface Attachment {
  readonly path: string;
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly caption?: string | undefined;
}

/** How a tool call stands: running while open on the live stream, then how it ended. */
export type ChatMessageToolResult = "ok" | "failed" | "refused" | "running";

/**
 * One item of an agent's reply, in the order it happened: a piece of text,
 * a piece of thinking, or a tool call. Tool output is never stored.
 */
export type ChatMessageItem =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "thinking"; readonly text: string }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly summary?: string | undefined;
      readonly result: ChatMessageToolResult;
      readonly error?: string | undefined;
      readonly reason?: string | undefined;
    };

/** A file a caller sends with a message. Exactly one of `path` and `bytes` is given. */
export interface AttachmentInput {
  /** A file on disk to copy into the chat's attachment folder. */
  readonly path?: string | undefined;
  /** The file's bytes, when it is not on disk. */
  readonly bytes?: Uint8Array | undefined;
  /** The name shown to the person; defaults to the source file's name. */
  readonly name?: string | undefined;
  /** The media type; defaults to one guessed from the name. */
  readonly type?: string | undefined;
  readonly caption?: string | undefined;
}

/** How much of the model's context a reply left used, in tokens. */
export interface ChatContext {
  readonly used: number;
  /** Above zero. */
  readonly window: number;
}

/**
 * One message of a chat, stored as a fact. The server's `appended` text is
 * part of what a client shows, as the message's `added` text, unless it is
 * marked for the agent only.
 */
export interface ChatMessage {
  readonly id: string;
  readonly role: ChatMessageRole;
  readonly text: string;
  /** The session that sent it, when a person's role does not say; absent on old messages. */
  readonly sender?: ChatMessageSender | undefined;
  /** Internal: server-written text sent after this message to the agent, not part of it. */
  readonly appended?: string | undefined;
  /** Internal: `appended` is for the agent only, and no client is given it. */
  readonly appendedForAgent?: true | undefined;
  readonly attachments: readonly Attachment[];
  /** The person messages an agent reply answers; absent on a person message. */
  readonly replyTo?: readonly string[] | undefined;
  /** The agent session the reply ended in, when the agent named one. */
  readonly sessionId?: string | undefined;
  /** True when the agent ended the round without finishing normally. */
  readonly failed?: boolean | undefined;
  /** Why the agent ended a failed round. */
  readonly failureReason?: AgentEndReason | undefined;
  /** The detail the agent gave for a failed round, when it gave one. */
  readonly failureMessage?: string | undefined;
  /** True when the failed round stopped on a passing failure. */
  readonly retryable?: boolean | undefined;
  /** The round answering this message starts a new agent session. */
  readonly newSession?: boolean | undefined;
  /**
   * The message is the first for an agent chosen for the chat: a client shows that a new session begins before it.
   * Unlike `newSession`, nobody asked to leave the earlier messages behind, so the new session is still told them.
   */
  readonly newAgent?: boolean | undefined;
  /**
   * How long an agent reply took, in milliseconds, from the start of the turn to
   * the last piece of its text; absent on other messages and on old replies.
   */
  readonly tookMs?: number | undefined;
  /**
   * The tokens an agent reply used: the input and output tokens its agent
   * reported for the turn. Absent when the agent reported none.
   */
  readonly tokens?: number | undefined;
  /** The context the agent reported at the end of the reply: what is used and the window. Absent unless both are known. */
  readonly context?: ChatContext | undefined;
  /** The reply's steps in order, between its pieces of text; absent on old and other messages. */
  readonly items?: readonly ChatMessageItem[] | undefined;
  /** How many items were left out past the per-message limit; absent when none were. */
  readonly itemsOmitted?: number | undefined;
  /** Internal: a person's message that asks a bot to save its memory now; the agent is given the bot's save prompt instead of its text. */
  readonly saveMemory?: boolean | undefined;
  /** Internal: the agent's context was compacted during or after this reply, so the next turn gives the bot's memory again. */
  readonly compacted?: boolean | undefined;
  /** On a reply of a bot's chat: the share of the context it reached, the first time in its session it reached 75% or 90%. */
  readonly memoryHint?: MemoryHint | undefined;
  readonly time: number;
  readonly seq: number;
}

/** The two shares of the context at which a bot's chat says memory can be saved now. */
export type MemoryHint = 75 | 90;

/** What a bot's chat does to keep its memory across a compaction (ADR 0002 D12). */
export interface ChatMemoryKeeping {
  /** L0 and L1 again, read now, for the first turn after a compaction. */
  readonly again: () => string;
  /** The prompt of the one turn that saves what the bot should keep, under the memory rules in force. */
  readonly save: string;
  /** The share of the window at which an agent that compacts on request (pi) compacts after a turn, the save turn first. */
  readonly compactAt: number;
}

/** Server-only metadata for recording a question; never read from an agent's question. */
export interface QuestionOptions {
  /** Internal: keep this question in the inbox and out of outside channels. */
  readonly localOnly?: true | undefined;
}

/** A question an agent asked during a reply and that still waits for a person. */
export interface PendingQuestion {
  readonly id: string;
  readonly chatId: string;
  readonly prompt: string;
  readonly details?: AgentQuestion["details"] | undefined;
  readonly choices?: AgentQuestion["choices"] | undefined;
  readonly multiple?: boolean | undefined;
  readonly freeText?: boolean | undefined;
  /** Internal: keep this question in the inbox and out of outside channels. */
  readonly localOnly?: true | undefined;
  /** The id of the message stored before the question, "" when none was; absent on a question stored before this was kept. */
  readonly after?: string | undefined;
  readonly askedAt: number;
  readonly seq: number;
}

/** A question that a person answered during the chat. */
export interface AnsweredQuestion extends PendingQuestion {
  readonly answer: AgentAnswer;
  /** The opener session that relayed the answer, when one did. */
  readonly relayedBy?: string | undefined;
  readonly answeredAt: number;
}

/** A question that ended without an answer: the agent closed it, or a restart did. */
export interface ClosedQuestion extends PendingQuestion {
  readonly closedAt: number;
}

/** A chat with its agent, folder, messages and questions. */
export interface Chat {
  readonly id: string;
  /** What a person chose for this chat over its defaults; absent when nothing is chosen. */
  readonly chosen?: ChatChoice | undefined;
  /** The next message starts a new session. */
  readonly fresh?: boolean | undefined;
  /** A name the chat was given, such as the name of the Telegram topic it belongs to. */
  readonly title?: string | undefined;
  /** Where the chat was opened from: `app` for a topic a person made in an app; absent otherwise. */
  readonly origin?: string | undefined;
  /** When a person closed the chat (a bot's topic); absent while it is open. */
  readonly closedAt?: number | undefined;
  readonly agent: string;
  /** The model the next session uses; unset uses the agent's configured model or its default. */
  readonly model?: string | undefined;
  readonly folder: string;
  readonly access: AccessProfile;
  readonly sessionId?: string | undefined;
  readonly messages: readonly ChatMessage[];
  readonly pending: readonly PendingQuestion[];
  readonly answered: readonly AnsweredQuestion[];
  /** The questions that ended without an answer, oldest first. */
  readonly closed: readonly ClosedQuestion[];
  /** Messages sent while a reply ran, which wait to be sent, in their order. */
  readonly waiting: readonly ChatMessage[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** A chat without its history: what a list shows of it. */
export type ChatHead = Pick<Chat, "id" | "title" | "origin" | "closedAt" | "createdAt">;

/** The agent, model, effort and access a person chose for one chat, over the defaults of its owner. */
export interface ChatChoice {
  /** The agent of the chat's later rounds; the model, effort and access beside it are chosen for this agent. */
  readonly agent?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly access?: AccessLevel | undefined;
}

/** A change to a chat's choice: a value sets it, null puts the default back, absent leaves it. */
export interface ChatChoiceChange {
  readonly agent?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly effort?: string | null | undefined;
  readonly access?: AccessLevel | null | undefined;
}

/** What to open a chat with. */
export interface OpenChatInput {
  readonly id?: string | undefined;
  readonly agent: string;
  /** The model the next session uses; unset uses the agent's configured model or its default. */
  readonly model?: string | undefined;
  /** The folder the agent works in. */
  readonly folder: string;
  readonly access?: AccessProfile | undefined;
  /** A name for the chat. */
  readonly title?: string | undefined;
  /** Where the chat is opened from: `app` for a topic a person made in an app. */
  readonly origin?: string | undefined;
}

/** What a person sends in a message. */
export interface SendMessageInput {
  readonly text?: string | undefined;
  readonly attachments?: readonly AttachmentInput[] | undefined;
  /** Ids of files uploaded to this chat (`Chats.upload`); the message takes them. */
  readonly uploads?: readonly string[] | undefined;
  /** Start a new agent session for this message, not resume the earlier one. */
  readonly newSession?: boolean | undefined;
  /** Internal, never read from a client's body: the message asks a bot to save its memory now. */
  readonly saveMemory?: boolean | undefined;
}

/** Server-only metadata for storing a message; never read from caller input. */
export interface PostOptions {
  /** The session that sent it; omitted means the person. */
  readonly sender?: ChatMessageSender | undefined;
  /** Server-written text sent after it to the agent, not part of it. */
  readonly appended?: string | undefined;
  /** `appended` is for the agent only: a person is not shown it. */
  readonly appendedForAgent?: true | undefined;
  /**
   * Also give it to the running reply, if there is one, once it is stored. The
   * post does not wait for the agent. A message the agent does not take is
   * answered by the next round; `run` starts one.
   */
  readonly toRunning?: boolean | undefined;
  /**
   * Called once the message is stored, before the running reply is given it,
   * for what has to be written down before any agent has the message.
   */
  readonly stored?: (() => void) | undefined;
  /**
   * Facts stored in the same write as the message, so that a server killed
   * either has both or neither: that a sender was told, for one.
   */
  readonly alongside?: readonly NewFact[] | undefined;
}

/** Who is sending a message to a running session. */
export interface DeliverOptions {
  /** Internal: the session that sent it; omitted when the person sends it. */
  readonly sender?: ChatMessageSender | undefined;
  /** The id the chat stores the message under; a new one without it. */
  readonly messageId?: string | undefined;
  /** Called once the session took the message and it is stored, before the round can end. */
  readonly taken?: (() => void) | undefined;
}

/** One step of the running reply on the live stream, with its place in the reply. */
export interface ChatLiveItem {
  /** The step's place among the reply's steps; it stays the same while the step grows or ends. */
  readonly index: number;
  /** The length of the reply's words before this step. */
  readonly at: number;
  readonly item: ChatMessageItem;
}

/** One event of a chat's live stream. */
export type ChatEvent =
  | { readonly type: "message"; readonly seq: number; readonly message: ChatMessage }
  | {
      readonly type: "item";
      readonly seq?: undefined;
      readonly index: number;
      readonly at: number;
      readonly item: ChatMessageItem;
    }
  | { readonly type: "question"; readonly seq: number; readonly question: PendingQuestion }
  | { readonly type: "waiting"; readonly seq: number; readonly message: ChatMessage }
  | { readonly type: "waiting-edit"; readonly seq: number; readonly messageId: string; readonly text: string }
  | {
      readonly type: "waiting-end";
      readonly seq: number;
      readonly messageId: string;
      /** `sent`: the message is stored as a message of the chat, with the same id. */
      readonly reason: WaitingEnd;
    }
  | {
      readonly type: "question-end";
      readonly seq: number;
      readonly questionId: string;
      readonly reason: "answered" | "closed";
      readonly answer?: AgentAnswer | undefined;
      /** The opener session that relayed a person's answer, when one did. */
      readonly relayedBy?: string | undefined;
    };

/** How a waiting message ended. */
export type WaitingEnd = "withdrawn" | "sent";

/** Why a waiting message could not be changed, withdrawn or sent. */
export type WaitingRefusal =
  /** The chat has no such message. */
  | "unknown"
  /** It was sent already. */
  | "sent"
  /** It was withdrawn already. */
  | "withdrawn"
  /** It is being sent at this moment. */
  | "sending"
  /** The agent could not take it now; it still waits. */
  | "refused";

/** The result of changing, withdrawing or sending a waiting message. */
export type WaitingOutcome =
  | { readonly ok: true; readonly message: ChatMessage }
  | { readonly ok: false; readonly why: WaitingRefusal };

/** A piece of the running reply's text: `text` goes at character `from` of the reply so far. */
export interface ChatOutput {
  readonly from: number;
  readonly text: string;
}

/** A live stream of a chat's new events; close it or break out of the loop when done. */
export interface ChatEventStream extends AsyncIterable<ChatEvent> {
  close(): void;
}

/** Options for reading a chat's events from a position. */
export interface ChatStreamOptions {
  /** The last sequence already seen; only events with a greater sequence are read. */
  readonly after?: number | undefined;
}

/**
 * The servers of other makers one session of a chat is given: the ones that
 * are on, a line for each that is off (the chat says it), and the secret
 * values they hold, so that no step of the chat shows one.
 */
export interface ChatMcp {
  readonly servers: readonly AgentMcpServer[];
  readonly lines: readonly string[];
  readonly secrets: readonly string[];
  // Where the lines are said when it is not this chat: a task of a bot says them in the bot's own chat.
  readonly lineChat?: string | undefined;
}

/** What a chat's agent session is given besides the chat's own fields, read again for each round. */
export interface ChatAgentSettings {
  /** The reasoning effort; unset leaves the agent's own. */
  readonly effort?: string | undefined;
  /** The skill folders the session reads. */
  readonly skills?: readonly string[] | undefined;
  /** True where the person's own message may start with `/<name>` to use one of them: a bot's chat. */
  readonly typedSkills?: boolean | undefined;
}

/**
 * The server's own tools for one session of a chat: the server to start for the
 * agent, and what to call when the session is over, so its credential ends with
 * it. The credential is in the server's environment and nowhere else.
 */
export interface ChatSessionTools {
  readonly operad: AgentOperadServer;
  end(): void;
}

/** What the chats module needs to know. */
export interface ChatsOptions {
  readonly store: Store;
  /** The agents the module may start sessions with, named by `adapter.name`. */
  readonly adapters: readonly AgentAdapter[];
  /** Where stored attachments live; required only when a message carries one. */
  readonly attachmentsDir?: string | undefined;
  /** Whether this computer has an agent's program; a chat's chosen agent that it lacks takes no message of the person. Unset: all are here. */
  readonly installed?: ((agent: string) => boolean) | undefined;
  /** The time limits sessions run under; defaults to a new AgentSessions. */
  readonly sessions?: AgentSessions | undefined;
  /** The claim a chat's owner already holds for its session, if any. */
  readonly claimFor?: ((chatId: string) => SessionClaim | undefined) | undefined;
  /** The worker node the chat's next session runs on, with the work ready there; undefined runs it on this machine. */
  readonly nodeFor?: ((chatId: string) => AgentNode | undefined) | undefined;
  /** Whether a command question of this chat, run by `agent`, offers `ALLOW_ALL_CHOICE`; never when not given. */
  readonly offersFullAccess?: ((chatId: string, agent: string) => boolean) | undefined;
  /** Text a new session of a bot prepends to its first prompt, such as its memory snapshot. */
  readonly memoryFor?: ((chatId: string, text: string) => string | undefined) | undefined;
  /** How a bot's chat keeps its memory across a compaction; undefined for a chat that is not a bot's. */
  readonly memoryKeepingFor?: ((chatId: string) => ChatMemoryKeeping | undefined) | undefined;
  /**
   * The effort and skills a chat's next session gets; read at each round, so a
   * change holds from the next message. Unset for a chat that has none.
   */
  readonly settingsFor?: ((chatId: string) => ChatAgentSettings | undefined) | undefined;
  /**
   * The server's own tools for the next session of a chat run by this agent,
   * asked for at each session. Unset, or undefined for a chat, leaves it with
   * none. The module calls `end` once the session is over, however it ended.
   */
  readonly toolsFor?: ((chatId: string, agent: string) => ChatSessionTools | undefined) | undefined;
  /**
   * The servers of other makers for the next session of a chat run by this
   * agent, asked for at each session. Unset, or undefined for a chat, leaves
   * it with none.
   */
  readonly mcpFor?: ((chatId: string, agent: string) => Promise<ChatMcp | undefined>) | undefined;
  /**
   * The one set of secret values to hide: those of every running session, of any
   * bot, and the present values of every bot. Everything a chat stores or sends
   * is masked with all of it. Without one, a set of this chats' own is made.
   */
  readonly mask?: SecretMask | undefined;
  /** Secret values masked in stored steps, beside the secret-named environment values. */
  readonly secrets?: readonly string[] | undefined;
  /** Another name for `secrets`, kept for callers that use the agents' option name. */
  readonly secretValues?: readonly string[] | undefined;
  readonly clock?: (() => number) | undefined;
  /** The timers an upload no message takes is deleted by; defaults to the system's. */
  readonly timers?: Clock | undefined;
  /** How long such an upload is kept, in milliseconds; defaults to an hour. */
  readonly uploadTtlMs?: number | undefined;
  /** Generates a chat id; defaults to a random id. */
  readonly newId?: (() => string) | undefined;
  /** Generates a message id; defaults to a random id. */
  readonly newMessageId?: (() => string) | undefined;
}

/** Who is passing an answer on to the session, when it is not the person. */
export interface AnswerQuestionOptions {
  /** The opener session id that relayed the person's answer. */
  readonly relayedBy?: string | undefined;
}

/**
 * Who answers the questions the server itself asks a person (not an agent's
 * session): a change to a project's settings, or to a bot's memory or skills. `owns` says whether a waiting
 * question is one of these; `answer` acts on the person's answer.
 */
export interface ServerQuestions {
  owns(chatId: string, questionId: string): boolean;
  /**
   * Stores the answer; it changes nothing else. `end` is the fact that records
   * the question as answered: store it in the same write as the answer and
   * return true, or return false and the chat records it right after.
   */
  answer(chatId: string, questionId: string, answer: AgentAnswer, end: NewFact): Promise<boolean> | boolean;
  /** Acts on a stored answer, after the question is recorded as answered. */
  settle(chatId: string, questionId: string): Promise<void> | void;
}

/** The chats module on one store. */
export interface Chats {
  open(input: OpenChatInput): Chat;
  /** Deletes the files attached to a chat's messages. */
  removeFiles(id: string): Promise<void>;
  /** Whether a reply of the chat runs or is about to, without waiting. */
  replying(id: string): boolean;
  /** Drops what is held of a chat that was purged from the store (ADR 0002 D7). */
  forget(id: string): void;
  get(id: string): Promise<Chat | undefined>;
  /** The chat with one stretch of its history, read without the rest: its newest `limit` messages, or those before the message `before`; `earlier` says older ones were left out. */
  part(id: string, ask: { readonly limit?: number | undefined; readonly before?: string | undefined }): Promise<{ readonly chat: Chat; readonly earlier: boolean } | undefined>;
  /** What a list needs of a chat without its history. */
  head(id: string): ChatHead | undefined;
  /** The last thing a person or an agent said in a chat (not a note of the server's), without reading the history before it. */
  latestMessage(id: string): Promise<ChatMessage | undefined>;
  /**
   * The chat's person messages no reply answers yet, oldest first, read from
   * the end of the chat as far back as the last reply reaches.
   */
  unanswered(id: string): Promise<readonly ChatMessage[]>;
  /** The id of every chat, in id order, without reading any chat's messages. */
  ids(): readonly string[];
  /**
   * The chats with a question still open, in id order, of every chat or of the one named; from the question
   * facts alone, without reading any chat.
   */
  askingChats(chat?: string): Promise<readonly string[]>;
  /**
   * The questions still open, by chat in chat id order, of every chat or of the one named; a chat with none, or
   * one that does not exist, is left out. Reads only the chats that have one.
   */
  openQuestions(chat?: string): Promise<ReadonlyMap<string, readonly PendingQuestion[]>>;
  messages(id: string): Promise<readonly ChatMessage[]>;
  pending(id: string): Promise<readonly PendingQuestion[]>;

  /**
   * Stores a person's message and answers it through the chat's agent, along
   * with any earlier messages still unanswered. Resolves when the rounds end.
   */
  sendMessage(id: string, input: SendMessageInput, options?: Pick<PostOptions, "sender">): Promise<ChatMessage>;
  /**
   * Gives a message to the chat's running session. True when the session took
   * it, and it is then stored as a person's message the running reply answers.
   * False stores nothing and starts no session.
   */
  deliver(id: string, text: string, options?: DeliverOptions): Promise<boolean>;
  /** Stores a person's message without starting a round; `run` answers it. */
  post(id: string, input: SendMessageInput, options?: PostOptions): Promise<ChatMessage>;
  /** Answers any messages still unanswered, without adding a new one. */
  run(id: string): Promise<void>;
  /** The messages waiting to be sent, in their order. */
  waiting(id: string): Promise<readonly ChatMessage[]>;
  /**
   * Stores a person's message to wait while a reply runs. Undefined, storing
   * nothing, when no reply runs: the message is then sent as usual. The waiting
   * messages are sent in their order, as one turn, when the reply ends; a stop
   * leaves them waiting.
   */
  enqueue(id: string, input: SendMessageInput): Promise<ChatMessage | undefined>;
  /** Gives a waiting message a new text. */
  changeWaiting(id: string, messageId: string, text: string): Promise<WaitingOutcome>;
  /** Withdraws a waiting message and deletes its files. */
  withdrawWaiting(id: string, messageId: string): Promise<WaitingOutcome>;
  /**
   * Hands a waiting message to the running reply. When the agent cannot take it
   * it stays waiting and the outcome says `refused`. With no reply running the
   * message is sent as a turn of its own.
   */
  sendWaitingNow(id: string, messageId: string): Promise<WaitingOutcome>;
  /** Stops the running reply, if any, and resolves when its round has ended. What it wrote so far stays. */
  stop(id: string): Promise<void>;
  /** Whether a reply is running in the chat, or about to start for a message waiting for one. */
  running(id: string): Promise<boolean>;
  /**
   * The messages the running round of a chat answers, in their order, with those
   * delivered to it while it runs; undefined when no round runs.
   */
  turn(id: string): Promise<readonly ChatMessage[] | undefined>;
  /**
   * Claims a place for a file about to arrive, before its body is read: `declared` is
   * its length when the sender said it. Refused with a `ChatUploadLimitError` when the
   * chat has no room. The caller gives the claim back with `release` on every end.
   */
  beginUpload(id: string, declared?: number): Promise<UploadClaim>;
  /** Deletes an upload no message has taken; undefined when the chat holds none of that id. */
  removeUpload(id: string, upload: string): Promise<ChatUpload | undefined>;
  /** A file a message of the chat carries; undefined when the chat has no such file. */
  readAttachment(id: string, messageId: string, index: number): Promise<Attachment | undefined>;
  /** Adds a line of the server to the chat, with an optional sender. */
  note(id: string, text: string, options?: { readonly sender?: ChatMessageSender | undefined }): void;
  /** What a person chose for the chat over its defaults. */
  chosen(id: string): Promise<ChatChoice>;
  /**
   * Sets or puts back the agent, model, effort and access of the chat's later
   * rounds, kept over a restart and over changes to the owner's defaults. A reply
   * that runs keeps what it started with. When the chat's agent changes by it,
   * the model, effort and access chosen for the earlier one are dropped. Returns
   * the choice now.
   */
  choose(id: string, change: ChatChoiceChange): ChatChoice;
  /** The next message of a person starts a new session; the messages so far stay. */
  startNewSession(id: string): void;
  /** Changes the agent, folder or access of later rounds. */
  configure(id: string, input: Omit<OpenChatInput, "id">): void;
  /** Gives a chat a name; the same name again changes nothing. */
  setTitle(id: string, title: string): void;
  /** Closes a chat (a bot's topic) or opens it again; the same state again changes nothing. What was said stays. */
  setClosed(id: string, closed: boolean): void;
  /** Uses these adapters for sessions started after this call. */
  setAdapters(adapters: readonly AgentAdapter[]): void;
  /** Uses new home agent settings for sessions started after this call. */
  setAgentsSettings(settings: AgentsSettings): void;
  /**
   * Answers a pending question on the running session. False when the chat is
   * not running, the question is not open, or the agent refused the answer.
   */
  answerQuestion(
    id: string,
    questionId: string,
    answer: AgentAnswer,
    options?: AnswerQuestionOptions,
  ): Promise<boolean>;

  /**
   * Asks the person a question of the server's own in a chat, running or not.
   * It waits until someone answers it or the server starts again. Refused when
   * nothing has been set to answer such questions.
   */
  ask(id: string, question: AgentQuestion): Promise<PendingQuestion>;
  /** Adds one who answers questions of `ask`: a question belongs to the first handler that owns it. */
  addServerQuestions(handler: ServerQuestions): void;

  /**
   * The agent's output of the running reply as it comes, which is stored only
   * as the reply message when the round ends. A listener first gets what the
   * reply said so far, from 0, then each new piece.
   */
  watchOutput(id: string, listener: (output: ChatOutput) => void): () => void;

  /** Each step of the running reply as it happens, before the reply is stored. */
  watchItems(id: string, listener: (item: ChatLiveItem) => void): () => void;

  /** A live stream of the chat's new events, optionally from a sequence. */
  stream(id: string, options?: ChatStreamOptions): ChatEventStream;
}

/** The shape stored in the store's `chat` objects. */
export interface StoredChatData {
  readonly [key: string]: unknown;
}
