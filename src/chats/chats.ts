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
  sessionIsOn,
  withAccessLevel,
  agentCapabilities,
  agentGoesOn,
  agentPlaceClaimed,
  defaultAccess,
  type AgentAdapter,
  type AgentAnswer,
  type AgentEndReason,
  type AgentNode,
  type AgentPlace,
  type AgentQuestion,
  type AgentSession,
  type AgentsSettings,
  type AgentUsage,
  type AccessProfile,
  type AccessLevel,
} from "../agents/index.ts";
import { isRecord, messageOf } from "../platform/support.ts";
import type { Fact, NewFact, Store } from "../store/index.ts";
import { attachmentTarget, safeFileName, storeAttachments } from "./attachments.ts";
import { moveUpload, Uploads, type ChatUpload, type UploadClaim } from "./uploads.ts";
import { MessageItemBuilder } from "./items.ts";
import { earlierConversation } from "./history.ts";
import { maskedFactPayload } from "./mask-fact.ts";
import { SecretMask } from "./secret-mask.ts";
import { isPersonsOwn, typedSkillText, type TypedMessage } from "./typed-skill.ts";
import {
  ChatAttachmentError,
  ChatError,
  ChatInputError,
  ChatNotFoundError,
  ChatReplyFailedError,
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
  unansweredMessages,
  type ChatMeta,
  type SessionStart,
} from "./persistence.ts";
import { compactedLast, contextDropped, contextOfUsage, memoryHintFor } from "./context.ts";
import { recoverOpenQuestions } from "./recovery.ts";
import {
  CHAT_OBJECT_TYPE,
  MESSAGE_FACT,
  QUESTION_END_FACT,
  QUESTION_FACT,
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
  type ChatLiveItem,
  type ChatMessage,
  type ChatMessageItem,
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
  readonly abort: AbortController;
  /** Resolves if the round has to wait for a free agent place. */
  readonly queued: Promise<undefined>;
  readonly markQueued: () => void;
  ended: boolean;
}

