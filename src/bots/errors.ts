/** Errors the bots module reports to its callers. */

export class BotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class BotNotFoundError extends BotError {}

export class MemoryError extends BotError {}

export class ProposalError extends BotError {}
