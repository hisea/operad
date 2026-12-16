/** Errors the chats module reports to its callers. */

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

export class UnknownAgentError extends ChatError {
  readonly agent: string;

  constructor(agent: string) {
    super(`there is no agent "${agent}"`);
    this.agent = agent;
  }
}

export class ChatAttachmentError extends ChatError {}