interface MessageWaiter {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

interface QuestionClaim {
  readonly answer: AgentAnswer;
}

/** The prompt for a set of messages: each in its own block, with its files. */
export function promptFor(
  messages: readonly ChatMessage[],
  savePrompt?: string | undefined,
  textFor: (message: TypedMessage) => string = (message) => message.text,
): string {
  const parts = messages.map((message) => {
    // A person's "Save memory" gives the agent the bot's save prompt, not the words on the button.
    if (message.saveMemory === true && savePrompt !== undefined) return savePrompt;
    const fileLines = message.attachments.map(
      (file) => `- ${file.path} (${file.name}, ${file.type}, ${file.size} B)`,
    );
    const body = [
      textFor(message),
      fileLines.length === 0 ? "" : `Attached files:\n${fileLines.join("\n")}`,
    ]
      .filter((part) => part.length > 0)
      .join("\n\n");
    if (message.appended === undefined || message.appended.length === 0) return body;
    return body.length === 0 ? message.appended : `${body}\n\n---\n\n${message.appended}`;
  });
  return parts.filter((part) => part.length > 0).join("\n\n---\n\n");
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

class ChatService implements Chats {
  private readonly store: Store;
  private adapters: ReadonlyMap<string, AgentAdapter>;
  private readonly attachmentsDir: string | undefined;
  private readonly uploads: Uploads | undefined;
  private readonly sessions: AgentSessions;
  private readonly clock: () => number;
  private readonly newId: () => string;
  private readonly newMessageId: () => string;
  private readonly active = new Map<string, ActiveRun>();
  /** The id of each chat's last stored message, as far as this process has seen one. */
  private readonly lastMessages = new Map<string, string>();
  private readonly drains = new Map<string, Promise<void>>();
  private readonly messageWaiters = new Map<string, MessageWaiter>();
  private readonly questionClaims = new Map<string, Map<string, QuestionClaim>>();
  private readonly serverQuestions: ServerQuestions[] = [];
  private readonly ready: Promise<void>;
  private readonly stopping = new Set<string>();
  /** Waiting messages being handed to a running reply now, by chat and message id; none of them can be changed or withdrawn. */
  private readonly sending = new Set<string>();
  private readonly placeFor: ((chatId: string) => AgentPlace | undefined) | undefined;
  private readonly nodeFor: ((chatId: string) => AgentNode | undefined) | undefined;
  private readonly memoryFor: ((chatId: string, text: string) => string | undefined) | undefined;
  private readonly memoryKeepingFor: ((chatId: string) => ChatMemoryKeeping | undefined) | undefined;
  private readonly settingsFor: ChatsOptions["settingsFor"];
  private readonly toolsFor: ChatsOptions["toolsFor"];
  private readonly mcpFor: ChatsOptions["mcpFor"];
  private readonly mask: SecretMask;
  /** The running reply's text so far, by chat; it is not stored until the reply ends. */
  private readonly outputs = new Map<string, string>();
  // What the agent said so far in the running reply, as it said it: the live output is the masked form of it.
  private readonly liveRaw = new Map<string, string>();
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
    this.placeFor = options.placeFor;
    this.nodeFor = options.nodeFor;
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

  async get(id: string): Promise<Chat | undefined> {
    await this.ready;
    const stored = this.store.get(CHAT_OBJECT_TYPE, requireText(id, "chat id"));
    if (stored === undefined) return undefined;
    const facts = await this.readFacts(stored.id);
    return chatFromFacts(stored, facts);
  }

  async list(): Promise<readonly Chat[]> {
    await this.ready;
    const chats: Chat[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = this.store.list(CHAT_OBJECT_TYPE, {
        ...(cursor === undefined ? {} : { cursor }),
        limit: 1000,
      });
      for (const stored of page.objects) {
        const facts = await this.readFacts(stored.id);
        chats.push(chatFromFacts(stored, facts));
      }
      if (page.next === undefined) return chats;
      cursor = page.next;
    }
  }

  ids(): readonly string[] {
    return [...this.store.versions(CHAT_OBJECT_TYPE).keys()].sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
  }

  async openQuestions(chat?: string): Promise<ReadonlyMap<string, readonly PendingQuestion[]>> {
    await this.ready;
    // Only the question facts are read first: a chat none of whose questions is still open is not read at all.
    const asked = new Map<string, Set<string>>();
    const kinds = [QUESTION_FACT, QUESTION_END_FACT];
    const read = chat === undefined ? { kinds } : { kinds, object: { type: CHAT_OBJECT_TYPE, id: requireText(chat, "chat id") } };
    for await (const fact of this.store.read(read)) {
      if (fact.object?.type !== CHAT_OBJECT_TYPE) continue;
      const open = asked.get(fact.object.id) ?? new Set<string>();
      asked.set(fact.object.id, open);
      const question = isRecord(fact.payload) && typeof fact.payload.id === "string" ? fact.payload.id : "";
      if (fact.kind === QUESTION_FACT) open.add(question);
      else open.delete(question);
    }
    const found = new Map<string, readonly PendingQuestion[]>();
    for (const id of [...asked.keys()].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))) {
      if ((asked.get(id)?.size ?? 0) === 0 || this.store.get(CHAT_OBJECT_TYPE, id) === undefined) continue;
      const pending = readChatFacts(await this.readFacts(id)).pending;
      if (pending.length > 0) found.set(id, pending);
    }
    return found;
  }

  async messages(id: string): Promise<readonly ChatMessage[]> {
    const facts = await this.requireFacts(id);
    return readChatFacts(facts).messages;
  }

  async pending(id: string): Promise<readonly PendingQuestion[]> {
    const facts = await this.requireFacts(id);
    return readChatFacts(facts).pending;
  }

