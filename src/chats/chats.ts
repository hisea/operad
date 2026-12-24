/**
 * The chats module on the store: a conversation with an agent in a folder.
 * Messages from the person and the agent are facts; a message starts or
 * resumes the agent's session through the agents module and records the reply;
 * a message arriving during a reply is given to the running session when it
 * takes mid-run messages, otherwise it waits for the next round. Questions an
 * agent asks wait for the person, and a live stream follows the chat's events.
 */

import { randomUUID } from "node:crypto";
import { rm, rmdir } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import {
  AgentSessions,
  sessionClaimTaken,
  defaultAccess,
  match,
  type AccessProfile,
  type AgentAdapter,
  type AgentAnswer,
  type AgentEndReason,
  type AgentNode,
  type SessionClaim,
  type AgentQuestion,
  type AgentSession,
  type AgentStartRequest,
  type AgentsSettings,
} from "../agents/index.ts";
import { isRecord } from "../platform/support.ts";
import type { Fact, NewFact, Store } from "../store/index.ts";
import { attachmentTarget, safeFileName, storeAttachments } from "./attachments.ts";
import { moveUpload, Uploads, type ChatUpload, type UploadClaim } from "./uploads.ts";
import { MessageItemBuilder, type BuiltItems } from "./items.ts";
import { maskedFactPayload } from "./mask-fact.ts";
import { brokenReply, replyOf, type UnstoredReply } from "./round-end.ts";
import { Heard } from "./round-events.ts";
import {
  accessChosen,
  agentOfChat,
  promptFor,
  roundRequest,
  roundStart,
  sessionStartOf,
  type RoundGiven,
  type RoundStart,
} from "./round-start.ts";
import { LiveMask } from "./live-mask.ts";
import { SecretMask } from "./secret-mask.ts";
import type { TypedMessage } from "./typed-skill.ts";
import {
  ChatAttachmentError,
  ChatError,
  ChatInputError,
  ChatNotFoundError,
  ChatReplyFailedError,
  MissingAgentError,
  UnknownAgentError,
} from "./errors.ts";
import {
  chatEventOfFact,
  chatFromFacts,
  decodeChatMeta,
  encodeChatMeta,
  messageFactPayload,
  questionEndFactPayload,
  questionFactPayload,
  readChatFacts,
  sinceLastReply,
  unansweredMessages,
  type ChatMeta,
  type SessionStart,
} from "./persistence.ts";
import { recoverOpenQuestions } from "./recovery.ts";
import {
  ALLOW_ALL_CHOICE,
  CHAT_OBJECT_TYPE,
  MESSAGE_FACT,
  QUESTION_END_FACT,
  QUESTION_FACT,
  NEW_AGENT_FACT,
  WAITING_EDIT_FACT,
  WAITING_END_FACT,
  WAITING_FACT,
  type AnswerQuestionOptions,
  type Attachment,
  type Chat,
  type ChatChoice,
  type ChatChoiceChange,
  type ChatEvent,
  type ChatEventStream,
  type ChatHead,
  type ChatLiveItem,
  type ChatMessage,
  type ChatOutput,
  type ChatMessageSender,
  type ChatMcp,
  type ChatMemoryKeeping,
  type ChatSessionTools,
  type ChatStreamOptions,
  type Chats,
  type ChatsOptions,
  type DeliverOptions,
  type OpenChatInput,
  type PendingQuestion,
  type ServerQuestions,
  type PostOptions,
  type SendMessageInput,
  type WaitingEnd,
  type WaitingOutcome,
} from "./types.ts";

/** What a command of a running round is judged under. */
interface RoundAccess {
  readonly profile: AccessProfile;
  readonly cwd: string;
}

interface ActiveRun {
  /** The text of a message as this round's agent is given it. */
  textFor: (message: TypedMessage) => string;
  readonly chatId: string;
  session: AgentSession | undefined;
  readonly sessionReady: Promise<AgentSession | undefined>;
  readonly resolveSession: (session: AgentSession | undefined) => void;
  readonly taken: Set<string>;
  readonly delivering: Set<Promise<void>>;
  readonly questions: Map<string, PendingQuestion>;
  readonly agentClosed: Set<string>;
  /** The open questions that offer `ALLOW_ALL_CHOICE`, each with its command. */
  readonly commands: Map<string, NonNullable<AgentQuestion["command"]>>;
  /** Set when the session is prepared, when its command questions offer `ALLOW_ALL_CHOICE`: the chat's own profile and folder. */
  offersAll: RoundAccess | undefined;
  /** Set once the person allowed all in this chat during the round: the profile at full access. */
  allowed: RoundAccess | undefined;
  readonly abort: AbortController;
  /** What its session has said, once there is one to listen to. */
  heard: Heard | undefined;
  /** The server's own tools of its session, ended with the round. */
  tools: ChatSessionTools | undefined;
  ended: boolean;
}

/** What a round starts with, once everything it needs was asked for. */
interface PreparedRound {
  readonly adapter: AgentAdapter;
  readonly given: RoundGiven;
  readonly start: RoundStart;
  readonly request: AgentStartRequest;
  readonly heard: Heard;
}

interface MessageWaiter {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

interface QuestionClaim {
  readonly answer: AgentAnswer;
}

class EventStream implements ChatEventStream {
  private readonly queue: ChatEvent[] = [];
  private readonly waiters: ((result: IteratorResult<ChatEvent>) => void)[] = [];
  private readonly stopWatch: () => void;
  private readonly stopItems: () => void;
  private closed = false;

  constructor(
    store: Store,
    chatId: string,
    options: ChatStreamOptions,
    watchItems?: (listener: (item: ChatLiveItem) => void) => () => void,
  ) {
    this.stopWatch = store.watch(
      (fact) => {
        const event = chatEventOfFact(fact);
        if (event !== undefined) this.push(event);
      },
      {
        object: { type: CHAT_OBJECT_TYPE, id: chatId },
        ...(options.after === undefined ? {} : { after: options.after }),
      },
    );
    this.stopItems =
      watchItems?.((item) =>
        this.push({ type: "item", index: item.index, at: item.at, item: item.item }),
      ) ?? (() => undefined);
  }

