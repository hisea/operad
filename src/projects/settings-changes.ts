/**
 * A change to a project's settings file waits as a record until the person
 * answers (ADR 0002 D9). Only the person's own answer applies it: the answer
 * is stored first (state `approved`), then the file is written whole in one
 * atomic step, then the record says `applied`. A file that is no longer the one
 * the change was worked out against is not written: the change is out of date.
 * After a restart an approved change is finished, and one nobody answered is
 * dropped, so a person is never asked about a file as it was before.
 *
 * A change a bot's own session proposed also owes that bot one message of how
 * it ended. That the message was sent is stored in the message's own write, so
 * a server killed at any point after the answer sends it once.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomicSync } from "../platform/atomic-write.ts";
import { isMissingFile } from "../platform/support.ts";
import type { Fact, JsonObject, NewFact, Store } from "../store/index.ts";
import { textHash } from "../tasks/settings-change.ts";

export const SETTINGS_CHANGE_OBJECT_TYPE = "settings-change";

/** The fact kind that indexes settings changes, so startup reads no other facts. */
const SETTINGS_CHANGE_FACT = "projects:settings-change";

/** The fact kind saying the bot that proposed a change was told how it ended. */
const SETTINGS_CHANGE_TOLD_FACT = "projects:settings-change-told";

/** The fact kind marking that settings changes stored before the index facts were backfilled. */
const SETTINGS_CHANGE_INDEXED_FACT = "projects:settings-change-indexed";

/** Where a change is: waiting for the person, answered, written, or not written and why. */
export type SettingsChangeState =
  | "pending"
  | "approved"
  | "applied"
  | "declined"
  | "out-of-date"
  | "expired";

/** One proposed change and what became of it. */
export interface SettingsChangeRecord {
  /** The id of the question that asks the person; one change, one question. */
  readonly id: string;
  readonly project: string;
  /** The chat the question was asked in. */
  readonly chat: string;
  /** The bot whose own session proposed it, to be told how it ends; no other session is told. */
  readonly bot?: string | undefined;
  readonly state: SettingsChangeState;
  /** The hash of the file's text the change was worked out against. */
  readonly beforeHash: string;
  /** The file's whole text after the change. */
  readonly after: string;
  readonly createdAt: number;
  readonly decidedAt?: number | undefined;
}

function decode(id: string, data: Readonly<Record<string, unknown>>): SettingsChangeRecord | undefined {
  const { project, chat, bot, state, beforeHash, after, createdAt, decidedAt } = data;
  if (
    typeof project !== "string" ||
    typeof chat !== "string" ||
    typeof beforeHash !== "string" ||
    typeof after !== "string" ||
    typeof createdAt !== "number" ||
    (state !== "pending" &&
      state !== "approved" &&
      state !== "applied" &&
      state !== "declined" &&
      state !== "out-of-date" &&
      state !== "expired")
  ) {
    return undefined;
  }
  return {
    id,
    project,
    chat,
    ...(typeof bot === "string" ? { bot } : {}),
    state,
    beforeHash,
    after,
    createdAt,
    ...(typeof decidedAt === "number" ? { decidedAt } : {}),
  };
}

function encode(record: SettingsChangeRecord): JsonObject {
  return {
    project: record.project,
    chat: record.chat,
    ...(record.bot === undefined ? {} : { bot: record.bot }),
    state: record.state,
    beforeHash: record.beforeHash,
    after: record.after,
    createdAt: record.createdAt,
    ...(record.decidedAt === undefined ? {} : { decidedAt: record.decidedAt }),
  };
}

function indexFact(id: string, state: SettingsChangeState, owes = false): NewFact {
  return {
    kind: SETTINGS_CHANGE_FACT,
    payload: { state, ...(owes ? { owes } : {}) },
    cause: `projects:settings-change-${state}`,
    object: { type: SETTINGS_CHANGE_OBJECT_TYPE, id },
  };
}

function appendIndexFact(store: Store, record: SettingsChangeRecord): void {
  store.append([indexFact(record.id, record.state)]);
}

/** Stores a change that waits for the person. */
export function recordSettingsChange(
  store: Store,
  input: Omit<SettingsChangeRecord, "state" | "decidedAt" | "createdAt">,
  clock: () => number = Date.now,
): SettingsChangeRecord {
  ensureSettingsChangeIndex(store);
  const record: SettingsChangeRecord = { ...input, state: "pending", createdAt: clock() };
  // One write: a change is never stored without its index fact.
  store.insert(SETTINGS_CHANGE_OBJECT_TYPE, record.id, encode(record), "projects:settings-change-proposed", [
    indexFact(record.id, record.state, record.bot !== undefined),
  ]);
  return record;
}