  async sendMessage(id: string, input: SendMessageInput): Promise<ChatMessage> {
    const message = await this.post(id, input);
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
    const { messageId, text, attachmentsInput, uploadIds } = this.checkMessage(input);
    const stored = await storeAttachments(this.attachmentsDir, id, messageId, attachmentsInput);
    const taken = await this.takeUploads(id, messageId, uploadIds, stored.length);
    const attachments = [...stored, ...taken];
    const sender: ChatMessageSender = options.sender ?? { type: "person" };
    const appended = options.appended;
    // The person's request for a new session waits for a message of the person; the server's own is for its own message.
    const fresh = input.newSession === true || (sender.type === "person" && this.freshWanted(id, input));
    const newAgent = options.toRunning !== true && this.firstForNewAgent(id);
    const payload = messageFactPayload({
      id: messageId,
      role: "person",
      text,
      attachments,
      sender,
      ...(appended === undefined ? {} : { appended }),
      ...(fresh ? { newSession: true } : {}),
      ...(newAgent ? { newAgent: true } : {}),
      ...(input.saveMemory === true ? { saveMemory: true } : {}),
    });
    // The person's next message takes the waiting ones before it, in the same write.
    const released = sender.type === "person" && !this.busy(id) ? this.releaseFacts(id) : [];
    const result = this.appendFacts([
      ...released,
      {
        kind: MESSAGE_FACT,
        payload,
        cause: "chats:send",
        object: { type: CHAT_OBJECT_TYPE, id },
      },
    ]);
    const fact = result.facts[result.facts.length - 1];
    if (fact === undefined) throw new ChatError("the message fact was not stored");
    const message: ChatMessage = {
      id: messageId,
      role: "person",
      text,
      attachments,
      sender,
      ...(appended === undefined ? {} : { appended }),
      ...(fresh ? { newSession: true } : {}),
      ...(newAgent ? { newAgent: true } : {}),
      ...(input.saveMemory === true ? { saveMemory: true } : {}),
      time: fact.time,
      seq: fact.seq,
    };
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
      // A round waiting for a place takes nothing; the caller must not wait with it.
      const session = active.session ?? (await Promise.race([active.sessionReady, active.queued]));
      if (session === undefined || active.ended) return false;
      try {
        const given = active.textFor({ role: "person", text: message, sender: options?.sender });
        if (!(await session.sendMessage(given))) return false;
      } catch {
        return false;
      }
      const messageId = this.newMessageId();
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
      return true;
    })();
    // The round waits for this before it writes its reply.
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

  async waiting(id: string): Promise<readonly ChatMessage[]> {
    await this.requireChat(id);
    return this.readWaiting(id).waiting;
  }

  async enqueue(id: string, input: SendMessageInput): Promise<ChatMessage | undefined> {
    await this.requireChat(id);
    if (!this.busy(id)) return undefined;
    const { messageId, text, attachmentsInput, uploadIds } = this.checkMessage(input);
    const stored = await storeAttachments(this.attachmentsDir, id, messageId, attachmentsInput);
    const taken = await this.takeUploads(id, messageId, uploadIds, stored.length);
    const attachments = [...stored, ...taken];
    const sender: ChatMessageSender = { type: "person" };
    // A message that waits carries the request with it: it is taken here, and the round that sends it starts the session.
    const fresh = this.freshWanted(id, input);
    if (fresh) this.clearFresh(id);
    const result = this.appendFacts([
      {
        kind: WAITING_FACT,
        payload: messageFactPayload({
          id: messageId,
          role: "person",
          text,
          attachments,
          sender,
          ...(fresh ? { newSession: true } : {}),
          ...(input.saveMemory === true ? { saveMemory: true } : {}),
        }),
        cause: "chats:waiting",
        object: { type: CHAT_OBJECT_TYPE, id },
      },
    ]);
    const fact = result.facts[0];
    if (fact === undefined) throw new ChatError("the waiting message was not stored");
    // The reply may have ended while the files were kept: nothing is left to send it, so a round starts.
    if (!this.active.has(id)) void this.ensureDrain(id, true).catch(() => undefined);
    return {
      id: messageId,
      role: "person",
      text,
      attachments,
      sender,
      ...(fresh ? { newSession: true } : {}),
      ...(input.saveMemory === true ? { saveMemory: true } : {}),
      time: fact.time,
      seq: fact.seq,
    };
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
        // A round waiting for a place takes nothing; the caller must not wait with it.
        const session = active.session ?? (await Promise.race([active.sessionReady, active.queued]));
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
      // The round waits for this before it writes its reply.
      const waited = attempt.then(
        () => undefined,
        () => undefined,
      );
      active.delivering.add(waited);
      try {
        return (await attempt) ? found : { ok: false, why: "refused" };
      } finally {
        active.delivering.delete(waited);
      }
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
    // A waiting message takes the agent of the time it is sent, and only the first of them begins its session.
    const newAgent = this.firstForNewAgent(id);
    return messages.flatMap((message, index) => [
      {
        kind: MESSAGE_FACT,
        payload: messageFactPayload({
          id: message.id,
          role: "person",
          text: message.text,
          attachments: message.attachments,
          ...(message.sender === undefined ? {} : { sender: message.sender }),
          ...(message.newSession === true ? { newSession: true } : {}),
          ...(newAgent && index === 0 ? { newAgent: true } : {}),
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
    const waiting = this.readWaiting(id).waiting.filter((item) => !this.sending.has(this.waiterKey(id, item.id)));
    return this.releasedFacts(id, waiting);
  }

  /** Whether a reply runs or is about to start: a message sent now waits. */
  private busy(id: string): boolean {
    if (this.active.has(id)) return true;
    if (!this.drains.has(id)) return false;
    const facts = this.store.readSync({ object: { type: CHAT_OBJECT_TYPE, id } });
    return unansweredMessages(readChatFacts(facts).messages).length > 0;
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
    return unansweredMessages(readChatFacts(await this.readFacts(id)).messages).length > 0;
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
    this.liveRaw.delete(id);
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
    const next: ChatMeta = {
      ...rest,
      ...(moved ? { switched: true } : {}),
      ...(Object.keys(chosen).length === 0 ? {} : { chosen }),
      updatedAt: this.clock(),
    };
    this.store.put(CHAT_OBJECT_TYPE, id, encodeChatMeta(next), "chats:choose");
    return chosen;
  }

  startNewSession(id: string): void {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined) throw new ChatNotFoundError(id);
    const meta = decodeChatMeta(stored);
    if (meta.fresh === true) return;
    this.store.put(CHAT_OBJECT_TYPE, id, encodeChatMeta({ ...meta, fresh: true, updatedAt: this.clock() }), "chats:new-session");
  }

  /** Whether the next message is the first for an agent chosen for the chat, in place of one that had a session. */
  private firstForNewAgent(id: string): boolean {
    const stored = this.store.get(CHAT_OBJECT_TYPE, id);
    if (stored === undefined) return false;
    const meta = decodeChatMeta(stored);
    return meta.switched === true && meta.session !== undefined && meta.session.agent !== agentOfChat(meta);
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
    const claim = this.claimQuestion(chatId, questionId, answer);
    if (claim === undefined) return false;
    try {
      const accepted = await active.session.answerQuestion(questionId, answer);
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
      this.endQuestion(chatId, active, questionId, "answered", answer, relayedBy);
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

  // Live output: a value split over two pieces is masked too, so the last characters that could start one wait for the next piece.
  private pushOutput(chatId: string, piece: string): void {
    const secrets = this.mask.values();
    const raw = (this.liveRaw.get(chatId) ?? "") + piece;
    this.liveRaw.set(chatId, raw);
    if (secrets.length === 0) {
      this.addOutput(chatId, piece);
      return;
    }
    const masked = this.mask.text(raw);
    const hold = Math.max(...secrets.map((secret) => secret.length)) - 1;
    const upto = masked.length - hold;
    const sent = this.outputs.get(chatId)?.length ?? 0;
    if (upto > sent) this.addOutput(chatId, masked.slice(sent, upto));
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

  private async requireChat(id: string): Promise<Chat> {
    await this.ready;
    const chatId = requireText(id, "chat id");
    const stored = this.store.get(CHAT_OBJECT_TYPE, chatId);
    if (stored === undefined) throw new ChatNotFoundError(chatId);
    const facts = await this.readFacts(chatId);
    return chatFromFacts(stored, facts);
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

  private async runRound(
    chatId: string,
    pending: readonly ChatMessage[],
    messages: readonly ChatMessage[],
  ): Promise<void> {
    let resolveSession: (session: AgentSession | undefined) => void = () => undefined;
    const sessionReady = new Promise<AgentSession | undefined>((resolve) => {
      resolveSession = resolve;
    });
    let markQueued: () => void = () => undefined;
    const queued = new Promise<undefined>((resolve) => {
      markQueued = () => resolve(undefined);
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
      abort: new AbortController(),
      queued,
      markQueued,
      ended: false,
    };
    this.active.set(chatId, active);
    // A new reply starts from no live words or steps.
    this.outputs.delete(chatId);
    this.liveRaw.delete(chatId);
    this.liveItems.delete(chatId);
    if (this.stopping.has(chatId)) active.abort.abort();
    let replyText = "";
    let afterTool = false;
    let endSessionId: string | undefined;
    let endMessage: string | undefined;
    let endRetryable = false;
    let reason: AgentEndReason = "done";
    let reply: ChatMessage | undefined;
    let settled = false;
    let turnStart: number | undefined;
    let lastPiece: number | undefined;
    let endUsage: AgentUsage | undefined;
    let lastUsage: AgentUsage | undefined;
    let endCompacted = false;
    let builder: MessageItemBuilder | undefined;
    let tools: ChatSessionTools | undefined;
    try {
      const stored = this.store.get(CHAT_OBJECT_TYPE, chatId);
      if (stored === undefined) throw new ChatNotFoundError(chatId);
      const meta = decodeChatMeta(stored);
      const agent = agentOfChat(meta);
      const adapter = this.adapters.get(agent);
      if (adapter === undefined) throw new UnknownAgentError(agent);
      const access = accessChosen(meta.access, meta.chosen?.access);
      // The servers of other makers: one that is off does not stop the reply, the chat says it in a line.
      let mcp: ChatMcp | undefined;
      this.mask.refresh();
      try {
        mcp = await this.mcpFor?.(chatId, adapter.name);
      } catch {
        this.note(chatId, "Tool servers of other makers are off: they could not be looked at.");
      }
      // This session holds what is in the set now and what its servers were given, until it ends in any way.
      this.mask.begin(chatId, [...this.mask.presentValues(), ...(mcp?.secrets ?? [])]);
      for (const line of mcp?.lines ?? []) this.note(mcp?.lineChat ?? chatId, line);
      builder = new MessageItemBuilder({
        profile: access,
        cwd: meta.folder,
        secrets: () => this.mask.values(),
        at: () => replyText.length,
        emit: (item) => this.emitItem(chatId, item),
      });
      const given = this.settingsFor?.(chatId);
      const skills = [...(given?.skills ?? [])];
      const node = this.nodeFor?.(chatId);
      // A session of another agent cannot be resumed, nor one that read other skills when it started, nor one on another machine,
      // nor at a level where the agent cannot go on in one.
      const goesOn = agentGoesOn(adapter.name, access);
      const earlier = currentSessionId(meta, messages);
      const sessionId =
        pending.some((message) => message.newSession === true) ||
        (earlier !== undefined &&
          (!goesOn || !sessionIsOn(earlier, node?.name) || !sessionFits(sessionStartOf(meta, true), adapter.name, skills)))
          ? undefined
          : earlier;
      // The owner's model and effort are those of its agent: another agent starts with its own.
      const model = meta.chosen?.model ?? (agent === meta.agent ? meta.model : undefined);
      const effort = meta.chosen?.effort ?? (agent === meta.agent ? given?.effort : undefined);
      const keeping = this.memoryKeepingFor?.(chatId);
      // What the person typed stays in the chat; the agent may be given a skill's text before it. A message
      // sent during the reply is read with the same skills.
      if (given?.typedSkills === true) {
        active.textFor = (message) => (isPersonsOwn(message) ? typedSkillText(message.text, skills, adapter.name) : message.text);
      }
      // The memory a message names is found in the person's words, not in a skill's.
      const inputPrompt = promptFor(pending, keeping?.save);
      const agentPrompt = promptFor(pending, keeping?.save, active.textFor);
      // A new session starts with the bot's memory; a session whose context was compacted gets L0 and L1 again.
      const memory =
        sessionId === undefined
          ? this.memoryFor?.(chatId, inputPrompt)
          : keeping !== undefined && compactedLast(messages, sessionId)
            ? keeping.again()
            : undefined;
      tools = this.toolsFor?.(chatId, adapter.name);
      // A new session that takes the place of an earlier one, not asked for, is told what was just said.
      // Only a bot's own chats have the search tool.
      const history =
        sessionId === undefined && earlier !== undefined
          ? earlierConversation(messages, pending, tools !== undefined && keeping !== undefined ? "search_memory" : undefined)
          : undefined;
      const request = {
        cwd: meta.folder,
        prompt: [memory, history, agentPrompt].filter((part) => part !== undefined && part.length > 0).join("\n\n"),
        access,
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        ...(node === undefined ? {} : { node }),
        ...(skills.length === 0 ? {} : { skills }),
        ...(tools === undefined ? {} : { operad: tools.operad }),
        ...(mcp === undefined || mcp.servers.length === 0 ? {} : { mcpServers: mcp.servers }),
        ...(keeping === undefined ? {} : { compact: { at: keeping.compactAt, flush: keeping.save } }),
      };
      const held = this.placeFor?.(chatId);
      const options = {
        holder: chatId,
        signal: active.abort.signal,
        onWait: () => active.markQueued(),
        ...(held !== undefined && held.agent === adapter.name && !agentPlaceClaimed(held)
          ? { place: held }
          : {}),
      };
      // The request is taken before the start, so one made while it starts is not lost; a start that fails puts it back.
      const startsFresh = sessionId === undefined && pending.some((message) => message.newSession === true);
      if (startsFresh) this.clearFresh(chatId);
      let session: AgentSession | undefined;
      try {
        session =
          sessionId === undefined
            ? await this.sessions.start(adapter, request, options)
            : await this.sessions.resume(adapter, { ...request, sessionId }, options);
      } catch (error) {
        if (startsFresh) this.startNewSession(chatId);
        throw error;
      }
      if (session === undefined && startsFresh) this.startNewSession(chatId);
      if (session === undefined) {
        if (!active.abort.signal.aborted) {
          throw new ChatError(`chat "${chatId}" did not get an agent session`);
        }
        reason = "cancelled";
      }
      active.session = session;
      turnStart = this.clock();
      active.resolveSession(session);
      // A stop that came while the session was starting.
      if (active.abort.signal.aborted) void session?.stop().catch(() => undefined);
      for await (const event of session?.events ?? []) {
        if (event.type === "text") {
          let piece = event.text;
          if (piece.length > 0) {
            builder.text(event.text);
            if (afterTool && !replyText.endsWith("\n\n") && !piece.startsWith("\n\n")) piece = `\n\n${piece}`;
            replyText += piece;
            lastPiece = this.clock();
            this.pushOutput(chatId, piece);
            afterTool = false;
          }
        } else if (event.type === "thinking") {
          builder.thinking(event.text);
        } else if (event.type === "tool-start") {
          builder.toolStart(event);
          if (replyText.length > 0) afterTool = true;
        } else if (event.type === "tool-end") {
          builder.toolEnd(event);
          if (replyText.length > 0) afterTool = true;
        } else if (event.type === "usage") {
          lastUsage = event.usage;
        } else if (event.type === "question") {
          await this.recordQuestion(chatId, active, event.question);
        } else if (event.type === "question-end") {
          if (this.isQuestionClaimed(chatId, event.id)) {
            active.agentClosed.add(event.id);
          } else {
            this.endQuestion(chatId, active, event.id, "closed");
          }
        } else if (event.type === "end") {
          active.ended = true;
          reason = event.reason;
          endSessionId = event.sessionId ?? undefined;
          endMessage = event.message === undefined ? undefined : this.maskFor(event.message);
          endRetryable = event.retryable === true;
          endUsage = event.usage;
          endCompacted = event.compaction !== undefined;
          lastPiece ??= this.clock();
          break;
        }
      }
      active.ended = true;
      while (active.delivering.size > 0) {
        await Promise.allSettled([...active.delivering]);
      }
      this.closeQuestions(chatId, active);
      const finalText = this.maskFor(replyText.trim());
      const failed = reason !== "done";
      // A failed round never moves the chat to another session than the one it asked for.
      if (failed && sessionId !== undefined && endSessionId !== undefined) endSessionId = sessionId;
      const replyId = this.newMessageId();
      const tookMs =
        turnStart === undefined || lastPiece === undefined
          ? undefined
          : Math.max(0, lastPiece - turnStart);
      const tokens = tokensOf(endUsage);
      const context = contextOfUsage(lastUsage, endUsage);
      const keepsMemory = keeping !== undefined;
      // Compacted when the agent says so, or when the context is smaller than the last reply's in the same session.
      const compacted =
        keepsMemory && (endCompacted || contextDropped(messages, endSessionId ?? sessionId, context));
      const memoryHint =
        keepsMemory && !compacted && !failed ? memoryHintFor(messages, endSessionId ?? sessionId, context) : undefined;
      const built = builder.build();
      const replyPayload = messageFactPayload({
        id: replyId,
        role: "agent",
        text: finalText,
        attachments: [],
        replyTo: [...active.taken],
        ...(endSessionId === undefined ? {} : { sessionId: endSessionId }),
        ...(failed
          ? {
              failed: true,
              failureReason: reason,
              ...(endMessage === undefined ? {} : { failureMessage: endMessage }),
              ...(endRetryable ? { retryable: true } : {}),
            }
          : {}),
        ...(tookMs === undefined ? {} : { tookMs }),
        ...(tokens === undefined ? {} : { tokens }),
        ...(context === undefined ? {} : { context }),
        ...(built.items.length === 0 ? {} : { items: built.items }),
        ...(built.omitted === 0 ? {} : { itemsOmitted: built.omitted }),
        ...(compacted ? { compacted: true } : {}),
        ...(memoryHint === undefined ? {} : { memoryHint }),
      });
      // The stored reply replaces what streamed.
      this.outputs.delete(chatId);
    this.liveRaw.delete(chatId);
      this.liveItems.delete(chatId);
      const appended = this.appendFacts([
        {
          kind: MESSAGE_FACT,
          payload: replyPayload,
          cause: pending[0]?.seq ?? "chats:reply",
          object: { type: CHAT_OBJECT_TYPE, id: chatId },
        },
      ]);
      const replyFact = appended.facts[0];
      if (replyFact === undefined) throw new ChatError("the reply fact was not stored");
      reply = {
        id: replyId,
        role: "agent",
        text: finalText,
        attachments: [],
        replyTo: [...active.taken],
        ...(endSessionId === undefined ? {} : { sessionId: endSessionId }),
        ...(failed
          ? {
              failed: true,
              failureReason: reason,
              ...(endMessage === undefined ? {} : { failureMessage: endMessage }),
              ...(endRetryable ? { retryable: true } : {}),
            }
          : {}),
        ...(tookMs === undefined ? {} : { tookMs }),
        ...(tokens === undefined ? {} : { tokens }),
        ...(context === undefined ? {} : { context }),
        ...(built.items.length === 0 ? {} : { items: built.items }),
        ...(built.omitted === 0 ? {} : { itemsOmitted: built.omitted }),
        ...(compacted ? { compacted: true } : {}),
        ...(memoryHint === undefined ? {} : { memoryHint }),
        time: replyFact.time,
        seq: replyFact.seq,
      };
      if (endSessionId !== undefined) {
        await this.updateSession(chatId, endSessionId, { agent: adapter.name, skills, ...(goesOn ? {} : { once: true }) });
      }
      this.settleMessageOutcome(chatId, reply);
      settled = true;
    } catch (caught) {
      const error = this.maskedError(caught);
      active.ended = true;
      active.resolveSession(undefined);
      while (active.delivering.size > 0) {
        await Promise.allSettled([...active.delivering]);
      }
      try {
        this.closeQuestions(chatId, active);
      } catch {
        // The round's senders must still be settled.
      }
      if (reply === undefined) {
        try {
          const built = builder?.build();
          this.recordThrowReply(
            chatId,
            [...active.taken],
            pending[0]?.seq ?? "chats:reply",
            error,
            built,
          );
        } catch {
          // The round's senders must still be settled.
        }
      } else if (!settled) {
        try {
          this.settleMessageOutcome(chatId, reply);
        } catch {
          // The round's senders must still be settled.
        }
      }
      this.rejectMessageWaiters(chatId, [...active.taken], error);
      throw error;
    } finally {
      try {
        tools?.end();
      } catch {
        // A credential that cannot be taken away now is taken away when the server starts again.
      }
      active.ended = true;
      active.resolveSession(undefined);
      this.outputs.delete(chatId);
      this.liveRaw.delete(chatId);
      this.mask.end(chatId);
      this.mask.refresh();
      this.liveItems.delete(chatId);
      if (this.active.get(chatId) === active) this.active.delete(chatId);
    }
  }

  private recordThrowReply(
    chatId: string,
    replyTo: readonly string[],
    cause: number | string,
    error: unknown,
    built?: { readonly items: readonly ChatMessageItem[]; readonly omitted: number } | undefined,
  ): void {
    const replyId = this.newMessageId();
    const detail = messageOf(error);
    const payload = messageFactPayload({
      id: replyId,
      role: "agent",
      text: "",
      attachments: [],
      replyTo,
      failed: true,
      failureReason: "failed",
      ...(detail.length === 0 ? {} : { failureMessage: detail }),
      ...(built === undefined || built.items.length === 0 ? {} : { items: built.items }),
      ...(built === undefined || built.omitted === 0 ? {} : { itemsOmitted: built.omitted }),
    });
    this.appendFacts([
      {
        kind: MESSAGE_FACT,
        payload,
        cause,
        object: { type: CHAT_OBJECT_TYPE, id: chatId },
      },
    ]);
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
    const pending = await this.appendQuestion(chatId, question);
    if (pending === undefined) return;
    active.questions.delete(pending.id);
    active.questions.set(pending.id, pending);
  }

  // Reads the chat's last stored message id once, for a chat this process has not seen a message of.
  private async loadLastMessage(chatId: string): Promise<void> {
    const read = readChatFacts(await this.readFacts(chatId));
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

/**
 * The tokens a reply used: the input and output tokens its agent reported for
 * the turn. None reported (or all zero) is no number, never a guess.
 */
function tokensOf(usage: AgentUsage | undefined): number | undefined {
  if (usage === undefined) return undefined;
  const total = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  return total > 0 ? total : undefined;
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ChatInputError(`${label} must be a non-empty string`);
  }
  return value;
}

/** The agent a chat's next round runs: the one chosen for the chat, else its owner's. */
function agentOfChat(meta: ChatMeta): string {
  return meta.chosen?.agent ?? meta.agent;
}

/** A chat's access at the level a person chose for it, built from its own profile; the profile as it is when none is chosen. */
function accessChosen(profile: AccessProfile, level: AccessLevel | undefined): AccessProfile {
  if (level === undefined) return profile;
  // The plan level made the profile read only; another level does not keep that.
  const copy: { [key: string]: unknown } = { ...profile };
  delete copy["readOnly"];
  return withAccessLevel(copy as unknown as AccessProfile, level);
}

/**
 * What the chat's latest session was started with. A chat stored before this
 * was kept had its agent as it is stored and no skills, since none were sent.
 */
function sessionStartOf(meta: ChatMeta, mayHaveSession: boolean): SessionStart | undefined {
  if (meta.session !== undefined) return meta.session;
  return meta.sessionId === undefined && !mayHaveSession ? undefined : { agent: agentOfChat(meta), skills: [] };
}

/**
 * Whether the session the chat last started can go on with this agent and
 * these skills. An agent that takes no skills reads none, so they never end a
 * session; a chat with no record of its session's start is taken as fitting.
 * One started where its agent cannot go on never does, at any level: it keeps
 * what it was opened with.
 */
function sessionFits(start: SessionStart | undefined, agent: string, skills: readonly string[]): boolean {
  if (start === undefined) return true;
  if (start.agent !== agent || start.once === true) return false;
  if (!agentCapabilities(agent).skills) return true;
  return JSON.stringify(start.skills) === JSON.stringify(skills);
}

function currentSessionId(meta: ChatMeta, messages: readonly ChatMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "agent" && message.sessionId !== undefined) return message.sessionId;
  }
  return meta.sessionId;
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
