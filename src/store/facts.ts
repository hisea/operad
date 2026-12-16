/** Validation shared by the log and object sides of the store. */

import { InvalidPayloadError } from "./errors.ts";
import { assertJsonValue } from "./json-value.ts";
import type { FactCause, NewFact, ObjectRef } from "./types.ts";
import { isRecord } from "../platform/support.ts";

export function assertName(value: string, label: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new InvalidPayloadError(`${label} must be a non-empty string`);
  }
}

export function assertCause(cause: FactCause): void {
  if (typeof cause === "number") {
    if (!Number.isInteger(cause) || cause < 1) {
      throw new InvalidPayloadError("a numeric fact cause must be a positive sequence number");
    }
  } else if (typeof cause !== "string" || cause.length === 0) {
    throw new InvalidPayloadError("a fact cause must be a sequence number or a non-empty string");
  }
}

export function assertPosition(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new InvalidPayloadError(`${label} must be a non-negative integer`);
  }
}

export function assertObjectRef(ref: ObjectRef, label = "object"): void {
  if (!isRecord(ref)) {
    throw new InvalidPayloadError(`${label} must be an object with type and id`);
  }
  assertName(ref.type, `${label} type`);
  assertName(ref.id, `${label} id`);
}

export function validateNewFact(fact: NewFact): void {
  if (!isRecord(fact)) {
    throw new InvalidPayloadError("a fact must be an object");
  }
  assertName(fact.kind, "fact kind");
  assertCause(fact.cause);
  assertJsonValue(fact.payload, "fact payload");
  if (fact.object !== undefined) assertObjectRef(fact.object, "fact object");
}

export function assertJsonObject(value: unknown, label: string): void {
  assertJsonValue(value, label);
  if (!isRecord(value) || Array.isArray(value)) {
    throw new InvalidPayloadError(`${label} must be a JSON object`);
  }
}
