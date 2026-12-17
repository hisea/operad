/** Errors the store reports to its callers. */

export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class StoreClosedError extends StoreError {
  constructor() {
    super("the store is closed");
  }
}

export class SchemaVersionError extends StoreError {}

export class InvalidPayloadError extends StoreError {}

export class AlreadyExistsError extends StoreError {
  readonly type: string;
  readonly id: string;

  constructor(type: string, id: string) {
    super(`object ${type}/${id} already exists`);
    this.type = type;
    this.id = id;
  }
}

export class SecretSerializationError extends StoreError {
  constructor() {
    super("a Secret cannot be serialised: store a reference to it, not the secret itself");
  }
}

export class SeqConflictError extends StoreError {
  readonly expectedSeq: number;
  readonly actualSeq: number;

  constructor(expectedSeq: number, actualSeq: number) {
    super(`the log is at sequence ${actualSeq}, not ${expectedSeq}`);
    this.expectedSeq = expectedSeq;
    this.actualSeq = actualSeq;
  }
}

export class WhereError extends StoreError {}

export class CursorError extends StoreError {}
