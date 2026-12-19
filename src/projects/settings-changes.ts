/**
 * A change to a project's settings file waits as a record until the person
 * answers (ADR 0002 D9). Only the person's own answer applies it: the answer
 * is stored first (state `approved`), then the file is written whole in one
 * atomic step, then the record says `applied`. A file that is no longer the one
 * the change was worked out against is not written: the change is out of date.
 * After a restart an approved change is finished, and one nobody answered is
 * dropped, so a person is never asked about a file as it was before.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomicSync } from "../platform/atomic-write.ts";
import { isMissingFile } from "../platform/support.ts";
import type { JsonObject, Store } from "../store/index.ts";
import { textHash } from "../tasks/settings-change.ts";

export const SETTINGS_CHANGE_OBJECT_TYPE = "settings-change";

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
  readonly state: SettingsChangeState;
  /** The hash of the file's text the change was worked out against. */
  readonly beforeHash: string;
  /** The file's whole text after the change. */
  readonly after: string;
  readonly createdAt: number;
  readonly decidedAt?: number | undefined;
}

function decode(id: string, data: Readonly<Record<string, unknown>>): SettingsChangeRecord | undefined {
  const { project, chat, state, beforeHash, after, createdAt, decidedAt } = data;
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
    state: record.state,
    beforeHash: record.beforeHash,
    after: record.after,
    createdAt: record.createdAt,
    ...(record.decidedAt === undefined ? {} : { decidedAt: record.decidedAt }),
  };
}

/** Stores a change that waits for the person. */
export function recordSettingsChange(
  store: Store,
  input: Omit<SettingsChangeRecord, "state" | "decidedAt" | "createdAt">,
  clock: () => number = Date.now,
): SettingsChangeRecord {
  const record: SettingsChangeRecord = { ...input, state: "pending", createdAt: clock() };
  store.insert(SETTINGS_CHANGE_OBJECT_TYPE, record.id, encode(record), "projects:settings-change-proposed");
  return record;
}

/** One change by its question id, or undefined. */
export function getSettingsChange(store: Store, id: string): SettingsChangeRecord | undefined {
  const stored = store.get(SETTINGS_CHANGE_OBJECT_TYPE, id);
  return stored === undefined ? undefined : decode(id, stored.data);
}

/** Every change in a state, oldest id first. */
export function listSettingsChanges(store: Store, state: SettingsChangeState): readonly SettingsChangeRecord[] {
  const found: SettingsChangeRecord[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(SETTINGS_CHANGE_OBJECT_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 500 });
    for (const object of page.objects) {
      const record = decode(object.id, object.data);
      if (record?.state === state) found.push(record);
    }
    if (page.next === undefined) return found;
    cursor = page.next;
  }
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
): boolean {
  return store.update(
    SETTINGS_CHANGE_OBJECT_TYPE,
    id,
    (data) => (data["state"] === from ? { ...data, state: to, decidedAt: clock() } : undefined),
    `projects:settings-change-${to}`,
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
 * Stores the person's answer to a waiting change and writes nothing. `declined`
 * is final; `approved` is stored before anything is written, so a server killed
 * after it still writes the change when it starts again.
 */
export function answerSettingsChange(
  deps: SettingsChangeDeps,
  record: SettingsChangeRecord,
  apply: boolean,
): "approved" | "declined" {
  const clock = deps.clock ?? Date.now;
  const to = apply ? "approved" : "declined";
  return move(deps.store, record.id, "pending", to, clock) ? to : "declined";
}

/** Writes an approved change, unless the file is no longer the one it was worked out against. */
export function finishSettingsChange(deps: SettingsChangeDeps, record: SettingsChangeRecord): SettingsChangeOutcome {
  return finish(deps, record);
}

/** The answer and the write in one step. */
export function decideSettingsChange(
  deps: SettingsChangeDeps,
  record: SettingsChangeRecord,
  apply: boolean,
): SettingsChangeOutcome {
  return answerSettingsChange(deps, record, apply) === "declined" ? "declined" : finish(deps, record);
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
  for (const record of listSettingsChanges(deps.store, "pending")) {
    move(deps.store, record.id, "pending", "expired", clock);
  }
  return listSettingsChanges(deps.store, "approved").map((record) => ({
    record,
    outcome: finish(deps, record),
  }));
}
