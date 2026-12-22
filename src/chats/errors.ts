/** Errors the chats module reports to its callers. */

import type { AgentEndReason } from "../agents/index.ts";

export class ChatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ChatNotFoundError extends ChatError {
  readonly chatId: string;

  constructor(chatId: string) {
    super(`there is no chat "${chatId}"`);
    this.chatId = chatId;
  }
}

export class ChatInputError extends ChatError {}

/** A message of the person for a chat whose chosen agent is gone: nothing is stored, and the chat does not switch by itself. */
export class MissingAgentError extends ChatError {
  readonly agent: string;

  constructor(agent: string) {
    super(`this server does not run an agent named "${agent}"`);
    this.agent = agent;
  }
}

export class UnknownAgentError extends ChatError {
  readonly agent: string;

  constructor(agent: string) {
    super(`there is no agent "${agent}"`);
    this.agent = agent;
  }
}

export class ChatAttachmentError extends ChatError {}

/** A file or a set of files is larger than the chat takes; a client reads it as "too large". */
export class ChatUploadLimitError extends ChatError {}

export class ChatReplyFailedError extends ChatError {
  readonly reason: AgentEndReason;
  readonly text: string;
  readonly detail: string | undefined;

  constructor(reason: AgentEndReason, text: string, detail?: string | undefined) {
    super(
      `the agent reply failed (${reason})` +
        (text.length === 0 ? "" : `: ${text}`) +
        (detail === undefined || detail.length === 0 ? "" : ` (${detail})`),
    );
    this.reason = reason;
    this.text = text;
    this.detail = detail;
  }
}