/** The fact that says a change's bot was told; stored with the message that tells it. */
export function settingsChangeTold(id: string): NewFact {
  return {
    kind: SETTINGS_CHANGE_TOLD_FACT,
    payload: {},
    cause: "projects:settings-change-told",
    object: { type: SETTINGS_CHANGE_OBJECT_TYPE, id },
  };
}

/** One change by its question id, or undefined. */
export function getSettingsChange(store: Store, id: string): SettingsChangeRecord | undefined {
  const stored = store.get(SETTINGS_CHANGE_OBJECT_TYPE, id);
  return stored === undefined ? undefined : decode(id, stored.data);
}

function isState(value: unknown): value is SettingsChangeState {
  return (
    value === "pending" ||
    value === "approved" ||
    value === "applied" ||
    value === "declined" ||
    value === "out-of-date" ||
    value === "expired"
  );
}

function indexedState(
  fact: Fact,
): { readonly id: string; readonly state: SettingsChangeState; readonly owes: boolean } | undefined {
  if (fact.object?.type !== SETTINGS_CHANGE_OBJECT_TYPE) return undefined;
  const payload = fact.payload;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return undefined;
  const state = payload["state"];
  return isState(state) ? { id: fact.object.id, state, owes: payload["owes"] === true } : undefined;
}

function readIndexedStates(store: Store): Map<string, SettingsChangeState> {
  const states = new Map<string, SettingsChangeState>();
  for (const fact of store.readSync({ kinds: [SETTINGS_CHANGE_FACT] })) {
    const indexed = indexedState(fact);
    if (indexed !== undefined) states.set(indexed.id, indexed.state);
  }
  return states;
}

/** Backfills index facts for settings changes stored before this index existed, once per store. */
function ensureSettingsChangeIndex(store: Store): void {
  if (store.readSync({ kinds: [SETTINGS_CHANGE_INDEXED_FACT] }).length > 0) return;
  const states = readIndexedStates(store);
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(SETTINGS_CHANGE_OBJECT_TYPE, {
      ...(cursor === undefined ? {} : { cursor }),
      limit: 500,
    });
    for (const object of page.objects) {
      const record = decode(object.id, object.data);
      if (record === undefined || states.get(record.id) === record.state) continue;
      appendIndexFact(store, record);
      states.set(record.id, record.state);
    }
    if (page.next === undefined) break;
    cursor = page.next;
  }
  store.append([
    {
      kind: SETTINGS_CHANGE_INDEXED_FACT,
      payload: { version: 1 },
      cause: "projects:settings-change-indexed",
    },
  ]);
}

function lastIndexedStates(store: Store): Map<string, SettingsChangeState> {
  ensureSettingsChangeIndex(store);
  return readIndexedStates(store);
}

function byId(left: SettingsChangeRecord, right: SettingsChangeRecord): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/** Every change in a state, oldest id first. */
export function listSettingsChanges(store: Store, state: SettingsChangeState): readonly SettingsChangeRecord[] {
  const found: SettingsChangeRecord[] = [];
  for (const [id, indexed] of lastIndexedStates(store)) {
    if (indexed !== state && indexed !== "pending" && indexed !== "approved") continue;
    const record = getSettingsChange(store, id);
    if (record?.state === state) found.push(record);
  }
  return found.sort(byId);
}

/** The change a question of a chat asks about, while it waits for the person. */
export function pendingSettingsChange(
  store: Store,
  chat: string,
  questionId: string,
): SettingsChangeRecord | undefined {
  const record = getSettingsChange(store, questionId);
  return record?.state === "pending" && record.chat === chat ? record : undefined;
}

function move(
  store: Store,
  id: string,
  from: SettingsChangeState,
  to: SettingsChangeState,
  clock: () => number,
  alongside: readonly NewFact[] = [],
): boolean {
  return store.update(
    SETTINGS_CHANGE_OBJECT_TYPE,
    id,
    (data) => (data["state"] === from ? { ...data, state: to, decidedAt: clock() } : undefined),
    `projects:settings-change-${to}`,
    [indexFact(id, to), ...alongside],
  );
}