  private push(event: ChatEvent): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter({ value: event, done: false });
      return;
    }
    this.queue.push(event);
  }

  next(): Promise<IteratorResult<ChatEvent>> {
    const event = this.queue.shift();
    if (event !== undefined) return Promise.resolve({ value: event, done: false });
    if (this.closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  return(): Promise<IteratorResult<ChatEvent>> {
    this.close();
    return Promise.resolve({ value: undefined, done: true });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopWatch();
    this.stopItems();
    this.queue.length = 0;
    for (const waiter of this.waiters.splice(0)) {
      waiter({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<ChatEvent> {
    return this;
  }
}

/** Where the files waiting for a message live, in the attachments folder; a chat id cannot make a name that starts with a dot. */
const UPLOADS_FOLDER = ".uploads";

/** How many of a chat's latest messages one look for the last spoken one reads. */
const LATEST_PAGE = 8;
/** How many message facts one step reads while looking for where a stretch of a chat starts. */
const STRETCH_PAGE = 50;

/** The choice of a command question that lets this one command run. */
const ALLOW_ONCE_CHOICE = "allow_once";

/** The question with `ALLOW_ALL_CHOICE` after allowing once, which stays first. */
function withAllowAll(question: AgentQuestion): AgentQuestion {
  const [once, ...rest] = question.choices ?? [];
  return once === undefined ? question : { ...question, choices: [once, { label: ALLOW_ALL_CHOICE }, ...rest] };
}

class ChatService implements Chats {
  private readonly store: Store;
  private adapters: ReadonlyMap<string, AgentAdapter>;
  private readonly attachmentsDir: string | undefined;
  private readonly uploads: Uploads | undefined;
  private readonly sessions: AgentSessions;
  private readonly installed: ((agent: string) => boolean) | undefined;
  private readonly clock: () => number;
  private readonly newId: () => string;
  private readonly newMessageId: () => string;
  private readonly active = new Map<string, ActiveRun>();
  /** The id of each chat's last stored message, as far as this process has seen one. */
  private readonly lastMessages = new Map<string, string>();
  /** The chats with a question nobody ended, by the place in the log up to which that was looked for. */
  private readonly asked = new Map<string, Set<string>>();
  private askedSeen = 0;
  private readonly drains = new Map<string, Promise<void>>();
  private readonly messageWaiters = new Map<string, MessageWaiter>();
  private readonly questionClaims = new Map<string, Map<string, QuestionClaim>>();
  private readonly serverQuestions: ServerQuestions[] = [];
  private readonly ready: Promise<void>;
  private readonly stopping = new Set<string>();
  /** Waiting messages being handed to a running reply now, by chat and message id; none of them can be changed or withdrawn. */
  private readonly sending = new Set<string>();
  private readonly claimFor: ((chatId: string) => SessionClaim | undefined) | undefined;
  private readonly nodeFor: ((chatId: string) => AgentNode | undefined) | undefined;
  private readonly offersFullAccess: ((chatId: string, agent: string) => boolean) | undefined;
  private readonly memoryFor: ((chatId: string, text: string) => string | undefined) | undefined;
  private readonly memoryKeepingFor: ((chatId: string) => ChatMemoryKeeping | undefined) | undefined;
  private readonly settingsFor: ChatsOptions["settingsFor"];
  private readonly toolsFor: ChatsOptions["toolsFor"];
  private readonly mcpFor: ChatsOptions["mcpFor"];
  private readonly mask: SecretMask;
  /** The running reply's text so far, by chat; it is not stored until the reply ends. */
  private readonly outputs = new Map<string, string>();
  /** What hides the values in each running reply, and the set it last did so with. */
  private readonly liveMasks = new Map<string, LiveMask>();
  /** The steps of the running reply sent so far, by chat; one latest form per index, cleared when the reply is stored. */
  private readonly liveItems = new Map<string, Map<number, ChatLiveItem>>();
  private readonly outputListeners = new Map<string, Set<(output: ChatOutput) => void>>();
  private readonly itemListeners = new Map<string, Set<(item: ChatLiveItem) => void>>();
  private readonly secrets: readonly string[];

  constructor(options: ChatsOptions) {
    if (!isRecord(options)) throw new ChatInputError("openChats needs an options object");
    if (options.store === undefined) throw new ChatInputError("openChats needs a store");
    if (!Array.isArray(options.adapters)) {
      throw new ChatInputError("openChats needs a list of adapters");
    }
    this.store = options.store;
    const adapters = new Map<string, AgentAdapter>();
    for (const adapter of options.adapters) adapters.set(adapter.name, adapter);
    this.adapters = adapters;
    this.attachmentsDir = options.attachmentsDir;
    this.uploads =
      options.attachmentsDir === undefined || options.attachmentsDir.length === 0
        ? undefined
        : new Uploads(join(options.attachmentsDir, UPLOADS_FOLDER), options.timers, options.uploadTtlMs);
    this.sessions = options.sessions ?? new AgentSessions();
    this.installed = options.installed;
    this.claimFor = options.claimFor;
    this.nodeFor = options.nodeFor;
    this.offersFullAccess = options.offersFullAccess;
    this.memoryFor = options.memoryFor;
    this.memoryKeepingFor = options.memoryKeepingFor;
    this.settingsFor = options.settingsFor;
    this.toolsFor = options.toolsFor;
    this.mcpFor = options.mcpFor;
    this.clock = options.clock ?? Date.now;
    this.secrets = [...(options.secrets ?? []), ...(options.secretValues ?? [])];
    this.mask = options.mask ?? new SecretMask();
    if (this.secrets.length > 0) this.mask.begin("chats:options", this.secrets);
    this.newId = options.newId ?? (() => `chat-${randomUUID()}`);
    this.newMessageId = options.newMessageId ?? (() => `m-${randomUUID()}`);
    recoverOpenQuestions(this.store);
    this.ready = Promise.resolve();
  }

  open(input: OpenChatInput): Chat {
    if (!isRecord(input)) throw new ChatInputError("open needs a chat input object");
    const agent = requireText(input.agent, "agent");
    if (!this.adapters.has(agent)) throw new UnknownAgentError(agent);
    const model = input.model === undefined ? undefined : requireText(input.model, "model");
    const folder = requireText(input.folder, "folder");
    const access = input.access ?? defaultAccess();
    if (!isRecord(access)) throw new ChatInputError("access must be an object");
    const id = input.id === undefined ? this.newId() : requireText(input.id, "chat id");
    if (this.store.get(CHAT_OBJECT_TYPE, id) !== undefined) {
      throw new ChatInputError(`chat "${id}" already exists`);
    }
    const now = this.clock();
    const title = input.title === undefined || input.title.trim().length === 0 ? undefined : input.title.trim();
    const meta: ChatMeta = {
      agent,
      ...(model === undefined ? {} : { model }),
      folder,
      access,
      ...(title === undefined ? {} : { title }),
      ...(input.origin === undefined || input.origin.length === 0 ? {} : { origin: input.origin }),
      createdAt: now,
      updatedAt: now,
    };
    const stored = this.store.put(CHAT_OBJECT_TYPE, id, encodeChatMeta(meta), "chats:open");
    return chatFromFacts(stored, []);
  }

  /**
   * The last thing a person or an agent said in a chat (not a note of the server's), read from the end of its
   * history: the older messages are not read.
   */
  async latestMessage(id: string): Promise<ChatMessage | undefined> {
    await this.ready;
    const object = { type: CHAT_OBJECT_TYPE, id: requireText(id, "chat id") };
    let before: number | undefined;
    for (;;) {
      const facts: Fact[] = [];
      const page = { object, kinds: [MESSAGE_FACT], newest: LATEST_PAGE, ...(before === undefined ? {} : { before }) };
      for await (const fact of this.store.read(page)) facts.push(fact);
      // Newest first as read; the reader of facts takes them in their order.
      const found = readChatFacts(facts.reverse()).messages.findLast((message) => message.role !== "note");
      if (found !== undefined || facts.length < LATEST_PAGE) return found;
      before = facts[0]?.seq;
    }
  }

  /** What a list needs of a chat without its history: its title, where it was opened from, and when. */
  head(id: string): ChatHead | undefined {
    const stored = this.store.get(CHAT_OBJECT_TYPE, requireText(id, "chat id"));
    if (stored === undefined) return undefined;
    const { title, origin, closedAt, createdAt } = decodeChatMeta(stored);
    return { id: stored.id, title, origin, closedAt, createdAt };
  }

  async get(id: string): Promise<Chat | undefined> {
    await this.ready;
    const stored = this.store.get(CHAT_OBJECT_TYPE, requireText(id, "chat id"));
    if (stored === undefined) return undefined;
    const facts = await this.readFacts(stored.id);
    return chatFromFacts(stored, facts);
  }

  /**
   * The chat with one stretch of its history: the newest `limit` messages, or those before the message
   * `before`. The messages and the answered and closed questions are those of the stretch; the open
   * questions and the waiting messages are all of them. Only the stretch's facts are read, and the facts
   * of questions and waiting messages. `earlier` says older messages were left out. With neither given it
   * is the whole chat, as `get` gives it.
   */
  async part(id: string, ask: { readonly limit?: number | undefined; readonly before?: string | undefined }): Promise<{ readonly chat: Chat; readonly earlier: boolean } | undefined> {
    await this.ready;
    const stored = this.store.get(CHAT_OBJECT_TYPE, requireText(id, "chat id"));
    if (stored === undefined) return undefined;
    if (ask.limit === undefined && ask.before === undefined) return { chat: chatFromFacts(stored, await this.readFacts(stored.id)), earlier: false };
    const object = { type: CHAT_OBJECT_TYPE, id: stored.id };
    const { from, to, earlier } = this.stretch(object, ask);
    const within = this.store.readSync({ object, after: Math.max(from - 1, 0), before: to });
    // A question asked among them may have ended later, and a message of them been marked later.
    const later = to === undefined ? [] : this.store.readSync({ object, kinds: [NEW_AGENT_FACT, QUESTION_END_FACT], after: to - 1 });
    const chat = chatFromFacts(stored, [...within, ...later]);
    return {
      chat: { ...chat, pending: this.openNow(stored.id).get(stored.id) ?? [], waiting: this.readWaiting(stored.id).waiting },
      earlier,
    };
  }

  /**
   * Where a stretch of a chat's history starts and ends, as fact sequences: its message facts are read a
   * page at a time from the end, as far back as the stretch and the one message before it.
   */
  private stretch(
    object: { readonly type: string; readonly id: string },
    ask: { readonly limit?: number | undefined; readonly before?: string | undefined },
  ): { readonly from: number; readonly to: number | undefined; readonly earlier: boolean } {
    const limit = ask.limit ?? Number.POSITIVE_INFINITY;
    let to: number | undefined;
    let found = ask.before === undefined;
    let from = 0;
    let taken = 0;
    let cursor: number | undefined;
    for (;;) {
      // Exactly as many as are still wanted and one more, once the start of the stretch is known.
      const newest = found ? Math.min(limit - taken + 1, STRETCH_PAGE) : STRETCH_PAGE;
      const page = this.store.readSync({ object, kinds: [MESSAGE_FACT], newest, before: cursor });
      for (const fact of page) {
        if (!found) {
          if (isRecord(fact.payload) && fact.payload.id === ask.before) {
            found = true;
            to = fact.seq;
          }
          continue;
        }
        if (taken === limit) return { from, to, earlier: true };
        taken += 1;
        from = fact.seq;
      }
      cursor = page.at(-1)?.seq;
      if (cursor === undefined) break;
    }
    if (!found) throw new ChatInputError(`chat "${object.id}" has no message "${ask.before ?? ""}"`);
    return { from: 0, to, earlier: false };
  }

  async unanswered(id: string): Promise<readonly ChatMessage[]> {
    await this.ready;
    return this.unansweredAtEnd(requireText(id, "chat id"));
  }

  /** The unanswered person messages, read a page at a time from the end, as far back as the last reply reaches. */
  private unansweredAtEnd(id: string): readonly ChatMessage[] {
    const object = { type: CHAT_OBJECT_TYPE, id };
    let messages: readonly ChatMessage[] = [];
    let before: number | undefined;
    for (;;) {
      const page = this.store.readSync({ object, kinds: [MESSAGE_FACT], newest: LATEST_PAGE, before });
      // Newest first as read; the reader of facts takes them in their order.
      const facts = [...page].reverse();
      messages = [...readChatFacts(facts).messages, ...messages];
      const since = sinceLastReply(messages);
      if (since !== undefined) return unansweredMessages(since);
      before = facts[0]?.seq;
      if (before === undefined || facts.length < LATEST_PAGE) return unansweredMessages(messages);
    }
  }

  ids(): readonly string[] {
    return [...this.store.versions(CHAT_OBJECT_TYPE).keys()].sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
  }

  async askingChats(chat?: string): Promise<readonly string[]> {
    await this.ready;
    return [...this.openNow(chat).keys()];
  }

  async openQuestions(chat?: string): Promise<ReadonlyMap<string, readonly PendingQuestion[]>> {
    await this.ready;
    return this.openNow(chat);
  }

  // Which chats have a question nobody ended, from the question facts stored since the last look: all of them
  // at the first one. It only says which chats to read; what is open is read from the chat's own facts.
  private hearQuestions(): void {
    const last = this.store.lastSeq();
    if (last === this.askedSeen) return;
    for (const fact of this.store.readSync({ after: this.askedSeen, kinds: [QUESTION_FACT, QUESTION_END_FACT] })) {
      if (fact.object?.type !== CHAT_OBJECT_TYPE) continue;
      const open = this.asked.get(fact.object.id) ?? new Set<string>();
      const question = isRecord(fact.payload) && typeof fact.payload.id === "string" ? fact.payload.id : "";
      if (fact.kind === QUESTION_FACT) open.add(question);
      else open.delete(question);
      if (open.size > 0) this.asked.set(fact.object.id, open);
      else this.asked.delete(fact.object.id);
    }
    this.askedSeen = last;
  }

  /** The open questions by chat, in chat id order; only the chats with a question nobody ended are read. */
  private openNow(chat?: string): Map<string, readonly PendingQuestion[]> {
    this.hearQuestions();
    const asked =
      chat === undefined
        ? [...this.asked.keys()].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
        : [requireText(chat, "chat id")].filter((id) => this.asked.has(id));
    const found = new Map<string, readonly PendingQuestion[]>();
    for (const id of asked) {
      if (this.store.get(CHAT_OBJECT_TYPE, id) === undefined) continue;
      const pending = this.pendingOf(id);
      if (pending.length > 0) found.set(id, pending);
    }
    return found;
  }

  /** The open questions of one chat, from its question facts alone. */
  private pendingOf(id: string): readonly PendingQuestion[] {
    const object = { type: CHAT_OBJECT_TYPE, id };
    let facts = this.store.readSync({ object, kinds: [QUESTION_FACT, QUESTION_END_FACT] });
    // A question stored before it said what it came after takes that from the messages before it.
    if (facts.some((fact) => fact.kind === QUESTION_FACT && !(isRecord(fact.payload) && typeof fact.payload.after === "string"))) {
      facts = this.store.readSync({ object });
    }
    return readChatFacts(facts).pending;
  }

  async messages(id: string): Promise<readonly ChatMessage[]> {
    const facts = await this.requireFacts(id);
    return readChatFacts(facts).messages;
  }

  async pending(id: string): Promise<readonly PendingQuestion[]> {
    await this.requireChat(id);
    return this.openNow(id).get(id) ?? [];
  }

  async sendMessage(id: string, input: SendMessageInput, options: Pick<PostOptions, "sender"> = {}): Promise<ChatMessage> {
    const message = await this.post(id, input, options);
    const outcome = this.waitForMessageOutcome(id, message.id);
    const draining = this.ensureDrain(id);
    void draining.catch((error: unknown) => {
      const key = this.waiterKey(id, message.id);
      const waiter = this.messageWaiters.get(key);
      if (waiter === undefined) return;
      this.messageWaiters.delete(key);
      try {
        this.recordThrowReply(id, [message.id], message.seq, error);
      } catch {
        // The sender must still be told the round failed.
      }
      waiter.reject(error);
    });
    await this.deliverMidRun(id, message);
    await outcome;
    return message;
  }

  async post(id: string, input: SendMessageInput, options: PostOptions = {}): Promise<ChatMessage> {
    await this.requireChat(id);
    const sender: ChatMessageSender = options.sender ?? { type: "person" };
    if (sender.type === "person") this.requireChosenAgent(id);
    const { messageId, text, attachmentsInput, uploadIds } = this.checkMessage(input);
    const stored = await storeAttachments(this.attachmentsDir, id, messageId, attachmentsInput);
    const taken = await this.takeUploads(id, messageId, uploadIds, stored.length);
    const attachments = [...stored, ...taken];
    const appended = options.appended;
    // The person's request for a new session waits for a message of the person; the server's own is for its own message.
    const fresh = input.newSession === true || (sender.type === "person" && this.freshWanted(id, input));
    const written = {
      id: messageId,
      role: "person" as const,
      text,
      attachments,
      sender,
      ...(appended === undefined ? {} : { appended }),
      ...(options.appendedForAgent === true ? { appendedForAgent: true as const } : {}),
      ...(fresh ? { newSession: true } : {}),
      ...(input.saveMemory === true ? { saveMemory: true } : {}),
    };
    // The person's next message takes the waiting ones before it, in the same write.
    const released = sender.type === "person" && !this.busy(id) ? this.releaseFacts(id) : [];
    const result = this.appendFacts([
      ...released,
      ...(options.alongside ?? []),
      {
        kind: MESSAGE_FACT,
        payload: messageFactPayload(written),
        cause: "chats:send",
        object: { type: CHAT_OBJECT_TYPE, id },
      },
    ]);
    const fact = result.facts[result.facts.length - 1];
    if (fact === undefined) throw new ChatError("the message fact was not stored");
    const message: ChatMessage = { ...written, time: fact.time, seq: fact.seq };
    options.stored?.();
    // Stored first, then given to the reply that runs: not waited for, since the agent may read it much later.
    // A message that asks for a new session is not the running one's.
    if (options.toRunning === true && !fresh) void this.deliverMidRun(id, message).catch(() => undefined);
    return message;
  }

  /** Checks a message's input and gives it an id; nothing is stored. */
  private checkMessage(input: SendMessageInput): {
    readonly messageId: string;
    readonly text: string;
    readonly attachmentsInput: NonNullable<SendMessageInput["attachments"]>;
    readonly uploadIds: readonly string[];
  } {
    if (!isRecord(input)) throw new ChatInputError("a message must be an object");
    const rawText = input.text;
    if (rawText !== undefined && typeof rawText !== "string") {
      throw new ChatInputError("a message's text must be a string");
    }
    const text = rawText ?? "";
    const rawAttachments = input.attachments;
    if (rawAttachments !== undefined && !Array.isArray(rawAttachments)) {
      throw new ChatInputError("a message's attachments must be an array");
    }
    const attachmentsInput = rawAttachments ?? [];
    const rawUploads = input.uploads;
    if (rawUploads !== undefined && (!Array.isArray(rawUploads) || rawUploads.some((item) => typeof item !== "string"))) {
      throw new ChatInputError("a message's uploads must be a list of ids");
    }
    const uploadIds: readonly string[] = rawUploads ?? [];
    if (text.trim().length === 0 && attachmentsInput.length === 0 && uploadIds.length === 0) {
      throw new ChatInputError("a message needs text or an attachment");
    }
    return { messageId: this.newMessageId(), text, attachmentsInput, uploadIds };
  }

  async deliver(id: string, text: string, options?: DeliverOptions): Promise<boolean> {
    await this.requireChat(id);
    const message = requireText(text, "message");
    const active = this.active.get(id);
    if (active === undefined || active.ended) return false;
    const attempt = (async (): Promise<boolean> => {
      const session = active.session ?? (await active.sessionReady);
      if (session === undefined || active.ended) return false;
      try {
        const given = active.textFor({ role: "person", text: message, sender: options?.sender });
        if (!(await session.sendMessage(given))) return false;
      } catch {
        return false;
      }
      const messageId = options?.messageId ?? this.newMessageId();
      // Taken before the append, so no drain sees it as unanswered.
      active.taken.add(messageId);
      this.appendFacts([
        {
          kind: MESSAGE_FACT,
          payload: messageFactPayload({
            id: messageId,
            role: "person",
            text: message,
            attachments: [],
            ...(options?.sender === undefined ? {} : { sender: options.sender }),
          }),
          cause: "chats:deliver",
          object: { type: CHAT_OBJECT_TYPE, id },
        },
      ]);
      options?.taken?.();
      return true;
    })();
    return await whileDelivering(active, attempt);
  }

  async waiting(id: string): Promise<readonly ChatMessage[]> {
    await this.requireChat(id);
    return this.readWaiting(id).waiting;
  }

  async enqueue(id: string, input: SendMessageInput): Promise<ChatMessage | undefined> {
    await this.requireChat(id);
    if (!this.busy(id)) return undefined;
    this.requireChosenAgent(id);
    const { messageId, text, attachmentsInput, uploadIds } = this.checkMessage(input);
    const stored = await storeAttachments(this.attachmentsDir, id, messageId, attachmentsInput);
    const taken = await this.takeUploads(id, messageId, uploadIds, stored.length);
    const attachments = [...stored, ...taken];
    const sender: ChatMessageSender = { type: "person" };
    // A message that waits carries the request with it: it is taken here, and the round that sends it starts the session.
    const fresh = this.freshWanted(id, input);
    if (fresh) this.clearFresh(id);
    const written = {
      id: messageId,
      role: "person" as const,
      text,
      attachments,
      sender,
      ...(fresh ? { newSession: true } : {}),
      ...(input.saveMemory === true ? { saveMemory: true } : {}),
    };
    const result = this.appendFacts([
      {
        kind: WAITING_FACT,
        payload: messageFactPayload(written),
        cause: "chats:waiting",
        object: { type: CHAT_OBJECT_TYPE, id },
      },
    ]);
    const fact = result.facts[0];
    if (fact === undefined) throw new ChatError("the waiting message was not stored");
    // The reply may have ended while the files were kept: nothing is left to send it, so a round starts.
    if (!this.active.has(id)) void this.ensureDrain(id, true).catch(() => undefined);
    return { ...written, time: fact.time, seq: fact.seq };
  }

  async changeWaiting(id: string, messageId: string, text: string): Promise<WaitingOutcome> {
    await this.requireChat(id);
    if (typeof text !== "string") throw new ChatInputError("a message's text must be a string");
    const found = this.findWaiting(id, messageId);
    if (!found.ok) return found;
    if (text.trim().length === 0 && found.message.attachments.length === 0) {
      throw new ChatInputError("a message needs text or an attachment");
    }
    // Nothing is awaited between the check and the write, so a send cannot come between them.
    this.appendFacts([
      {
        kind: WAITING_EDIT_FACT,
        payload: { id: messageId, text },
        cause: "chats:waiting-edit",
        object: { type: CHAT_OBJECT_TYPE, id },
      },
    ]);
    return { ok: true, message: { ...found.message, text } };
  }

  async withdrawWaiting(id: string, messageId: string): Promise<WaitingOutcome> {
    await this.requireChat(id);
    const found = this.findWaiting(id, messageId);
    if (!found.ok) return found;
    this.appendFacts([this.waitingEnd(id, messageId, "withdrawn")]);
    // The request for a new session that the message carried is the person's still: the next message takes it.
    if (found.message.newSession === true) this.startNewSession(id);
    await removeMessageFiles(found.message.attachments);
    return found;
  }

  async sendWaitingNow(id: string, messageId: string): Promise<WaitingOutcome> {
    await this.requireChat(id);
    const found = this.findWaiting(id, messageId);
    if (!found.ok) return found;
    this.requireChosenAgent(id);
    const message = found.message;
    const key = this.waiterKey(id, messageId);
    this.sending.add(key);
    try {
      const active = this.active.get(id);
      if (active === undefined || active.ended) {
        // Nothing runs to take it: it goes as a turn of its own, unless a round is about to start or to end.
        if (this.busy(id)) return { ok: false, why: "refused" };
        this.appendFacts(this.releasedFacts(id, [message]));
        void this.ensureDrain(id).catch(() => undefined);
        return found;
      }
      const attempt = (async (): Promise<boolean> => {
        const session = active.session ?? (await active.sessionReady);
        if (session === undefined || active.ended) return false;
        try {
          if (!(await session.sendMessage(promptFor([message], this.memoryKeepingFor?.(id)?.save, active.textFor)))) return false;
        } catch {
          return false;
        }
        // Taken before the write, so no round sees it as unanswered.
        active.taken.add(message.id);
        this.appendFacts(this.releasedFacts(id, [message]));
        return true;
      })();
      return (await whileDelivering(active, attempt)) ? found : { ok: false, why: "refused" };
    } finally {
      this.sending.delete(key);
    }
  }

  /** The waiting messages of a chat now, read at once. */
  private readWaiting(id: string): { readonly waiting: readonly ChatMessage[]; readonly ended: ReadonlyMap<string, WaitingEnd | undefined> } {
    const facts = this.store.readSync({
      object: { type: CHAT_OBJECT_TYPE, id },
      kinds: [WAITING_FACT, WAITING_EDIT_FACT, WAITING_END_FACT],
    });
    const ended = new Map<string, WaitingEnd | undefined>();
    for (const fact of facts) {
      if (fact.kind === WAITING_FACT && isRecord(fact.payload) && typeof fact.payload.id === "string") {
        ended.set(fact.payload.id, undefined);
      } else if (fact.kind === WAITING_END_FACT && isRecord(fact.payload) && typeof fact.payload.id === "string") {
        ended.set(fact.payload.id, fact.payload.reason === "sent" ? "sent" : "withdrawn");
      }
    }
    return { waiting: readChatFacts(facts).waiting, ended };
  }

  /** A message that still waits and is not being sent, or why it is not one. */
  private findWaiting(id: string, messageId: string): WaitingOutcome {
    const { waiting, ended } = this.readWaiting(id);
    const message = waiting.find((item) => item.id === messageId);
    if (message === undefined) {
      const how = ended.get(messageId);
      return { ok: false, why: how === undefined ? "unknown" : how };
    }
    if (this.sending.has(this.waiterKey(id, messageId))) return { ok: false, why: "sending" };
    return { ok: true, message };
  }

  private waitingEnd(id: string, messageId: string, reason: WaitingEnd): NewFact {
    return {
      kind: WAITING_END_FACT,
      payload: { id: messageId, reason },
      cause: reason === "sent" ? "chats:waiting-sent" : "chats:waiting-withdrawn",
      object: { type: CHAT_OBJECT_TYPE, id },
    };
  }

  /** The writes that turn waiting messages into messages of the chat: each message, then the end of its waiting. */
  private releasedFacts(id: string, messages: readonly ChatMessage[]): NewFact[] {
    return messages.flatMap((message) => [
      {
        kind: MESSAGE_FACT,
        payload: messageFactPayload({
          id: message.id,
          role: "person",
          text: message.text,
          attachments: message.attachments,
          ...(message.sender === undefined ? {} : { sender: message.sender }),
          ...(message.newSession === true ? { newSession: true } : {}),
          ...(message.saveMemory === true ? { saveMemory: true } : {}),
        }),
        cause: "chats:waiting-sent",
        object: { type: CHAT_OBJECT_TYPE, id },
      },
      this.waitingEnd(id, message.id, "sent"),
    ]);
  }

  /** The writes that send every waiting message not being sent already, in their order. */
  private releaseFacts(id: string): NewFact[] {
    // They stay waiting while the chosen agent is gone: none could be read.
    if (this.missingChosenAgent(id) !== undefined) return [];
    const waiting = this.readWaiting(id).waiting.filter((item) => !this.sending.has(this.waiterKey(id, item.id)));
    return this.releasedFacts(id, waiting);
  }

  /** Whether a reply runs or is about to start: a message sent now waits. */
  private busy(id: string): boolean {
    if (this.active.has(id)) return true;
    if (!this.drains.has(id)) return false;
    return this.unansweredAtEnd(id).length > 0;
  }

  async run(id: string): Promise<void> {
    // The drain exists before anything is awaited, so a stop right after finds it.
    await this.ensureDrain(requireText(id, "chat id"));
  }

  async running(id: string): Promise<boolean> {
    const active = this.active.get(id);
    if (active !== undefined && !active.ended) return true;
    // A round about to start: its drain exists and a message waits for it.
    if (!this.drains.has(id)) return false;
    return this.unansweredAtEnd(id).length > 0;
  }

  async turn(id: string): Promise<readonly ChatMessage[] | undefined> {
    const active = this.active.get(id);
    if (active === undefined || active.ended) return undefined;
    const taken = new Set(active.taken);
    return (await this.messages(id)).filter((message) => taken.has(message.id));
  }

  async beginUpload(id: string, declared?: number): Promise<UploadClaim> {
    await this.requireChat(id);
    return await this.uploadsOrRefuse().begin(id, declared);
  }

  async removeUpload(id: string, upload: string): Promise<ChatUpload | undefined> {
    await this.requireChat(id);
    return await this.uploadsOrRefuse().remove(id, upload);
  }

  async readAttachment(id: string, messageId: string, index: number): Promise<Attachment | undefined> {
    const root = this.attachmentsDir;
    if (root === undefined || root.length === 0) return undefined;
    const message = (await this.messages(id)).find((item) => item.id === messageId);
    const file = Number.isInteger(index) && index >= 0 ? message?.attachments[index] : undefined;
    if (file === undefined) return undefined;
    // Only what lies under this chat's own folder is read back, whatever a stored record says.
    const folder = resolve(root, safeFileName(id));
    const path = resolve(file.path);
    return path.startsWith(`${folder}${sep}`) ? file : undefined;
  }

  private uploadsOrRefuse(): Uploads {
    if (this.uploads === undefined) throw new ChatAttachmentError("an attachments folder is needed to store attachments");
    return this.uploads;
  }

  private async takeUploads(
    id: string,
    messageId: string,
    ids: readonly string[],
    firstIndex: number,
  ): Promise<readonly Attachment[]> {
    if (ids.length === 0) return [];
    const root = this.attachmentsDir;
    const uploads = this.uploadsOrRefuse();
    if (root === undefined) return [];
    const made: Attachment[] = [];
    await uploads.take(
      id,
      ids,
      async (upload, from, index) => {
        const target = attachmentTarget(root, id, messageId, index, upload.name);
        await moveUpload(from, target);
        made.push({ path: target, name: upload.name, type: upload.type, size: upload.size });
      },
      firstIndex,
    );
    return made;
  }

  async removeFiles(id: string): Promise<void> {
    if (this.attachmentsDir === undefined || this.attachmentsDir.length === 0) return;
    const folder = join(this.attachmentsDir, safeFileName(requireText(id, "chat id")));
    await rm(folder, { recursive: true, force: true });
  }

  replying(id: string): boolean {
    return this.drains.has(id);
  }

  forget(id: string): void {
    this.lastMessages.delete(id);
    this.outputs.delete(id);
    this.liveMasks.delete(id);
    this.liveItems.delete(id);
    this.questionClaims.delete(id);
  }

  async stop(id: string): Promise<void> {
    const drain = this.drains.get(id);
    if (drain === undefined) return;
    this.stopping.add(id);
    try {
      const active = this.active.get(id);
      if (active !== undefined) {
        active.abort.abort();
        const session = active.session ?? (await active.sessionReady);
        await session?.stop();
      }
      await drain.catch(() => undefined);
    } finally {
      this.stopping.delete(id);
    }
  }

  note(
    id: string,
    text: string,
    options?: { readonly sender?: ChatMessageSender | undefined },
  ): void {
    if (this.store.get(CHAT_OBJECT_TYPE, id) === undefined) throw new ChatNotFoundError(id);
    this.appendFacts([
      {
        kind: MESSAGE_FACT,
        payload: messageFactPayload({
          id: this.newMessageId(),
          role: "note",
          text: requireText(text, "note"),
          ...(options?.sender === undefined ? {} : { sender: options.sender }),
          attachments: [],
        }),
        cause: "chats:note",
        object: { type: CHAT_OBJECT_TYPE, id },
      },
    ]);
  }

  setAdapters(adapters: readonly AgentAdapter[]): void {
    const next = new Map<string, AgentAdapter>();
    for (const adapter of adapters) next.set(adapter.name, adapter);
    this.adapters = next;
  }

  setAgentsSettings(settings: AgentsSettings): void {
    this.sessions.setSettings(settings);
  }

  /** Gives a chat a name; the same name again changes nothing. */
  setTitle(id: string, title: string): void {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined) throw new ChatNotFoundError(id);
    const meta = decodeChatMeta(stored);
    const next = title.trim();
    if (next.length === 0 || meta.title === next) return;
    this.store.put(CHAT_OBJECT_TYPE, id, encodeChatMeta({ ...meta, title: next, updatedAt: this.clock() }), "chats:title");
  }

  /** Closes a chat or opens it again; the same state again changes nothing. */
  setClosed(id: string, closed: boolean): void {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined) throw new ChatNotFoundError(id);
    const { closedAt, ...meta } = decodeChatMeta(stored);
    if ((closedAt !== undefined) === closed) return;
    const now = this.clock();
    this.store.put(
      CHAT_OBJECT_TYPE,
      id,
      encodeChatMeta({ ...meta, ...(closed ? { closedAt: now } : {}), updatedAt: now }),
      closed ? "chats:close" : "chats:open-again",
    );
  }

  configure(id: string, input: Omit<OpenChatInput, "id">): void {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined) throw new ChatNotFoundError(id);
    const agent = requireText(input.agent, "agent");
    if (!this.adapters.has(agent)) throw new UnknownAgentError(agent);
    const model = input.model === undefined ? undefined : requireText(input.model, "model");
    const meta = decodeChatMeta(stored);
    // A chat that chose its own agent keeps it, and what it chose with it, whatever the owner's becomes.
    const own = meta.chosen?.agent;
    const moved = own === undefined && agent !== meta.agent;
    // What was chosen for one agent is not carried to another.
    const chosen = moved ? undefined : meta.chosen;
    const next: ChatMeta = {
      agent,
      ...(model === undefined ? {} : { model }),
      folder: requireText(input.folder, "folder"),
      access: input.access ?? defaultAccess(),
      // Another agent cannot resume this one's session.
      ...(meta.sessionId === undefined || moved ? {} : { sessionId: meta.sessionId }),
      ...(sessionStartOf(meta, moved) === undefined ? {} : { session: sessionStartOf(meta, moved) }),
      ...(chosen === undefined ? {} : { chosen }),
      ...(meta.fresh === true ? { fresh: true } : {}),
      ...(meta.switched === true && !moved ? { switched: true } : {}),
      ...(meta.title === undefined ? {} : { title: meta.title }),
      ...(meta.origin === undefined ? {} : { origin: meta.origin }),
      ...(meta.closedAt === undefined ? {} : { closedAt: meta.closedAt }),
      createdAt: meta.createdAt,
      updatedAt: this.clock(),
    };
    const data = encodeChatMeta(next);
    if (JSON.stringify(data) === JSON.stringify(encodeChatMeta({ ...meta, updatedAt: next.updatedAt }))) {
      return;
    }
    this.store.put(CHAT_OBJECT_TYPE, id, data, "chats:configure");
  }

  async chosen(id: string): Promise<ChatChoice> {
    await this.requireChat(id);
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined) throw new ChatNotFoundError(id);
    return decodeChatMeta(stored).chosen ?? {};
  }

  choose(id: string, change: ChatChoiceChange): ChatChoice {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined) throw new ChatNotFoundError(id);
    const meta = decodeChatMeta(stored);
    const kept = meta.chosen ?? {};
    const pick = <T>(given: T | null | undefined, held: T | undefined): T | undefined =>
      given === undefined ? held : given === null ? undefined : given;
    const agent = pick(change.agent, kept.agent);
    if (agent !== undefined && change.agent !== undefined && !this.adapters.has(agent)) throw new UnknownAgentError(agent);
    // The model, effort and access chosen for one agent are not carried to another.
    const moved = (agent ?? meta.agent) !== agentOfChat(meta);
    const before: ChatChoice = moved ? {} : kept;
    const model = pick(change.model, before.model);
    const effort = pick(change.effort, before.effort);
    const access = pick(change.access, before.access);
    const chosen: ChatChoice = {
      ...(agent === undefined ? {} : { agent }),
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(access === undefined ? {} : { access }),
    };
    if (JSON.stringify(chosen) === JSON.stringify(kept)) return chosen;
    const { chosen: _dropped, ...rest } = meta;
    // A chat stored before its sessions' starts were recorded: what it has was the earlier agent's.
    const earlier = moved && meta.session === undefined && this.hasHadSession(meta, id) ? sessionStartOf(meta, true) : undefined;
    const next: ChatMeta = {
      ...rest,
      ...(earlier === undefined ? {} : { session: earlier }),
      ...(moved ? { switched: true } : {}),
      ...(Object.keys(chosen).length === 0 ? {} : { chosen }),
      updatedAt: this.clock(),
    };
    this.store.put(CHAT_OBJECT_TYPE, id, encodeChatMeta(next), "chats:choose");
    // Access put back while a reply runs counts at once: its later commands are asked about again.
    const running = this.active.get(id);
    if (running !== undefined && chosen.access !== "full") running.allowed = undefined;
    return chosen;
  }

  /** Whether an agent ever opened a session in the chat, as its record or one of its replies says. */
  private hasHadSession(meta: ChatMeta, id: string): boolean {
    if (meta.sessionId !== undefined) return true;
    const facts = this.store.readSync({ object: { type: CHAT_OBJECT_TYPE, id }, kinds: [MESSAGE_FACT] });
    return readChatFacts(facts).messages.some((message) => message.role === "agent" && message.sessionId !== undefined);
  }

  startNewSession(id: string): void {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined) throw new ChatNotFoundError(id);
    const meta = decodeChatMeta(stored);
    if (meta.fresh === true) return;
    this.store.put(CHAT_OBJECT_TYPE, id, encodeChatMeta({ ...meta, fresh: true, updatedAt: this.clock() }), "chats:new-session");
  }

  /**
   * The line "New chat" of a changed agent stands before the first message that
   * agent reads, whichever way it came. Only the round that takes its messages
   * knows which that is: one sent while the earlier agent replied may have gone
   * to that reply.
   */
  private markNewAgent(id: string, first: ChatMessage | undefined, agent: string): void {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined || first === undefined) return;
    const meta = decodeChatMeta(stored);
    const { switched, ...rest } = meta;
    // A choice made since the round was prepared is for the next round.
    if (switched !== true || agentOfChat(meta) !== agent || meta.session === undefined || meta.session.agent === agent) return;
    this.appendFacts([
      {
        kind: NEW_AGENT_FACT,
        payload: messageFactPayload({ ...first, newAgent: true }),
        cause: "chats:new-agent",
        object: { type: CHAT_OBJECT_TYPE, id },
      },
    ]);
    this.store.put(CHAT_OBJECT_TYPE, id, encodeChatMeta(rest), "chats:session");
  }

  /** The agent chosen for a chat that this server or computer no longer has. */
  private missingChosenAgent(id: string): string | undefined {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    const agent = stored === undefined ? undefined : decodeChatMeta(stored).chosen?.agent;
    if (agent === undefined || (this.adapters.has(agent) && (this.installed?.(agent) ?? true))) return undefined;
    return agent;
  }

  /** Every way a message of the person comes in asks this before it stores or releases one. */
  private requireChosenAgent(id: string): void {
    const agent = this.missingChosenAgent(id);
    if (agent !== undefined) throw new MissingAgentError(agent);
  }

  /** Whether the next message of a person starts a new session. The request stays until a round has started one. */
  private freshWanted(id: string, input: SendMessageInput): boolean {
    if (input.newSession === true) return true;
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    return stored !== undefined && decodeChatMeta(stored).fresh === true;
  }

  /** A round has started a new session: the request is used up. */
  private clearFresh(id: string): void {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined) return;
    const meta = decodeChatMeta(stored);
    if (meta.fresh !== true) return;
    const { fresh: _taken, ...rest } = meta;
    this.store.put(CHAT_OBJECT_TYPE, id, encodeChatMeta(rest), "chats:new-session-taken");
  }

  addServerQuestions(handler: ServerQuestions): void {
    this.serverQuestions.push(handler);
  }

  async ask(id: string, question: AgentQuestion): Promise<PendingQuestion> {
    await this.ready;
    const chatId = requireText(id, "chat id");
    if (this.store.get(CHAT_OBJECT_TYPE, chatId) === undefined) {
      throw new ChatNotFoundError(chatId);
    }
    if (this.serverQuestions.length === 0) {
      throw new ChatError("nothing answers the server's questions");
    }
    const pending = await this.appendQuestion(chatId, question);
    if (pending === undefined) throw new ChatError(`the question was not stored in chat "${chatId}"`);
    return pending;
  }

  async answerQuestion(
    id: string,
    questionId: string,
    answer: AgentAnswer,
    options?: AnswerQuestionOptions,
  ): Promise<boolean> {
    await this.ready;
    const chatId = requireText(id, "chat id");
    if (this.store.get(CHAT_OBJECT_TYPE, chatId) === undefined) {
      throw new ChatNotFoundError(chatId);
    }
    const relayedBy = options?.relayedBy;
    if (relayedBy !== undefined && relayedBy.trim().length === 0) {
      throw new ChatInputError("relayedBy must be a non-empty string");
    }
    const server = this.serverQuestions.find((handler) => handler.owns(chatId, questionId));
    if (server !== undefined) {
      // Only the person's own answer: a session never relays one of these.
      if (relayedBy !== undefined) return false;
      return this.answerServerQuestion(server, chatId, questionId, answer);
    }
    if (this.isQuestionClaimed(chatId, questionId)) return false;
    const active = this.active.get(chatId);
    if (active === undefined || active.ended || active.session === undefined) return false;
    if (!active.questions.has(questionId)) return false;
    const allowsAll = active.commands.has(questionId) && answer.choices?.includes(ALLOW_ALL_CHOICE) === true;
    // As with the chat's settings: no session raises access.
    if (allowsAll && relayedBy !== undefined) throw new ChatInputError(`only a person can choose "${ALLOW_ALL_CHOICE}"`);
    const claim = this.claimQuestion(chatId, questionId, answer);
    if (claim === undefined) return false;
    try {
      // The agent is only ever told of this one call: it knows nothing of the chat's access.
      const accepted = await active.session.answerQuestion(questionId, allowsAll ? { choices: [ALLOW_ONCE_CHOICE] } : answer);
      if (!accepted) {
        this.releaseQuestionClaim(chatId, questionId, claim);
        if (
          active.agentClosed.has(questionId) ||
          active.ended ||
          this.active.get(chatId) !== active
        ) {
          this.endQuestion(chatId, active, questionId, "closed");
        }
        return false;
      }
      // Before the question's end is stored, so who reads the chat at that end sees the new access.
      if (allowsAll) this.allowAll(chatId, active);
      this.endQuestion(chatId, active, questionId, "answered", answer, relayedBy);
      if (allowsAll) await this.answerAllowed(chatId, active);
      return true;
    } catch (error) {
      this.releaseQuestionClaim(chatId, questionId, claim);
      if (
        active.agentClosed.has(questionId) ||
        active.ended ||
        this.active.get(chatId) !== active
      ) {
        this.endQuestion(chatId, active, questionId, "closed");
      }
      throw error;
    } finally {
      this.releaseQuestionClaim(chatId, questionId, claim);
      active.agentClosed.delete(questionId);
    }
  }

  watchOutput(id: string, listener: (output: ChatOutput) => void): () => void {
    const chatId = requireText(id, "chat id");
    let listeners = this.outputListeners.get(chatId);
    if (listeners === undefined) {
      listeners = new Set();
      this.outputListeners.set(chatId, listeners);
    }
    this.remask(chatId);
    listeners.add(listener);
    const sofar = this.outputs.get(chatId);
    if (sofar !== undefined && sofar.length > 0) listener({ from: 0, text: sofar });
    return () => {
      const current = this.outputListeners.get(chatId);
      current?.delete(listener);
      if (current?.size === 0) this.outputListeners.delete(chatId);
    };
  }

  // The one place a secret value is taken out of what a session says: everything that is stored or sent passes the one set.
  private maskFor(text: string): string {
    return this.mask.text(text);
  }

  private maskedFact(fact: NewFact): NewFact {
    if (this.mask.values().length === 0) return fact;
    return maskedFactPayload(fact, (text) => this.mask.text(text));
  }

  private appendFacts(facts: readonly NewFact[]): ReturnType<Store["append"]> {
    const result = this.store.append(facts.map((fact) => this.maskedFact(fact)));
    for (const fact of result.facts) {
      if (fact.kind !== MESSAGE_FACT || fact.object?.type !== CHAT_OBJECT_TYPE) continue;
      if (!isRecord(fact.payload) || typeof fact.payload.id !== "string") continue;
      this.lastMessages.set(fact.object.id, fact.payload.id);
    }
    return result;
  }

  // An error as the person and the senders see it: its message and stack without a secret value.
  private maskedError(error: unknown): unknown {
    if (!(error instanceof Error) || this.mask.values().length === 0) return error;
    const message = this.maskFor(error.message);
    if (message === error.message) return error;
    const copy = new Error(message);
    copy.name = error.name;
    if (error.stack !== undefined) copy.stack = this.maskFor(error.stack);
    return copy;
  }

  // A value may have become secret since something of the running reply was sent: its text and its steps are masked with
  // the set of now, for who watches and for who comes. Nothing is done while the set is the same.
  private remask(chatId: string): void {
    if (this.active.has(chatId)) this.pushOutput(chatId, "");
  }

  // Live output: a value split over pieces is masked too, so the end that could begin one waits for the next piece.
  private pushOutput(chatId: string, piece: string): void {
    this.active.get(chatId)?.heard?.items.remask();
    let live = this.liveMasks.get(chatId);
    if (live === undefined) {
      live = new LiveMask();
      this.liveMasks.set(chatId, live);
    }
    const { again, text } = live.push(piece, this.mask.values());
    if (again) this.tellAgain(chatId, text);
    else if (text.length > 0) this.addOutput(chatId, text);
  }

  // The set of values changed: `text` is the reply as the new set has it. Where it does not only add to what was
  // sent, it replaces all of it, so that a value that became secret after it was sent is in no watcher's copy.
  private tellAgain(chatId: string, text: string): void {
    const before = this.outputs.get(chatId) ?? "";
    if (text.startsWith(before)) {
      if (text.length > before.length) this.addOutput(chatId, text.slice(before.length));
      return;
    }
    this.outputs.set(chatId, text);
    for (const listener of [...(this.outputListeners.get(chatId) ?? [])]) listener({ from: 0, text });
  }

  private addOutput(chatId: string, text: string): void {
    const before = this.outputs.get(chatId) ?? "";
    this.outputs.set(chatId, before + text);
    for (const listener of [...(this.outputListeners.get(chatId) ?? [])]) {
      listener({ from: before.length, text });
    }
  }

  watchItems(id: string, listener: (item: ChatLiveItem) => void): () => void {
    const chatId = requireText(id, "chat id");
    let listeners = this.itemListeners.get(chatId);
    if (listeners === undefined) {
      listeners = new Set();
      this.itemListeners.set(chatId, listeners);
    }
    this.remask(chatId);
    listeners.add(listener);
    const sofar = this.liveItems.get(chatId);
    if (sofar !== undefined) {
      for (const item of [...sofar.values()].sort((left, right) => left.index - right.index)) {
        listener(item);
      }
    }
    return () => {
      const current = this.itemListeners.get(chatId);
      current?.delete(listener);
      if (current?.size === 0) this.itemListeners.delete(chatId);
    };
  }

  private emitItem(chatId: string, item: ChatLiveItem): void {
    let sofar = this.liveItems.get(chatId);
    if (sofar === undefined) {
      sofar = new Map();
      this.liveItems.set(chatId, sofar);
    }
    const previous = sofar.get(item.index);
    if (
      previous !== undefined &&
      previous.at === item.at &&
      JSON.stringify(previous.item) === JSON.stringify(item.item)
    ) {
      return;
    }
    sofar.set(item.index, item);
    for (const listener of [...(this.itemListeners.get(chatId) ?? [])]) {
      listener(item);
    }
  }

  stream(id: string, options: ChatStreamOptions = {}): ChatEventStream {
    if (this.store.get(CHAT_OBJECT_TYPE, requireText(id, "chat id")) === undefined) {
      throw new ChatNotFoundError(id);
    }
    if (options.after !== undefined && (!Number.isInteger(options.after) || options.after < 0)) {
      throw new ChatInputError("stream after must be a non-negative integer");
    }
    return new EventStream(this.store, id, options, (listener) => this.watchItems(id, listener));
  }

  private async readFacts(id: string): Promise<readonly Fact[]> {
    const facts: Fact[] = [];
    for await (const fact of this.store.read({
      object: { type: CHAT_OBJECT_TYPE, id },
    })) {
      facts.push(fact);
    }
    return facts;
  }

  private async requireFacts(id: string): Promise<readonly Fact[]> {
    await this.ready;
    const chatId = requireText(id, "chat id");
    if (this.store.get(CHAT_OBJECT_TYPE, chatId) === undefined) {
      throw new ChatNotFoundError(chatId);
    }
    return this.readFacts(chatId);
  }

  private async requireChat(id: string): Promise<void> {
    await this.ready;
    const chatId = requireText(id, "chat id");
    if (this.store.get(CHAT_OBJECT_TYPE, chatId) === undefined) throw new ChatNotFoundError(chatId);
  }

  private deliverMidRun(chatId: string, message: ChatMessage): Promise<void> {
    const active = this.active.get(chatId);
    if (active === undefined || active.ended) return Promise.resolve();
    const task = (async () => {
      const session = active.session ?? (await active.sessionReady);
      if (session === undefined || active.ended) return;
      try {
        const delivered = await session.sendMessage(promptFor([message], this.memoryKeepingFor?.(chatId)?.save, active.textFor));
        if (delivered) active.taken.add(message.id);
      } catch {
        // The message waits for the next round.
      }
    })();
    active.delivering.add(task);
    return task.finally(() => {
      active.delivering.delete(task);
    });
  }

  /** `releaseFirst`: the waiting messages go before the first round, not only after a round. */
  private ensureDrain(chatId: string, releaseFirst = false): Promise<void> {
    const previous = this.drains.get(chatId);
    const next = (previous === undefined
      ? Promise.resolve()
      : previous.then(
          () => undefined,
          () => undefined,
        )
    ).then(() => this.drainLoop(chatId, releaseFirst));
    this.drains.set(chatId, next);
    return next.finally(() => {
      if (this.drains.get(chatId) === next) this.drains.delete(chatId);
    });
  }

  private async drainLoop(chatId: string, releaseFirst: boolean): Promise<void> {
    let released = releaseFirst;
    await this.ready;
    if (this.store.get(CHAT_OBJECT_TYPE, chatId) === undefined) throw new ChatNotFoundError(chatId);
    for (;;) {
      // The reply ended: what waited goes now, as one turn. A stop keeps it waiting.
      if (released && !this.stopping.has(chatId)) {
        const facts = this.releaseFacts(chatId);
        if (facts.length > 0) this.appendFacts(facts);
      }
      const facts = await this.readFacts(chatId);
      const read = readChatFacts(facts);
      const unanswered = unansweredMessages(read.messages);
      if (unanswered.length === 0) return;
      if (this.stopping.has(chatId)) {
        this.rejectMessageWaiters(
          chatId,
          unanswered.map((message) => message.id),
          new ChatError(`chat "${chatId}" was stopped`),
        );
        return;
      }
      await this.runRound(chatId, unanswered, read.messages);
      released = true;
    }
  }

  private waiterKey(chatId: string, messageId: string): string {
    return `${chatId}\u0000${messageId}`;
  }

  private waitForMessageOutcome(chatId: string, messageId: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.messageWaiters.set(this.waiterKey(chatId, messageId), { resolve, reject });
    });
  }

  private settleMessageOutcome(chatId: string, reply: ChatMessage): void {
    if (reply.role !== "agent" || reply.replyTo === undefined) return;
    for (const messageId of reply.replyTo) {
      const key = this.waiterKey(chatId, messageId);
      const waiter = this.messageWaiters.get(key);
      if (waiter === undefined) continue;
      this.messageWaiters.delete(key);
      if (reply.failed === true) {
        waiter.reject(
          new ChatReplyFailedError(
            reply.failureReason ?? "failed",
            reply.text,
            reply.failureMessage,
          ),
        );
      } else {
        waiter.resolve();
      }
    }
  }

  private rejectMessageWaiters(
    chatId: string,
    messageIds: readonly string[],
    error: unknown,
  ): void {
    for (const messageId of messageIds) {
      const key = this.waiterKey(chatId, messageId);
      const waiter = this.messageWaiters.get(key);
      if (waiter === undefined) continue;
      this.messageWaiters.delete(key);
      waiter.reject(error);
    }
  }

  private isQuestionClaimed(chatId: string, questionId: string): boolean {
    return this.questionClaims.get(chatId)?.has(questionId) === true;
  }

  private claimQuestion(
    chatId: string,
    questionId: string,
    answer: AgentAnswer,
  ): QuestionClaim | undefined {
    const existing = this.questionClaims.get(chatId);
    if (existing?.has(questionId) === true) return undefined;
    const claims = existing ?? new Map<string, QuestionClaim>();
    if (existing === undefined) this.questionClaims.set(chatId, claims);
    const claim: QuestionClaim = { answer };
    claims.set(questionId, claim);
    return claim;
  }

  private releaseQuestionClaim(
    chatId: string,
    questionId: string,
    claim: QuestionClaim,
  ): void {
    const claims = this.questionClaims.get(chatId);
    if (claims?.get(questionId) !== claim) return;
    claims.delete(questionId);
    if (claims.size === 0) this.questionClaims.delete(chatId);
  }

  /**
   * One round: the agent's reply to the messages of `pending`. What it stores,
   * in this order:
   *
   * 1. the lines about the tool servers, before the session starts, so they
   *    stand before the reply they are about;
   * 2. the chat's request for a new session as taken, before the start, so one
   *    made while the session starts is not lost (`openSession`);
   * 3. each question as it is asked, and its end;
   * 4. the end of every question still open, before the reply: a chat whose
   *    reply is stored has no question that nothing can answer any more;
   * 5. the reply, which names the messages it answers and its session. It goes
   *    before the chat's own record of the session: a crash between the two
   *    leaves a chat that goes on in the reply's session, where the other order
   *    would run the same messages again in a session that has answered them;
   * 6. the chat's session and what it was started with;
   *
   * and only then are the senders told, so what they read next is all there.
   */
  private async runRound(
    chatId: string,
    pending: readonly ChatMessage[],
    messages: readonly ChatMessage[],
  ): Promise<void> {
    const active = this.beginRound(chatId, pending);
    let reply: ChatMessage | undefined;
    try {
      const round = await this.prepareRound(active, pending, messages);
      this.markNewAgent(chatId, pending[0], round.start.session.agent);
      const session = await this.openSession(active, round);
      active.session = session;
      const startedAt = this.clock();
      active.resolveSession(session);
      // A stop that came while the session was starting.
      if (active.abort.signal.aborted) void session?.stop().catch(() => undefined);
      await this.takeEvents(active, round.heard, session);
      active.ended = true;
      await deliveriesSettled(active);
      this.closeQuestions(chatId, active);
      reply = this.storeReply(active, round, startedAt, session === undefined ? "cancelled" : "done");
      if (reply.sessionId !== undefined) {
        await this.updateSession(chatId, reply.sessionId, round.start.session);
      }
      this.settleMessageOutcome(chatId, reply);
    } catch (caught) {
      throw await this.breakRound(active, pending, reply, caught);
    } finally {
      this.leaveRound(active);
    }
  }

  private beginRound(chatId: string, pending: readonly ChatMessage[]): ActiveRun {
    let resolveSession: (session: AgentSession | undefined) => void = () => undefined;
    const sessionReady = new Promise<AgentSession | undefined>((resolve) => {
      resolveSession = resolve;
    });
    const active: ActiveRun = {
      chatId,
      session: undefined,
      sessionReady,
      resolveSession,
      taken: new Set(pending.map((message) => message.id)),
      delivering: new Set(),
      textFor: (message) => message.text,
      questions: new Map(),
      agentClosed: new Set(),
      commands: new Map(),
      offersAll: undefined,
      allowed: undefined,
      abort: new AbortController(),
      heard: undefined,
      tools: undefined,
      ended: false,
    };
    this.active.set(chatId, active);
    // A new reply starts from no live words or steps.
    this.dropLive(chatId);
    if (this.stopping.has(chatId)) active.abort.abort();
    return active;
  }

  /** Forgets what of the running reply was sent live. */
  private dropLive(chatId: string): void {
    this.outputs.delete(chatId);
    this.liveMasks.delete(chatId);
    this.liveItems.delete(chatId);
  }

  /** Reads what the round starts from and asks the chat's owner for what its session is given. */
  private async prepareRound(
    active: ActiveRun,
    pending: readonly ChatMessage[],
    messages: readonly ChatMessage[],
  ): Promise<PreparedRound> {
    const { chatId } = active;
    const stored = this.store.get(CHAT_OBJECT_TYPE, chatId);
    if (stored === undefined) throw new ChatNotFoundError(chatId);
    const meta = decodeChatMeta(stored);
    const agent = agentOfChat(meta);
    const adapter = this.adapters.get(agent);
    if (adapter === undefined) throw new UnknownAgentError(agent);
    const access = accessChosen(meta.access, meta.chosen?.access);
    active.offersAll = this.offersFullAccess?.(chatId, adapter.name) === true ? { profile: meta.access, cwd: meta.folder } : undefined;
    const mcp = await this.takeMcp(chatId, adapter.name);
    const heard = new Heard({
      clock: this.clock,
      items: (at) =>
        new MessageItemBuilder({
          profile: access,
          cwd: meta.folder,
          secrets: () => this.mask.values(),
          at,
          emit: (item) => this.emitItem(chatId, item),
        }),
      push: (piece) => this.pushOutput(chatId, piece),
    });
    active.heard = heard;
    const given: RoundGiven = {
      meta,
      agent: adapter.name,
      access,
      messages,
      pending,
      settings: this.settingsFor?.(chatId),
      node: this.nodeFor?.(chatId),
      keeping: this.memoryKeepingFor?.(chatId),
    };
    const start = roundStart(given);
    // A message sent during the reply is read as the round's own are.
    active.textFor = start.textFor;
    const memory = this.memoryText(chatId, start, given.keeping);
    // On the run at once: whatever fails after this, the session's credential is ended.
    active.tools = this.toolsFor?.(chatId, adapter.name);
    const request = roundRequest(given, start, { memory, tools: active.tools, mcp });
    return { adapter, given, start, request, heard };
  }

  /** The servers of other makers: one that is off does not stop the reply, the chat says it in a line. */
  private async takeMcp(chatId: string, agent: string): Promise<ChatMcp | undefined> {
    let mcp: ChatMcp | undefined;
    this.mask.refresh();
    try {
      mcp = await this.mcpFor?.(chatId, agent);
    } catch {
      this.note(chatId, "Tool servers of other makers are off: they could not be looked at.");
    }
    // This session holds what is in the set now and what its servers were given, until it ends in any way.
    this.mask.begin(chatId, [...this.mask.presentValues(), ...(mcp?.secrets ?? [])]);
    for (const line of mcp?.lines ?? []) this.note(mcp?.lineChat ?? chatId, line);
    return mcp;
  }

  private memoryText(chatId: string, start: RoundStart, keeping: ChatMemoryKeeping | undefined): string | undefined {
    if (start.memory === "start") return this.memoryFor?.(chatId, start.words);
    return start.memory === "again" ? keeping?.again() : undefined;
  }

  /** Starts or resumes the round's session; undefined when the round was stopped before it started. */
  private async openSession(active: ActiveRun, round: PreparedRound): Promise<AgentSession | undefined> {
    const { chatId } = active;
    const { adapter, request } = round;
    const { sessionId, startsFresh } = round.start;
    const held = this.claimFor?.(chatId);
    const options = {
      signal: active.abort.signal,
      ...(held !== undefined && held.agent === adapter.name && !sessionClaimTaken(held) ? { claim: held } : {}),
    };
    // The request is taken before the start, so one made while it starts is not lost; a start that fails puts it back.
    if (startsFresh) this.clearFresh(chatId);
    let session: AgentSession | undefined;
    try {
      session =
        sessionId === undefined
          ? await this.sessions.start(adapter, request, options)
          : await this.sessions.resume(adapter, { ...request, sessionId }, options);
    } finally {
      if (session === undefined && startsFresh) this.startNewSession(chatId);
    }
    if (session === undefined && !active.abort.signal.aborted) {
      throw new ChatError(`chat "${chatId}" did not get an agent session`);
    }
    return session;
  }

  /** Follows the session to its end: its questions are stored as they come, the rest is kept for the reply. */
  private async takeEvents(active: ActiveRun, heard: Heard, session: AgentSession | undefined): Promise<void> {
    const { chatId } = active;
    for await (const event of session?.events ?? []) {
      if (event.type === "question") {
        await this.recordQuestion(chatId, active, event.question);
      } else if (event.type === "question-end") {
        // The person's answer is on its way to the agent: who claimed the question ends it.
        if (this.isQuestionClaimed(chatId, event.id)) active.agentClosed.add(event.id);
        else this.endQuestion(chatId, active, event.id, "closed");
      } else {
        // Set before the end is read, so nothing is given to a session that is over.
        if (event.type === "end") active.ended = true;
        heard.take(event);
      }
      // A piece of text has done this on its way out.
      if (event.type !== "text") this.remask(chatId);
      if (event.type === "end") return;
    }
  }

  /** Stores the reply; `noEnd` is how a round ended whose session never said so. */
  private storeReply(
    active: ActiveRun,
    round: PreparedRound,
    startedAt: number,
    noEnd: AgentEndReason,
  ): ChatMessage {
    const { given, start, heard } = round;
    const end = heard.end ?? { reason: noEnd };
    const reply = replyOf({
      id: this.newMessageId(),
      replyTo: [...active.taken],
      text: this.maskFor(heard.text.trim()),
      end: end.message === undefined ? end : { ...end, message: this.maskFor(end.message) },
      askedSession: start.sessionId,
      usage: heard.usage,
      startedAt,
      lastPiece: heard.lastPiece,
      built: heard.items.build(),
      messages: given.messages,
      keepsMemory: given.keeping !== undefined,
    });
    // The stored reply replaces what streamed, so that is gone before anyone is told of the reply.
    this.dropLive(active.chatId);
    const fact = this.appendReply(active.chatId, reply, given.pending[0]?.seq ?? "chats:reply");
    if (fact === undefined) throw new ChatError("the reply fact was not stored");
    return { ...reply, time: fact.time, seq: fact.seq };
  }

  private appendReply(chatId: string, reply: UnstoredReply, cause: number | string): Fact | undefined {
    const appended = this.appendFacts([
      {
        kind: MESSAGE_FACT,
        payload: messageFactPayload(reply),
        cause,
        object: { type: CHAT_OBJECT_TYPE, id: chatId },
      },
    ]);
    return appended.facts[0];
  }

  /**
   * Ends a round that broke, in the order of one that did not: its questions,
   * then a failed reply when none was stored, then its senders. A write that
   * fails here too must not keep the senders waiting. Gives the error to go on with, without a secret value.
   */
  private async breakRound(
    active: ActiveRun,
    pending: readonly ChatMessage[],
    reply: ChatMessage | undefined,
    caught: unknown,
  ): Promise<unknown> {
    const { chatId } = active;
    active.ended = true;
    active.resolveSession(undefined);
    await deliveriesSettled(active);
    // Masked after the wait: a value may have become secret during it.
    const error = this.maskedError(caught);
    try {
      this.closeQuestions(chatId, active);
    } catch {
      // The round's senders must still be settled.
    }
    try {
      if (reply === undefined) {
        const built = active.heard?.items.build();
        this.recordThrowReply(chatId, [...active.taken], pending[0]?.seq ?? "chats:reply", error, built);
      } else {
        this.settleMessageOutcome(chatId, reply);
      }
    } catch {
      // The round's senders must still be settled.
    }
    this.rejectMessageWaiters(chatId, [...active.taken], error);
    return error;
  }

  private leaveRound(active: ActiveRun): void {
    const { chatId } = active;
    try {
      active.tools?.end();
    } catch {
      // A credential that cannot be taken away now is taken away when the server starts again.
    }
    active.ended = true;
    active.resolveSession(undefined);
    this.mask.end(chatId);
    this.mask.refresh();
    this.dropLive(chatId);
    if (this.active.get(chatId) === active) this.active.delete(chatId);
  }

  private recordThrowReply(
    chatId: string,
    replyTo: readonly string[],
    cause: number | string,
    error: unknown,
    built?: BuiltItems | undefined,
  ): void {
    this.appendReply(chatId, brokenReply(this.newMessageId(), replyTo, error, built), cause);
  }

  private async updateSession(chatId: string, sessionId: string, start: SessionStart): Promise<void> {
    const stored = this.store.get(CHAT_OBJECT_TYPE, chatId);
    if (stored === undefined) return;
    const meta = decodeChatMeta(stored);
    if (meta.sessionId === sessionId && JSON.stringify(meta.session) === JSON.stringify(start)) return;
    const { switched, ...rest } = meta;
    const next: ChatMeta = {
      ...rest,
      // A reply of the earlier agent that ends after the choice leaves it standing.
      ...(switched === true && start.agent !== agentOfChat(meta) ? { switched } : {}),
      sessionId,
      session: start,
      updatedAt: this.clock(),
    };
    this.store.put(CHAT_OBJECT_TYPE, chatId, encodeChatMeta(next), "chats:session");
  }

  /** The person's choice: this chat's own access is full, for the reply that runs and after. */
  private allowAll(chatId: string, active: ActiveRun): void {
    const offered = active.offersAll;
    if (offered === undefined) return;
    this.choose(chatId, { access: "full" });
    active.allowed = { profile: accessChosen(offered.profile, "full"), cwd: offered.cwd };
  }

  /**
   * The running session keeps the access it started with, so the server allows its later command questions for the
   * person: only those full access would not ask.
   */
  private fullAccessAllows(active: ActiveRun, command: NonNullable<AgentQuestion["command"]>): boolean {
    const allowed = active.allowed;
    if (allowed === undefined) return false;
    return match(allowed.profile, { tool: command.tool, input: { command: command.value }, cwd: allowed.cwd }).allow;
  }

  /** Allows the command questions of the reply that were open beside the one the person answered. */
  private async answerAllowed(chatId: string, active: ActiveRun): Promise<void> {
    for (const [questionId, command] of [...active.commands]) {
      if (!this.fullAccessAllows(active, command)) continue;
      const answer = { choices: [ALLOW_ONCE_CHOICE] };
      const claim = this.claimQuestion(chatId, questionId, answer);
      if (claim === undefined) continue;
      try {
        if (await active.session?.answerQuestion(questionId, answer)) this.endQuestion(chatId, active, questionId, "answered", answer);
      } finally {
        this.releaseQuestionClaim(chatId, questionId, claim);
        active.agentClosed.delete(questionId);
      }
    }
  }

  private async answerServerQuestion(
    handler: ServerQuestions,
    chatId: string,
    questionId: string,
    answer: AgentAnswer,
  ): Promise<boolean> {
    const claim = this.claimQuestion(chatId, questionId, answer);
    if (claim === undefined) return false;
    try {
      if (!(await this.pending(chatId)).some((item) => item.id === questionId)) return false;
      // The fact is masked here, once, before any handler is given it: no handler stores the person's answer as it was typed.
      const end: NewFact = this.maskedFact({
        kind: QUESTION_END_FACT,
        payload: questionEndFactPayload(questionId, "answered", answer),
        cause: "chats:answer",
        object: { type: CHAT_OBJECT_TYPE, id: chatId },
      });
      if (!(await handler.answer(chatId, questionId, answer, end))) this.appendFacts([end]);
      await handler.settle(chatId, questionId);
      return true;
    } finally {
      this.releaseQuestionClaim(chatId, questionId, claim);
    }
  }

  private async recordQuestion(
    chatId: string,
    active: ActiveRun,
    question: AgentQuestion,
  ): Promise<void> {
    const { command } = question;
    // Nobody is asked, so nothing is stored; a session that took no answer is asked about as before.
    if (command !== undefined && this.fullAccessAllows(active, command)) {
      if (await active.session?.answerQuestion(question.id, { choices: [ALLOW_ONCE_CHOICE] })) return;
    }
    const offers = command !== undefined && active.offersAll !== undefined;
    const pending = await this.appendQuestion(chatId, offers ? withAllowAll(question) : question);
    if (pending === undefined) return;
    if (offers) active.commands.set(pending.id, command);
    else active.commands.delete(pending.id);
    active.questions.delete(pending.id);
    active.questions.set(pending.id, pending);
  }

  // Reads the chat's last stored message id once, for a chat this process has not seen a message of.
  private async loadLastMessage(chatId: string): Promise<void> {
    const object = { type: CHAT_OBJECT_TYPE, id: chatId };
    const facts: Fact[] = [];
    for await (const fact of this.store.read({ object, kinds: [MESSAGE_FACT], newest: 1 })) facts.push(fact);
    const read = readChatFacts(facts);
    // A message stored while the chat was read has set it already, and is newer.
    if (!this.lastMessages.has(chatId)) this.lastMessages.set(chatId, read.messages.at(-1)?.id ?? "");
  }

  private async appendQuestion(chatId: string, question: AgentQuestion): Promise<PendingQuestion | undefined> {
    if (!this.lastMessages.has(chatId)) await this.loadLastMessage(chatId);
    // Taken with no wait before the write: a question sits after the newest message stored.
    const after = this.lastMessages.get(chatId) ?? "";
    const result = this.appendFacts([
      {
        kind: QUESTION_FACT,
        payload: questionFactPayload(question, {}, after),
        cause: "chats:question",
        object: { type: CHAT_OBJECT_TYPE, id: chatId },
      },
    ]);
    const fact = result.facts[0];
    if (fact === undefined) return undefined;
    const choices = question.choices?.map((choice) => ({
      label: choice.label,
      ...(choice.description === undefined ? {} : { description: choice.description }),
    }));
    const pending: PendingQuestion = {
      id: question.id,
      chatId,
      prompt: question.prompt,
      ...(question.details === undefined ? {} : { details: question.details }),
      ...(choices === undefined ? {} : { choices }),
      ...(question.multiple === undefined ? {} : { multiple: question.multiple }),
      ...(question.freeText === undefined ? {} : { freeText: question.freeText }),
      after,
      askedAt: fact.time,
      seq: fact.seq,
    };
    return pending;
  }

  private endQuestion(
    chatId: string,
    active: ActiveRun,
    questionId: string,
    reason: "answered" | "closed",
    answer?: AgentAnswer | undefined,
    relayedBy?: string | undefined,
  ): boolean {
    if (!active.questions.has(questionId)) return false;
    active.questions.delete(questionId);
    active.commands.delete(questionId);
    this.appendFacts([
      {
        kind: QUESTION_END_FACT,
        payload: questionEndFactPayload(questionId, reason, answer, relayedBy),
        cause: reason === "answered" ? "chats:answer" : "chats:question-closed",
        object: { type: CHAT_OBJECT_TYPE, id: chatId },
      },
    ]);
    return true;
  }

  private closeQuestions(chatId: string, active: ActiveRun): void {
    for (const questionId of [...active.questions.keys()]) {
      if (this.isQuestionClaimed(chatId, questionId)) continue;
      this.endQuestion(chatId, active, questionId, "closed");
    }
  }
}

/** A message on its way to the round's session: the round waits for it before it writes its reply. */
async function whileDelivering<T>(active: ActiveRun, attempt: Promise<T>): Promise<T> {
  const waited = attempt.then(
    () => undefined,
    () => undefined,
  );
  active.delivering.add(waited);
  try {
    return await attempt;
  } finally {
    active.delivering.delete(waited);
  }
}

/** Waits until no message is on its way to the round's session any more. */
async function deliveriesSettled(active: ActiveRun): Promise<void> {
  while (active.delivering.size > 0) {
    await Promise.allSettled([...active.delivering]);
  }
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ChatInputError(`${label} must be a non-empty string`);
  }
  return value;
}

/** Opens the chats module on a store. */
export function openChats(options: ChatsOptions): Chats {
  if (!isRecord(options)) throw new ChatInputError("openChats needs an options object");
  if (options.store === undefined) throw new ChatInputError("openChats needs a store");
  return new ChatService(options);
}


/** Deletes the files of a withdrawn message, and the folder they were kept in when it is empty. */
async function removeMessageFiles(files: readonly Attachment[]): Promise<void> {
  for (const file of files) {
    await rm(file.path, { force: true });
    await rmdir(dirname(file.path)).catch(() => undefined);
  }
}
