// What of a chat fact is masked: only the texts that came from outside, by the fields each kind of fact has them in.
// Keys, ids, enums, numbers, times and every other field are the module's own and are never touched, so a secret that
// equals one of those words ("reason", "answered", "text") cannot change what a fact means.

import type { JsonObject, JsonValue, NewFact } from "../store/index.ts";
import { MESSAGE_FACT, NEW_AGENT_FACT, QUESTION_END_FACT, QUESTION_FACT, WAITING_EDIT_FACT, WAITING_FACT } from "./types.ts";

type Text = (text: string) => string;

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The object with the listed string fields masked. */
function texts(object: JsonObject, keys: readonly string[], mask: Text): JsonObject {
  const next: { [key: string]: JsonValue } = { ...object };
  for (const key of keys) {
    const value = object[key];
    if (typeof value === "string") next[key] = mask(value);
  }
  return next;
}

/** A list of objects with `change` applied to each object in it; anything else is left as it is. */
function each(value: JsonValue | undefined, change: (item: JsonObject) => JsonObject): JsonValue | undefined {
  return Array.isArray(value) ? value.map((item) => (isObject(item) ? change(item) : item)) : value;
}

function withField(object: JsonObject, key: string, value: JsonValue | undefined): JsonObject {
  return value === undefined ? object : { ...object, [key]: value };
}

function messagePayload(payload: JsonObject, mask: Text): JsonObject {
  let next = texts(payload, ["text", "appended", "failureMessage"], mask);
  next = withField(next, "attachments", each(payload["attachments"], (item) => texts(item, ["caption"], mask)));
  next = withField(next, "items", each(payload["items"], (item) => texts(item, ["text", "summary", "error", "reason"], mask)));
  return next;
}

function questionPayload(payload: JsonObject, mask: Text): JsonObject {
  let next = texts(payload, ["prompt"], mask);
  next = withField(next, "choices", each(payload["choices"], (item) => texts(item, ["label", "description"], mask)));
  next = withField(next, "details", each(payload["details"], (item) => texts(item, ["label", "value"], mask)));
  return next;
}

function answerPayload(payload: JsonObject, mask: Text): JsonObject {
  const answer = payload["answer"];
  if (!isObject(answer)) return payload;
  const choices = answer["choices"];
  const masked = texts(answer, ["text"], mask);
  return {
    ...payload,
    answer: Array.isArray(choices) ? { ...masked, choices: choices.map((item) => (typeof item === "string" ? mask(item) : item)) } : masked,
  };
}

/** The fact with the texts that came from outside masked; any other kind of fact is returned as it is. */
export function maskedFactPayload(fact: NewFact, mask: Text): NewFact {
  const payload = fact.payload;
  if (!isObject(payload)) return fact;
  switch (fact.kind) {
    case MESSAGE_FACT:
    case NEW_AGENT_FACT:
    case WAITING_FACT:
      return { ...fact, payload: messagePayload(payload, mask) };
    case WAITING_EDIT_FACT:
      return { ...fact, payload: texts(payload, ["text"], mask) };
    case QUESTION_FACT:
      return { ...fact, payload: questionPayload(payload, mask) };
    case QUESTION_END_FACT:
      return { ...fact, payload: answerPayload(payload, mask) };
    default:
      return fact;
  }
}
