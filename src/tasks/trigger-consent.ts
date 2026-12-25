/**
 * The person's yes to a trigger's command. A command that comes with a
 * project's files would run by itself on the person's computer, so nothing
 * runs before the person agreed to exactly this command, for this project, its
 * folder and this trigger. Only the answer to the server's own question writes
 * it (`connection/trigger-questions.ts`).
 */

import { createHash } from "node:crypto";
import { isRecord } from "../platform/support.ts";
import type { JsonObject, NewFact, Store } from "../store/index.ts";

export const TRIGGER_CONSENT_TYPE = "trigger-consent";

/** A question that was asked, and the command it was about. */
export interface TriggerAsk {
  readonly question: string;
  readonly chat: string;
  readonly hash: string;
}

export interface TriggerConsent {
  /** The hashes of the commands the person said yes to. */
  readonly approved: readonly string[];
  /** The hash of the command the person last said no to. */
  readonly declined?: string | undefined;
  readonly asks: readonly TriggerAsk[];
}

/** Whether the person said yes or no to a command, or neither yet. */
export type TriggerAllowed = "yes" | "no" | "unanswered";

/** The most questions kept, so an older one of a changed command can still be answered. */
const KEPT_ASKS = 10;

export const triggerId = (project: string, trigger: string): string => `${project}/${trigger}`;

export function commandHash(projectPath: string, run: string): string {
  return createHash("sha256").update(JSON.stringify([projectPath, run])).digest("hex");
}

export function readConsent(store: Store, id: string): TriggerConsent {
  const data = store.get(TRIGGER_CONSENT_TYPE, id)?.data;
  const approved = Array.isArray(data?.["approved"]) ? data["approved"].filter((item) => typeof item === "string") : [];
  const asks: TriggerAsk[] = [];
  for (const item of Array.isArray(data?.["asks"]) ? data["asks"] : []) {
    if (!isRecord(item)) continue;
    const { question, chat, hash } = item;
    if (typeof question === "string" && typeof chat === "string" && typeof hash === "string") asks.push({ question, chat, hash });
  }
  const declined = data?.["declined"];
  return { approved, asks, ...(typeof declined === "string" ? { declined } : {}) };
}

export function allowed(consent: TriggerConsent, hash: string): TriggerAllowed {
  if (consent.approved.includes(hash)) return "yes";
  return consent.declined === hash ? "no" : "unanswered";
}

function encode(consent: TriggerConsent): JsonObject {
  return {
    approved: [...consent.approved],
    asks: consent.asks.map((ask) => ({ question: ask.question, chat: ask.chat, hash: ask.hash })),
    ...(consent.declined === undefined ? {} : { declined: consent.declined }),
  };
}

/** Notes a question before it is asked. */
export function recordAsk(store: Store, id: string, ask: TriggerAsk): void {
  const consent = readConsent(store, id);
  store.put(TRIGGER_CONSENT_TYPE, id, encode({ ...consent, asks: [...consent.asks, ask].slice(-KEPT_ASKS) }), "trigger:asked");
}

/** The trigger a question was about, or undefined when it is no trigger's question. */
export function askedBy(store: Store, chat: string, question: string): string | undefined {
  let cursor: string | undefined;
  do {
    const page = store.list(TRIGGER_CONSENT_TYPE, { limit: 1000, ...(cursor === undefined ? {} : { cursor }) });
    for (const object of page.objects) {
      if (readConsent(store, object.id).asks.some((ask) => ask.question === question && ask.chat === chat)) return object.id;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return undefined;
}

/** Stores the person's answer, with `end`, the fact that records the question as answered, in one write. */
export function recordAnswer(store: Store, id: string, question: string, yes: boolean, end: NewFact): boolean {
  return store.update(
    TRIGGER_CONSENT_TYPE,
    id,
    () => {
      const consent = readConsent(store, id);
      const ask = consent.asks.find((item) => item.question === question);
      if (ask === undefined) return undefined;
      const asks = consent.asks.filter((item) => item !== ask);
      if (!yes) return encode({ approved: consent.approved, asks, declined: ask.hash });
      return encode({
        approved: [...consent.approved, ask.hash],
        asks,
        declined: consent.declined === ask.hash ? undefined : consent.declined,
      });
    },
    "trigger:answered",
    [end],
  );
}
