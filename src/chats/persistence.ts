/** Encoding chats, messages and questions as store facts and objects. */

import { isAccessLevel } from "../agents/index.ts";
import type {
  AccessProfile,
  AgentAnswer,
  AgentEndReason,
  AgentQuestion,
} from "../agents/index.ts";
import { isRecord } from "../platform/support.ts";
import type { Fact, JsonObject, JsonValue, StoredObject } from "../store/index.ts";
import { decodeAttachments } from "./attachments.ts";
import { ChatInputError } from "./errors.ts";
import {
  CHAT_OBJECT_TYPE,
  MESSAGE_FACT,
  QUESTION_END_FACT,
  QUESTION_FACT,
  NEW_AGENT_FACT,
  WAITING_EDIT_FACT,
  WAITING_END_FACT,
  WAITING_FACT,
  type AnsweredQuestion,
  type ClosedQuestion,
  type Chat,
  type ChatChoice,
  type ChatEvent,
  type ChatContext,
  type ChatMessage,
  type ChatMessageItem,
  type ChatMessageRole,
  type ChatMessageToolResult,
  type ChatMessageSender,
  type PendingQuestion,
  type QuestionOptions,
  type MemoryHint,
} from "./types.ts";

/** The metadata a chat object row holds. */
export interface ChatMeta {
  readonly agent: string;
  readonly model?: string | undefined;
  readonly folder: string;
  readonly access: AccessProfile;
  readonly sessionId?: string | undefined;
  /** What the chat's latest session was started with; absent for a chat from before it was kept. */
  readonly session?: SessionStart | undefined;
  /** What a person chose for this chat over its defaults; absent when nothing is chosen. */
  readonly chosen?: ChatChoice | undefined;
  /** The next message starts a new session. */
  readonly fresh?: boolean | undefined;
  /** An agent was chosen for the chat and has no session of it yet. */
  readonly switched?: boolean | undefined;
  /** A name the chat was given, such as the name of the Telegram topic it belongs to. */
  readonly title?: string | undefined;
  /** Where the chat was opened from: `app` for a topic a person made in an app; absent otherwise. */
  readonly origin?: string | undefined;
  /** When a person closed the chat (a bot's topic); absent while it is open. */
  readonly closedAt?: number | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** The agent and the skills a session was started with. */
export interface SessionStart {
  readonly agent: string;
  readonly skills: readonly string[];
  /** It was started where its agent cannot go on in a session, so it is never resumed. */
  readonly once?: boolean | undefined;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string") throw new ChatInputError(`${label} in the stored chat is not a string`);
  return value;
}

function nonEmpty(value: unknown, label: string): string {
  const found = text(value, label);
  if (found.length === 0) throw new ChatInputError(`${label} in the stored chat is empty`);
  return found;
}

function optionalModel(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  return nonEmpty(value, label);
}

function number(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ChatInputError(`${label} in the stored chat is not a number`);
  }
  return value;
}

function encodeAccess(access: AccessProfile): JsonObject {
  const raw: unknown = JSON.parse(JSON.stringify(access));
  if (!isRecord(raw)) throw new ChatInputError("a chat's access profile must be a JSON object");
  return raw as JsonObject;
}

function decodeAccess(value: unknown): AccessProfile {
  if (!isRecord(value)) throw new ChatInputError("access in the stored chat is not an object");
  return value as unknown as AccessProfile;
}

