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

/** The settings a form fills in, by the name each has in a request. */
export type BotField = "name" | "agent" | "model" | "effort" | "folder" | "access" | "skillPaths" | "mcpServers";

/** A refusal a person reads; `field` is the one setting it is about, so a form can show it there. */
export class BotFieldError extends BotError {
  constructor(
    readonly field: BotField | undefined,
    message: string,
  ) {
    super(message);
  }
}