/** What deciding a change did. */
export type SettingsChangeOutcome = "applied" | "declined" | "out-of-date";

/** What a decision may be given. */
export interface SettingsChangeDeps {
  readonly store: Store;
  /** The settings file of the change's project. */
  readonly file: (project: string) => string;
  readonly clock?: (() => number) | undefined;
  /** Runs after the answer is stored and before the file is written. A test kills the process here. */
  readonly beforeWrite?: (() => void) | undefined;
}

function currentText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return "";
    throw error;
  }
}

/** Writes an approved change when the file is still the one it was worked out against. */
function finish(deps: SettingsChangeDeps, record: SettingsChangeRecord): SettingsChangeOutcome {
  const clock = deps.clock ?? Date.now;
  const file = deps.file(record.project);
  const text = currentText(file);
  if (text === record.after) {
    move(deps.store, record.id, "approved", "applied", clock);
    return "applied";
  }
  if (textHash(text) !== record.beforeHash) {
    move(deps.store, record.id, "approved", "out-of-date", clock);
    return "out-of-date";
  }
  deps.beforeWrite?.();
  if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
  writeFileAtomicSync(file, record.after);
  move(deps.store, record.id, "approved", "applied", clock);
  return "applied";
}

/**
 * Stores the person's answer to a waiting change and writes nothing to the file.
 * `declined` is final; `approved` is stored before anything is written, so a
 * server killed after it still writes the change when it starts again.
 * The answer and the facts that record it in the chat are one write: a server
 * killed between the two never leaves an answer the chat does not show. False
 * when the change was no longer waiting, and nothing is written.
 */
export function answerSettingsChangeWith(
  deps: SettingsChangeDeps,
  record: SettingsChangeRecord,
  apply: boolean,
  alongside: readonly NewFact[],
): boolean {
  const clock = deps.clock ?? Date.now;
  return move(deps.store, record.id, "pending", apply ? "approved" : "declined", clock, alongside);
}

/** Writes an approved change, unless the file is no longer the one it was worked out against. */
export function finishSettingsChange(deps: SettingsChangeDeps, record: SettingsChangeRecord): SettingsChangeOutcome {
  return finish(deps, record);
}

/** One approved change finished after a restart, and the chat it was asked in. */
export interface RecoveredSettingsChange {
  readonly record: SettingsChangeRecord;
  readonly outcome: SettingsChangeOutcome;
}

/**
 * Run when the server starts. Finishes every approved change and drops every
 * change nobody answered: its question is closed with the restart.
 */
export function recoverSettingsChanges(deps: SettingsChangeDeps): readonly RecoveredSettingsChange[] {
  const clock = deps.clock ?? Date.now;
  const pending: SettingsChangeRecord[] = [];
  const approved: SettingsChangeRecord[] = [];
  for (const [id, indexed] of lastIndexedStates(deps.store)) {
    if (indexed !== "pending" && indexed !== "approved") continue;
    const record = getSettingsChange(deps.store, id);
    if (record?.state === "pending") pending.push(record);
    else if (record?.state === "approved") approved.push(record);
  }
  for (const record of pending.sort(byId)) {
    move(deps.store, record.id, "pending", "expired", clock);
  }
  return approved.sort(byId).map((record) => ({
    record,
    outcome: finish(deps, record),
  }));
}

/** Every change that ended and whose bot has not been told yet, oldest id first. */
export function untoldSettingsChanges(store: Store): readonly SettingsChangeRecord[] {
  const owing = new Set<string>();
  const states = new Map<string, SettingsChangeState>();
  for (const fact of store.readSync({ kinds: [SETTINGS_CHANGE_FACT, SETTINGS_CHANGE_TOLD_FACT] })) {
    if (fact.kind === SETTINGS_CHANGE_TOLD_FACT) {
      if (fact.object !== undefined) owing.delete(fact.object.id);
      continue;
    }
    const indexed = indexedState(fact);
    if (indexed === undefined) continue;
    states.set(indexed.id, indexed.state);
    if (indexed.owes) owing.add(indexed.id);
  }
  const found: SettingsChangeRecord[] = [];
  for (const id of owing) {
    const state = states.get(id);
    if (state !== "applied" && state !== "declined" && state !== "out-of-date") continue;
    const record = getSettingsChange(store, id);
    if (record !== undefined) found.push(record);
  }
  return found.sort(byId);
}