/** Encodes the fields of a chat object row. */
export function encodeChatMeta(meta: ChatMeta): JsonObject {
  const data: { [key: string]: JsonValue } = {
    agent: meta.agent,
    folder: meta.folder,
    access: encodeAccess(meta.access),
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
  if (meta.model !== undefined) data.model = meta.model;
  if (meta.sessionId !== undefined) data.sessionId = meta.sessionId;
  if (meta.chosen !== undefined && Object.keys(meta.chosen).length > 0) data.chosen = { ...meta.chosen } as JsonObject;
  if (meta.fresh === true) data.fresh = true;
  if (meta.switched === true) data.switched = true;
  if (meta.title !== undefined && meta.title.length > 0) data.title = meta.title;
  if (meta.origin !== undefined && meta.origin.length > 0) data.origin = meta.origin;
  if (meta.closedAt !== undefined) data.closedAt = meta.closedAt;
  if (meta.session !== undefined) {
    const { agent, skills, once } = meta.session;
    data.session = { agent, skills: [...skills], ...(once === true ? { once: true } : {}) };
  }
  return data;
}

function decodeSessionStart(value: unknown): SessionStart | undefined {
  if (!isRecord(value)) return undefined;
  const skills = value["skills"];
  if (typeof value["agent"] !== "string" || !Array.isArray(skills)) return undefined;
  return {
    agent: value["agent"],
    skills: skills.filter((item): item is string => typeof item === "string"),
    ...(value["once"] === true ? { once: true } : {}),
  };
}

function decodeChosen(value: unknown): ChatChoice | undefined {
  if (!isRecord(value)) return undefined;
  const { agent, model, effort, access } = value;
  const chosen: ChatChoice = {
    ...(typeof agent === "string" && agent.length > 0 ? { agent } : {}),
    ...(typeof model === "string" && model.length > 0 ? { model } : {}),
    ...(typeof effort === "string" && effort.length > 0 ? { effort } : {}),
    ...(isAccessLevel(access) ? { access } : {}),
  };
  return Object.keys(chosen).length === 0 ? undefined : chosen;
}

/** Reads the fields of a chat object row. */
export function decodeChatMeta(stored: StoredObject): ChatMeta {
  if (stored.type !== CHAT_OBJECT_TYPE) {
    throw new ChatInputError(`object "${stored.id}" is not a chat`);
  }
  const data = stored.data;
  const sessionId = typeof data.sessionId === "string" && data.sessionId.length > 0 ? data.sessionId : undefined;
  const model = optionalModel(data.model, "model");
  const session = decodeSessionStart(data.session);
  const chosen = decodeChosen(data.chosen);
  return {
    agent: nonEmpty(data.agent, "agent"),
    ...(model === undefined ? {} : { model }),
    folder: nonEmpty(data.folder, "folder"),
    access: decodeAccess(data.access),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(session === undefined ? {} : { session }),
    ...(chosen === undefined ? {} : { chosen }),
    ...(data.fresh === true ? { fresh: true } : {}),
    ...(data.switched === true ? { switched: true } : {}),
    ...(typeof data.title === "string" && data.title.length > 0 ? { title: data.title } : {}),
    ...(typeof data.origin === "string" && data.origin.length > 0 ? { origin: data.origin } : {}),
    ...(typeof data.closedAt === "number" ? { closedAt: data.closedAt } : {}),
    createdAt: number(data.createdAt, "createdAt"),
    updatedAt: number(data.updatedAt, "updatedAt"),
  };
}

function encodeSender(sender: ChatMessageSender): JsonObject {
  if (sender.type === "session") return { type: "session", id: sender.id };
  if (sender.type === "person" && sender.telegram !== undefined) {
    const { chat, from } = sender.telegram;
    return { type: "person", telegram: from === undefined ? { chat } : { chat, from } };
  }
  return { type: sender.type };
}

function decodeTelegram(value: unknown): { readonly chat: number; readonly from?: number } | undefined {
  if (!isRecord(value) || typeof value.chat !== "number") return undefined;
  return typeof value.from === "number" ? { chat: value.chat, from: value.from } : { chat: value.chat };
}

function encodeItem(item: ChatMessageItem): JsonObject {
  if (item.kind === "text" || item.kind === "thinking") {
    return { kind: item.kind, text: item.text };
  }
  return {
    kind: "tool",
    name: item.name,
    ...(item.summary === undefined ? {} : { summary: item.summary }),
    result: item.result,
    ...(item.error === undefined ? {} : { error: item.error }),
    ...(item.reason === undefined ? {} : { reason: item.reason }),
  };
}

/** Encodes a person or agent message for a `chat.message` fact. */
export function messageFactPayload(message: {
  readonly id: string;
  readonly role: ChatMessageRole;
  readonly text: string;
  readonly sender?: ChatMessageSender | undefined;
  readonly appended?: string | undefined;
  readonly appendedForAgent?: true | undefined;
  readonly attachments: ChatMessage["attachments"];
  readonly replyTo?: readonly string[] | undefined;
  readonly sessionId?: string | undefined;
  readonly failed?: boolean | undefined;
  readonly failureReason?: AgentEndReason | undefined;
  readonly failureMessage?: string | undefined;
  readonly retryable?: boolean | undefined;
  readonly newSession?: boolean | undefined;
  readonly newAgent?: boolean | undefined;
  readonly tookMs?: number | undefined;
  readonly tokens?: number | undefined;
  readonly context?: ChatContext | undefined;
  readonly items?: readonly ChatMessageItem[] | undefined;
  readonly itemsOmitted?: number | undefined;
  readonly saveMemory?: boolean | undefined;
  readonly compacted?: boolean | undefined;
  readonly memoryHint?: MemoryHint | undefined;
}): JsonObject {
  const data: { [key: string]: JsonValue } = {
    id: message.id,
    role: message.role,
    text: message.text,
    attachments: message.attachments.map((attachment) => ({
      path: attachment.path,
      name: attachment.name,
      type: attachment.type,
      size: attachment.size,
      ...(attachment.caption === undefined ? {} : { caption: attachment.caption }),
    })),
  };
  if (message.sender !== undefined) data.sender = encodeSender(message.sender);
  if (message.appended !== undefined) data.appended = message.appended;
  if (message.appendedForAgent === true) data.appendedForAgent = true;
  if (message.replyTo !== undefined) data.replyTo = [...message.replyTo];
  if (message.sessionId !== undefined) data.sessionId = message.sessionId;
  if (message.failed === true) data.failed = true;
  if (message.failureReason !== undefined) data.failureReason = message.failureReason;
  if (message.failureMessage !== undefined) data.failureMessage = message.failureMessage;
  if (message.retryable === true) data.retryable = true;
  if (message.newSession === true) data.newSession = true;
  if (message.newAgent === true) data.newAgent = true;
  if (message.tookMs !== undefined) data.tookMs = message.tookMs;
  if (message.tokens !== undefined) data.tokens = message.tokens;
  if (message.context !== undefined) data.context = { used: message.context.used, window: message.context.window };
  if (message.items !== undefined) data.items = message.items.map(encodeItem);
  if (message.itemsOmitted !== undefined) data.itemsOmitted = message.itemsOmitted;
  if (message.saveMemory === true) data.saveMemory = true;
  if (message.compacted === true) data.compacted = true;
  if (message.memoryHint !== undefined) data.memoryHint = message.memoryHint;
  return data;
}

function decodeItemResult(value: unknown): ChatMessageToolResult | undefined {
  // A stored message never has a running call: a call without an end is stored as ok or refused.
  return value === "ok" || value === "failed" || value === "refused" ? value : undefined;
}

function decodeItem(value: unknown): ChatMessageItem | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "text" || value.kind === "thinking") {
    return typeof value.text === "string" ? { kind: value.kind, text: value.text } : undefined;
  }
  if (value.kind !== "tool" || typeof value.name !== "string") return undefined;
  const result = decodeItemResult(value.result);
  if (result === undefined) return undefined;
  return {
    kind: "tool",
    name: value.name,
    ...(typeof value.summary === "string" ? { summary: value.summary } : {}),
    result,
    ...(typeof value.error === "string" ? { error: value.error } : {}),
    ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
  };
}

function decodeItems(value: unknown): readonly ChatMessageItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: ChatMessageItem[] = [];
  for (const raw of value) {
    const item = decodeItem(raw);
    if (item !== undefined) items.push(item);
  }
  return items;
}

function decodeSender(value: unknown): ChatMessageSender | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "person") {
    const telegram = decodeTelegram(value.telegram);
    return telegram === undefined ? { type: "person" } : { type: "person", telegram };
  }
  if (value.type === "server") return { type: value.type };
  if (value.type === "session" && typeof value.id === "string" && value.id.length > 0) {
    return { type: "session", id: value.id };
  }
  return undefined;
}

function decodeEndReason(value: unknown): AgentEndReason | undefined {
  if (value === "done" || value === "failed" || value === "cancelled" || value === "wall" || value === "stall") {
    return value;
  }
  return undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function decodeContext(value: unknown): ChatContext | undefined {
  if (!isRecord(value)) return undefined;
  const used = count(value.used);
  const window = count(value.window);
  return used === undefined || window === undefined || window === 0 ? undefined : { used, window };
}

function decodeMessage(fact: Fact, kind: string = MESSAGE_FACT): ChatMessage | undefined {
  if (fact.kind !== kind || !isRecord(fact.payload)) return undefined;
  const data = fact.payload;
  if (typeof data.id !== "string" || data.id.length === 0) return undefined;
  if (typeof data.text !== "string") return undefined;
  if (data.role !== "person" && data.role !== "agent" && data.role !== "note") return undefined;
  const replyTo =
    Array.isArray(data.replyTo) && data.replyTo.every((id): id is string => typeof id === "string")
      ? [...data.replyTo]
      : undefined;
  const sessionId = typeof data.sessionId === "string" && data.sessionId.length > 0 ? data.sessionId : undefined;
  const sender = decodeSender(data.sender);
  const appended = typeof data.appended === "string" && data.appended.length > 0 ? data.appended : undefined;
  const failureReason = decodeEndReason(data.failureReason);
  const failureMessage =
    typeof data.failureMessage === "string" && data.failureMessage.length > 0
      ? data.failureMessage
      : undefined;
  const tookMs = count(data.tookMs);
  const tokens = count(data.tokens);
  const context = decodeContext(data.context);
  const items = decodeItems(data.items);
  const itemsOmitted = count(data.itemsOmitted);
  return {
    id: data.id,
    role: data.role,
    text: data.text,
    attachments: decodeAttachments(data.attachments),
    ...(sender === undefined ? {} : { sender }),
    ...(appended === undefined ? {} : { appended }),
    ...(data.appendedForAgent === true ? { appendedForAgent: true as const } : {}),
    ...(replyTo === undefined ? {} : { replyTo }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(data.failed === true ? { failed: true } : {}),
    ...(failureReason === undefined ? {} : { failureReason }),
    ...(failureMessage === undefined ? {} : { failureMessage }),
    ...(data.retryable === true ? { retryable: true } : {}),
    ...(data.newSession === true ? { newSession: true } : {}),
    ...(data.newAgent === true ? { newAgent: true } : {}),
    ...(tookMs === undefined ? {} : { tookMs }),
    ...(tokens === undefined ? {} : { tokens }),
    ...(context === undefined ? {} : { context }),
    ...(items === undefined || items.length === 0 ? {} : { items }),
    ...(itemsOmitted === undefined || itemsOmitted === 0 ? {} : { itemsOmitted }),
    ...(data.saveMemory === true ? { saveMemory: true } : {}),
    ...(data.compacted === true ? { compacted: true } : {}),
    ...(data.memoryHint === 75 || data.memoryHint === 90 ? { memoryHint: data.memoryHint } : {}),
    time: fact.time,
    seq: fact.seq,
  };
}

/** Encodes the payload of a `chat.question` fact. */
export function questionFactPayload(question: AgentQuestion, options: QuestionOptions = {}, after?: string): JsonObject {
  const data: { [key: string]: JsonValue } = {
    id: question.id,
    prompt: question.prompt,
  };
  if (question.choices !== undefined) {
    data.choices = question.choices.map((choice) => ({
      label: choice.label,
      ...(choice.description === undefined ? {} : { description: choice.description }),
    }));
  }
  if (question.details !== undefined) {
    data.details = question.details.map((detail) => ({ label: detail.label, value: detail.value }));
  }
  if (question.multiple !== undefined) data.multiple = question.multiple;
  if (question.freeText !== undefined) data.freeText = question.freeText;
  if (options.localOnly === true) data.localOnly = true;
  if (after !== undefined) data.after = after;
  return data;
}

function decodeChoices(value: unknown): AgentQuestion["choices"] | undefined {
  if (!Array.isArray(value)) return undefined;
  const choices: { readonly label: string; readonly description?: string | undefined }[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.label !== "string") continue;
    choices.push({
      label: item.label,
      ...(typeof item.description === "string" ? { description: item.description } : {}),
    });
  }
  return choices;
}

function decodeDetails(value: unknown): AgentQuestion["details"] | undefined {
  if (!Array.isArray(value)) return undefined;
  const details: { readonly label: string; readonly value: string }[] = [];
  for (const item of value) {
    if (isRecord(item) && typeof item.label === "string" && typeof item.value === "string") {
      details.push({ label: item.label, value: item.value });
    }
  }
  return details;
}

function decodeQuestion(fact: Fact): PendingQuestion | undefined {
  if (fact.kind !== QUESTION_FACT || !isRecord(fact.payload)) return undefined;
  const data = fact.payload;
  if (typeof data.id !== "string" || data.id.length === 0) return undefined;
  if (typeof data.prompt !== "string") return undefined;
  const chatId = fact.object?.id;
  if (chatId === undefined) return undefined;
  const choices = decodeChoices(data.choices);
  const details = decodeDetails(data.details);
  return {
    id: data.id,
    chatId,
    prompt: data.prompt,
    ...(details === undefined ? {} : { details }),
    ...(choices === undefined ? {} : { choices }),
    ...(typeof data.multiple === "boolean" ? { multiple: data.multiple } : {}),
    ...(typeof data.freeText === "boolean" ? { freeText: data.freeText } : {}),
    ...(data.localOnly === true ? { localOnly: true as const } : {}),
    ...(typeof data.after === "string" ? { after: data.after } : {}),
    askedAt: fact.time,
    seq: fact.seq,
  };
}

/** Encodes the payload of a `chat.question-end` fact. */
export function questionEndFactPayload(
  questionId: string,
  reason: "answered" | "closed",
  answer?: AgentAnswer | undefined,
  relayedBy?: string | undefined,
): JsonObject {
  const data: { [key: string]: JsonValue } = { id: questionId, reason };
  if (relayedBy !== undefined) data.relayedBy = relayedBy;
  if (answer !== undefined) {
    data.answer = {
      ...(answer.choices === undefined ? {} : { choices: [...answer.choices] }),
      ...(answer.text === undefined ? {} : { text: answer.text }),
      ...(answer.skipped === true ? { skipped: true } : {}),
    };
  }
  return data;
}

function decodeAnswer(value: unknown): AgentAnswer | undefined {
  if (!isRecord(value)) return undefined;
  const choices =
    Array.isArray(value.choices) && value.choices.every((choice): choice is string => typeof choice === "string")
      ? [...value.choices]
      : undefined;
  const text = typeof value.text === "string" ? value.text : undefined;
  const skipped = value.skipped === true ? true : undefined;
  if (choices === undefined && text === undefined && skipped === undefined) return undefined;
  return {
    ...(choices === undefined ? {} : { choices }),
    ...(text === undefined ? {} : { text }),
    ...(skipped === undefined ? {} : { skipped }),
  };
}

/** What a scan of one chat's facts found. */
export interface ChatFactRead {
  readonly messages: readonly ChatMessage[];
  readonly pending: readonly PendingQuestion[];
  readonly answered: readonly AnsweredQuestion[];
  readonly closed: readonly ClosedQuestion[];
  readonly waiting: readonly ChatMessage[];
}

/** Reads messages and questions out of one chat's facts, oldest first. */
export function readChatFacts(facts: readonly Fact[]): ChatFactRead {
  const messages: ChatMessage[] = [];
  const questionFacts = new Map<string, PendingQuestion>();
  const openQuestions = new Map<string, PendingQuestion>();
  const answered: AnsweredQuestion[] = [];
  const closed: ClosedQuestion[] = [];
  const waiting = new Map<string, ChatMessage>();
  for (const fact of facts) {
    if (fact.kind === WAITING_FACT) {
      const message = decodeMessage(fact, WAITING_FACT);
      if (message !== undefined) waiting.set(message.id, message);
      continue;
    }
    if (fact.kind === WAITING_EDIT_FACT && isRecord(fact.payload)) {
      const held = typeof fact.payload.id === "string" ? waiting.get(fact.payload.id) : undefined;
      if (held !== undefined && typeof fact.payload.text === "string") {
        waiting.set(held.id, { ...held, text: fact.payload.text });
      }
      continue;
    }
    if (fact.kind === WAITING_END_FACT && isRecord(fact.payload)) {
      if (typeof fact.payload.id === "string") waiting.delete(fact.payload.id);
      continue;
    }
    if (fact.kind === MESSAGE_FACT) {
      const message = decodeMessage(fact);
      if (message !== undefined) messages.push(message);
      continue;
    }
    if (fact.kind === NEW_AGENT_FACT && isRecord(fact.payload)) {
      const id = fact.payload.id;
      const at = messages.findIndex((message) => message.id === id);
      const held = messages[at];
      if (held !== undefined) messages[at] = { ...held, newAgent: true };
      continue;
    }
    if (fact.kind === QUESTION_FACT) {
      const decoded = decodeQuestion(fact);
      if (decoded === undefined) continue;
      // Where it sits in the transcript: after the message stored before it.
      const question = decoded.after === undefined ? { ...decoded, after: messages.at(-1)?.id ?? "" } : decoded;
      questionFacts.set(question.id, question);
      openQuestions.delete(question.id);
      openQuestions.set(question.id, question);
      continue;
    }
    if (fact.kind === QUESTION_END_FACT && isRecord(fact.payload)) {
      const id = fact.payload.id;
      if (typeof id !== "string") continue;
      openQuestions.delete(id);
      const question = questionFacts.get(id);
      questionFacts.delete(id);
      if (question === undefined) continue;
      if (fact.payload.reason !== "answered") {
        closed.push({ ...question, closedAt: fact.time });
        continue;
      }
      const answer = decodeAnswer(fact.payload.answer);
      if (answer === undefined) continue;
      const relayedBy =
        typeof fact.payload.relayedBy === "string" && fact.payload.relayedBy.length > 0
          ? fact.payload.relayedBy
          : undefined;
      answered.push({
        ...question,
        answer,
        answeredAt: fact.time,
        ...(relayedBy === undefined ? {} : { relayedBy }),
      });
    }
  }
  return { messages, pending: [...openQuestions.values()], answered, closed, waiting: [...waiting.values()] };
}

/** The person messages no agent reply answers yet, oldest first. */
export function unansweredMessages(messages: readonly ChatMessage[]): readonly ChatMessage[] {
  const answered = new Set<string>();
  for (const message of messages) {
    if (message.role !== "agent" || message.replyTo === undefined) continue;
    for (const id of message.replyTo) answered.add(id);
  }
  return messages.filter((message) => message.role === "person" && !answered.has(message.id));
}

/**
 * Of the end of a chat's messages, the part that says which person messages are
 * unanswered; undefined when the end does not reach back far enough. A reply
 * names what it answers by id, and a message stored while it was written can
 * stand before it and still be unanswered. But a round takes every message that
 * is unanswered when it starts, so what stands before the oldest message the
 * last reply names is answered.
 */
export function sinceLastReply(messages: readonly ChatMessage[]): readonly ChatMessage[] | undefined {
  const reply = messages.findLast((message) => message.role === "agent" && message.replyTo !== undefined);
  const named = new Set(reply?.replyTo);
  let first: number | undefined;
  let found = 0;
  for (const [at, message] of messages.entries()) {
    if (!named.has(message.id)) continue;
    first ??= at;
    found += 1;
  }
  return first === undefined || found < named.size ? undefined : messages.slice(first);
}

/** Builds a chat from its object row and its facts. */
export function chatFromFacts(stored: StoredObject, facts: readonly Fact[]): Chat {
  const meta = decodeChatMeta(stored);
  const read = readChatFacts(facts);
  return {
    id: stored.id,
    agent: meta.agent,
    ...(meta.model === undefined ? {} : { model: meta.model }),
    folder: meta.folder,
    access: meta.access,
    ...(meta.sessionId === undefined ? {} : { sessionId: meta.sessionId }),
    ...(meta.chosen === undefined ? {} : { chosen: meta.chosen }),
    ...(meta.fresh === true ? { fresh: true } : {}),
    ...(meta.title === undefined ? {} : { title: meta.title }),
    ...(meta.origin === undefined ? {} : { origin: meta.origin }),
    ...(meta.closedAt === undefined ? {} : { closedAt: meta.closedAt }),
    messages: read.messages,
    pending: read.pending,
    answered: read.answered,
    closed: read.closed,
    waiting: read.waiting,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
}

/** Turns one new chat fact into a live event, or undefined for another fact. */
export function chatEventOfFact(fact: Fact): ChatEvent | undefined {
  if (fact.kind === WAITING_FACT) {
    const message = decodeMessage(fact, WAITING_FACT);
    return message === undefined ? undefined : { type: "waiting", seq: fact.seq, message };
  }
  if (fact.kind === WAITING_EDIT_FACT && isRecord(fact.payload)) {
    const { id, text: changed } = fact.payload;
    return typeof id === "string" && typeof changed === "string"
      ? { type: "waiting-edit", seq: fact.seq, messageId: id, text: changed }
      : undefined;
  }
  if (fact.kind === WAITING_END_FACT && isRecord(fact.payload)) {
    const { id, reason } = fact.payload;
    return typeof id === "string"
      ? { type: "waiting-end", seq: fact.seq, messageId: id, reason: reason === "sent" ? "sent" : "withdrawn" }
      : undefined;
  }
  if (fact.kind === MESSAGE_FACT || fact.kind === NEW_AGENT_FACT) {
    // A message marked later is told again: a client that has it takes the mark.
    const message = decodeMessage(fact, fact.kind);
    return message === undefined ? undefined : { type: "message", seq: fact.seq, message };
  }
  if (fact.kind === QUESTION_FACT) {
    const question = decodeQuestion(fact);
    return question === undefined ? undefined : { type: "question", seq: fact.seq, question };
  }
  if (fact.kind === QUESTION_END_FACT && isRecord(fact.payload)) {
    const id = fact.payload.id;
    if (typeof id !== "string" || id.length === 0) return undefined;
    const reason = fact.payload.reason === "answered" ? "answered" : "closed";
    const answer = decodeAnswer(fact.payload.answer);
    const relayedBy =
      typeof fact.payload.relayedBy === "string" && fact.payload.relayedBy.length > 0
        ? fact.payload.relayedBy
        : undefined;
    return {
      type: "question-end",
      seq: fact.seq,
      questionId: id,
      reason,
      ...(answer === undefined ? {} : { answer }),
      ...(relayedBy === undefined ? {} : { relayedBy }),
    };
  }
  return undefined;
}
