/**
 * Changes to a bot's memory and skills go only through a proposal the person
 * accepts (ADR 0001 D6, ADR 0002 D12). A proposal is a store object in state
 * `pending`; proposing writes nothing on disk. Approving applies its file
 * changes atomically and records `applied`; rejecting only records `rejected`.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { writeFileAtomicSync } from "../platform/atomic-write.ts";
import { isRecord } from "../platform/support.ts";
import type { JsonObject, JsonValue, NewFact, Store } from "../store/index.ts";
import type { OpenTaskInput, Task, Tasks } from "../tasks/types.ts";
import { BotError, ProposalError } from "./errors.ts";
import { getBot, listBots, validateBotName, type Bot } from "./bots.ts";
import { memoryDirectory, safeChildPath, skillsDirectory } from "./memory.ts";
import { backUpMemoryFile, keepMemorySafe, localDate, withMemoryLock } from "./memory-backups.ts";
import { dreamingRefusal, readDreamingState } from "./dreaming.ts";
import { recordRejectedChange, rejectedRecently, REJECTED_KEPT_MS } from "./review.ts";

/** The store object type of a bot proposal. */
export const PROPOSAL_OBJECT_TYPE = "bot-proposal";

/** What a proposal changes. */
export type ProposalKind = "memory" | "skill";

/**
 * Where a proposal is in its life: `approved` is the person's answer stored
 * before the files are written; `out-of-date` is an answered proposal whose
 * files changed after it was made, so nothing was written; `expired` is one
 * nobody answered before the server started again.
 */
export type ProposalState = "pending" | "approved" | "applied" | "rejected" | "out-of-date" | "expired";

const PROPOSAL_STATES: readonly string[] = ["pending", "approved", "applied", "rejected", "out-of-date", "expired"];

function isProposalState(value: unknown): value is ProposalState {
  return typeof value === "string" && PROPOSAL_STATES.includes(value);
}

/** One file a proposal adds, changes or removes. */
export interface ProposedFileChange {
  /** The path relative to the memory directory or the skill directory. */
  readonly path: string;
  /** The before text, or null when the file did not exist. */
  readonly before: string | null;
  /** The after text, or null when the proposal removes the file. */
  readonly after: string | null;
}

/** One proposal waiting for a person, or what became of it. */
export interface BotProposal {
  readonly id: string;
  readonly bot: string;
  readonly kind: ProposalKind;
  readonly title: string;
  readonly state: ProposalState;
  /** For a skill proposal, the skill name. */
  readonly skill?: string | undefined;
  readonly changes: readonly ProposedFileChange[];
  readonly createdAt: number;
  readonly decidedAt?: number | undefined;
  /** The chat whose agent made the proposal, when there is one. */
  readonly chat?: string | undefined;
  /** True when a review of the bot made it. */
  readonly review?: boolean | undefined;
  /** Dreaming of the bot makes it: at most five in a run, of the main memory and the topics only. */
  readonly dreaming?: boolean | undefined;
}

/** A memory file to write or remove: `content: null` removes it. */
export interface MemoryChangeInput {
  /** A path inside `memory/`, such as `topics/tea.md`. */
  readonly path: string;
  /** The new text, or null to remove the file. */
  readonly content: string | null;
}

export interface ProposeOptions {
  /** The clock the proposal's time comes from. Defaults to `Date.now`. */
  readonly clock?: (() => number) | undefined;
  /** The chat whose agent made the proposal, when there is one. */
  readonly chat?: string | undefined;
  /** The home, where a memory file is backed up before an accepted proposal replaces or removes it. */
  readonly home?: string | undefined;
  /** A review of the bot makes the proposal. */
  readonly review?: boolean | undefined;
  /** Dreaming of the bot makes it: at most five in a run, of the main memory and the topics only. */
  readonly dreaming?: boolean | undefined;
  /** Told of the memory files put back from a copy before an accepted proposal wrote. */
  readonly repaired?: ((bot: string, paths: readonly string[]) => void) | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

function readIfFile(path: string): string | null {
  if (!existsSync(path)) return null;
  let info;
  try {
    info = statSync(path);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  return readFileSync(path, "utf8");
}

function decodeChanges(value: unknown): readonly ProposedFileChange[] {
  if (!Array.isArray(value)) return [];
  const changes: ProposedFileChange[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const path = item["path"];
    if (typeof path !== "string") continue;
    const before = typeof item["before"] === "string" ? item["before"] : null;
    const after = typeof item["after"] === "string" ? item["after"] : null;
    changes.push({ path, before, after });
  }
  return changes;
}

function decodeProposal(id: string, data: Readonly<Record<string, unknown>>): BotProposal {
  const bot = data["bot"];
  const kind = data["kind"];
  const title = data["title"];
  const state = data["state"];
  if (
    typeof bot !== "string" ||
    (kind !== "memory" && kind !== "skill") ||
    typeof title !== "string" ||
    !isProposalState(state)
  ) {
    throw new ProposalError(`proposal ${id} has an unusable shape`);
  }
  const skill = typeof data["skill"] === "string" ? data["skill"] : undefined;
  const createdAt = typeof data["createdAt"] === "number" ? data["createdAt"] : 0;
  const decidedAt = typeof data["decidedAt"] === "number" ? data["decidedAt"] : undefined;
  const chat = typeof data["chat"] === "string" ? data["chat"] : undefined;
  const review = data["review"] === true;
  const dreaming = data["dreaming"] === true;
  return {
    id,
    bot,
    kind,
    title,
    state,
    ...(skill === undefined ? {} : { skill }),
    changes: decodeChanges(data["changes"]),
    createdAt,
    ...(decidedAt === undefined ? {} : { decidedAt }),
    ...(chat === undefined ? {} : { chat }),
    ...(review ? { review } : {}),
    ...(dreaming ? { dreaming } : {}),
  };
}

function encodeProposal(proposal: BotProposal): JsonObject {
  const data: { [key: string]: JsonValue } = {
    id: proposal.id,
    bot: proposal.bot,
    kind: proposal.kind,
    title: proposal.title,
    state: proposal.state,
    changes: proposal.changes.map((change) => ({
      path: change.path,
      before: change.before,
      after: change.after,
    })),
    createdAt: proposal.createdAt,
    ...(proposal.decidedAt === undefined ? {} : { decidedAt: proposal.decidedAt }),
    ...(proposal.skill === undefined ? {} : { skill: proposal.skill }),
    ...(proposal.chat === undefined ? {} : { chat: proposal.chat }),
    ...(proposal.review === true ? { review: true } : {}),
    ...(proposal.dreaming === true ? { dreaming: true } : {}),
  };
  return data;
}

function relativeToRoot(root: string, full: string): string {
  return relative(root, full).split(sep).join("/");
}

function memoryInputTarget(bot: Bot, path: string): { readonly full: string; readonly relative: string } {
  const root = memoryDirectory(bot.ownFolder);
  const normalized = relativeToRoot(root, safeChildPath(root, path, bot.ownFolder));
  const withoutPrefix = normalized.startsWith("memory/") ? normalized.slice("memory/".length) : normalized;
  const full = safeChildPath(root, withoutPrefix, bot.ownFolder);
  return { full, relative: relativeToRoot(root, full) };
}

function memoryStoredTarget(bot: Bot, path: string): { readonly full: string; readonly relative: string } {
  const root = memoryDirectory(bot.ownFolder);
  const full = safeChildPath(root, path, bot.ownFolder);
  return { full, relative: relativeToRoot(root, full) };
}

function skillTarget(bot: Bot, skill: string, path: string): { readonly full: string; readonly relative: string } {
  validateBotName(skill);
  if (typeof path !== "string" || path.length === 0) {
    throw new ProposalError("a skill file needs a path");
  }
  const root = join(skillsDirectory(bot.ownFolder), skill);
  const full = safeChildPath(root, path, bot.ownFolder);
  return { full, relative: relativeToRoot(root, full) };
}

function normalizeMemoryChanges(
  bot: Bot,
  input: readonly MemoryChangeInput[],
): { readonly target: (path: string) => { readonly full: string; readonly relative: string }; readonly changes: readonly ProposedFileChange[] } {
  if (!Array.isArray(input) || input.length === 0) {
    throw new ProposalError("a memory proposal needs at least one file change");
  }
  const changes: ProposedFileChange[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (!isRecord(item) || typeof item.path !== "string") {
      throw new ProposalError("a memory change needs a path and content");
    }
    if (item.content !== null && typeof item.content !== "string") {
      throw new ProposalError("a memory change content must be text or null");
    }
    const { full, relative } = memoryInputTarget(bot, item.path);
    if (seen.has(relative)) {
      throw new ProposalError(`memory path "${item.path}" appears twice in one proposal`);
    }
    seen.add(relative);
    const before = readIfFile(full);
    if (before === null && item.content === null) {
      throw new ProposalError(`memory path "${item.path}" does not exist, so it cannot be removed`);
    }
    changes.push({ path: relative, before, after: item.content });
  }
  return { target: (path) => memoryInputTarget(bot, path), changes };
}

function normalizeSkillChanges(
  bot: Bot,
  skill: string,
  files: Readonly<Record<string, string | null>>,
): readonly ProposedFileChange[] {
  validateBotName(skill);
  if (!isRecord(files)) throw new ProposalError("a skill proposal needs a map of files");
  const entries = Object.entries(files);
  if (entries.length === 0) throw new ProposalError("a skill proposal needs at least one file");
  const changes: ProposedFileChange[] = [];
  const seen = new Set<string>();
  let hasSkillMd = false;
  for (const [path, content] of entries) {
    if (content !== null && typeof content !== "string") {
      throw new ProposalError(`skill file "${path}" must be text or null`);
    }
    const { full, relative } = skillTarget(bot, skill, path);
    if (seen.has(relative)) {
      throw new ProposalError(`skill path "${path}" appears twice in one proposal`);
    }
    seen.add(relative);
    const before = readIfFile(full);
    if (before === null && content === null) {
      throw new ProposalError(`skill file "${path}" does not exist, so it cannot be removed`);
    }
    if (relative === "SKILL.md" && content !== null) {
      hasSkillMd = true;
      if (content.trim().length === 0) throw new ProposalError("SKILL.md must not be empty");
    }
    changes.push({ path: relative, before, after: content });
  }
  if (!hasSkillMd) {
    throw new ProposalError("a skill proposal needs a SKILL.md with its text");
  }
  return changes;
}

function storeProposal(
  store: Store,
  bot: string,
  kind: ProposalKind,
  title: string,
  changes: readonly ProposedFileChange[],
  options: ProposeOptions,
  skill?: string,
): BotProposal {
  const id = `p-${randomUUID()}`;
  const proposal: BotProposal = {
    id,
    bot,
    kind,
    title,
    state: "pending",
    ...(skill === undefined ? {} : { skill }),
    changes,
    createdAt: (options.clock ?? Date.now)(),
    ...(options.chat === undefined ? {} : { chat: options.chat }),
    ...(options.review === true ? { review: true } : {}),
    ...(options.dreaming === true ? { dreaming: true } : {}),
  };
  store.put(PROPOSAL_OBJECT_TYPE, id, encodeProposal(proposal), `bot.proposal:${id}`);
  return proposal;
}

/** Proposes writing or removing memory files; nothing on disk changes until approval. */
export function proposeMemoryChange(
  store: Store,
  botId: string,
  changes: readonly MemoryChangeInput[],
  options: ProposeOptions = {},
): BotProposal {
  const bot = getBot(store, botId);
  const normalized = normalizeMemoryChanges(bot, changes);
  if (options.dreaming === true) {
    const since = readDreamingState(store, botId).startedAt ?? 0;
    const made = listProposals(store, { bot: botId, kind: "memory" }).filter((proposal) => proposal.dreaming === true && proposal.createdAt >= since);
    const refusal = dreamingRefusal(made, normalized.changes.map((change) => change.path));
    if (refusal !== undefined) throw new ProposalError(refusal);
  }
  const rejectedAt = rejectedRecently(store, botId, normalized.changes, (options.clock ?? Date.now)());
  if (rejectedAt !== undefined) {
    throw new ProposalError(
      `the person rejected this change on ${localDate(rejectedAt)}: do not propose it again before ${localDate(rejectedAt + REJECTED_KEPT_MS)}`,
    );
  }
  const title =
    normalized.changes.length === 1
      ? `Change memory file ${normalized.changes[0]?.path ?? ""}`
      : `Change ${normalized.changes.length} memory files`;
  return storeProposal(store, botId, "memory", title, normalized.changes, options);
}

/** Proposes a new or changed skill; nothing on disk changes until approval. */
export function proposeSkillChange(
  store: Store,
  botId: string,
  skill: string,
  files: Readonly<Record<string, string | null>>,
  options: ProposeOptions = {},
): BotProposal {
  const bot = getBot(store, botId);
  const changes = normalizeSkillChanges(bot, skill, files);
  return storeProposal(store, botId, "skill", `Change skill ${skill}`, changes, options, skill);
}

/** Reads one proposal, refusing when it is missing or malformed. */
export function getProposal(store: Store, id: string): BotProposal {
  const stored = store.get(PROPOSAL_OBJECT_TYPE, id);
  if (stored === undefined) throw new ProposalError(`there is no proposal "${id}"`);
  return decodeProposal(stored.id, stored.data);
}

/** Lists proposals, optionally only one bot's, one kind's or pending ones. */
export interface ProposalFilter {
  readonly bot?: string | undefined;
  readonly kind?: ProposalKind | undefined;
  readonly state?: ProposalState | undefined;
}

export function listProposals(store: Store, filter: ProposalFilter = {}): readonly BotProposal[] {
  const found: BotProposal[] = [];
  let cursor: string | undefined;
  do {
    const page = store.list(PROPOSAL_OBJECT_TYPE, {
      ...(cursor === undefined ? {} : { cursor }),
      limit: 1000,
    });
    for (const object of page.objects) {
      const proposal = decodeProposal(object.id, object.data);
      if (filter.bot !== undefined && proposal.bot !== filter.bot) continue;
      if (filter.kind !== undefined && proposal.kind !== filter.kind) continue;
      if (filter.state !== undefined && proposal.state !== filter.state) continue;
      found.push(proposal);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return found.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
}

/** The pending proposals for one bot, oldest first. */
export function pendingProposals(store: Store, botId?: string): readonly BotProposal[] {
  return listProposals(store, {
    ...(botId === undefined ? {} : { bot: botId }),
    state: "pending",
  });
}

function targetPath(bot: Bot, kind: ProposalKind, skill: string | undefined, path: string): string {
  if (kind === "memory") return memoryStoredTarget(bot, path).full;
  if (skill === undefined) throw new ProposalError("a skill proposal has no skill name");
  return skillTarget(bot, skill, path).full;
}

/** Applies one file change: null removes the file, text is written atomically. */
function applyChange(full: string, after: string | null): void {
  if (after === null) {
    if (existsSync(full)) rmSync(full, { force: true });
    return;
  }
  mkdirSync(dirname(full), { recursive: true });
  writeFileAtomicSync(full, after);
}

/** The files of a proposal are not as they were when it was made: nothing is written. */
export class StaleProposalError extends ProposalError {}

/**
 * Writes the files of a proposal. Every path is resolved and every file read
 * before any file is written, so an unsafe or stale proposal writes nothing,
 * and changes the person never reviewed are neither overwritten nor deleted.
 * A file that already holds the proposal's after text counts as applied, so a
 * half-applied approval can be completed.
 */
function writeProposalFiles(store: Store, proposal: BotProposal, options: ProposeOptions = {}): void {
  const bot = getBot(store, proposal.bot);
  const home = options.home;
  if (proposal.kind === "memory" && home !== undefined) {
    withMemoryLock(home, bot.id, () => {
      const clock = options.clock === undefined ? {} : { clock: options.clock };
      const repaired = keepMemorySafe(home, bot, options.log ?? (() => undefined), clock);
      if (repaired.length > 0) options.repaired?.(bot.id, repaired);
      writeResolvedFiles(bot, proposal, (path) => backUpMemoryFile(home, bot, path, options));
    });
    return;
  }
  writeResolvedFiles(bot, proposal, () => undefined);
}

/** Checks every file of a proposal, then writes them; `backUp` keeps a file as it is before it is written. */
function writeResolvedFiles(bot: Bot, proposal: BotProposal, backUp: (path: string) => unknown): void {
  const resolved = proposal.changes.map((change) => ({
    full: targetPath(bot, proposal.kind, proposal.skill, change.path),
    path: change.path,
    before: change.before,
    after: change.after,
  }));
  const toApply: typeof resolved = [];
  for (const change of resolved) {
    const current = readIfFile(change.full);
    if (current === change.after) continue;
    if (current !== change.before) {
      throw new StaleProposalError(
        `proposal "${proposal.id}" is stale: ${change.path} changed since it was proposed`,
      );
    }
    toApply.push(change);
  }
  for (const { full, path, after } of toApply) {
    backUp(path);
    applyChange(full, after);
  }
}

/**
 * Accepts a proposal as the person: applies its file changes and marks it
 * applied. Only a pending proposal can be accepted.
 */
export function approveProposal(
  store: Store,
  id: string,
  options: ProposeOptions & { readonly actor?: "person" | undefined } = {},
): BotProposal {
  if (options.actor !== undefined && options.actor !== "person") {
    throw new ProposalError("only a person can accept a proposal");
  }
  const proposal = getProposal(store, id);
  if (proposal.state !== "pending") {
    throw new ProposalError(`proposal "${id}" was already ${proposal.state}`);
  }
  writeProposalFiles(store, proposal, options);
  const applied: BotProposal = {
    ...proposal,
    state: "applied",
    decidedAt: (options.clock ?? Date.now)(),
  };
  store.put(PROPOSAL_OBJECT_TYPE, id, encodeProposal(applied), `bot.proposal.approve:${id}`);
  return applied;
}

/** The proposal a question of a chat asks about, while it waits for the person. */
export function pendingProposalOf(store: Store, chat: string, id: string): BotProposal | undefined {
  const stored = store.get(PROPOSAL_OBJECT_TYPE, id);
  if (stored === undefined) return undefined;
  try {
    const proposal = decodeProposal(stored.id, stored.data);
    return proposal.state === "pending" && proposal.chat === chat ? proposal : undefined;
  } catch {
    return undefined;
  }
}

function moveProposal(
  store: Store,
  id: string,
  from: ProposalState,
  to: ProposalState,
  clock: () => number,
  alongside: readonly NewFact[] = [],
): boolean {
  return store.update(
    PROPOSAL_OBJECT_TYPE,
    id,
    (data) => (data["state"] === from ? { ...data, state: to, decidedAt: clock() } : undefined),
    `bot.proposal.${to}:${id}`,
    alongside,
  );
}

/**
 * Stores the person's answer to a waiting proposal and writes no file: `approved`
 * before anything is written, so a server killed after it still writes the
 * files when it starts again. `alongside` are the facts that record the answer
 * in the chat, stored in the same write. False when the proposal was no longer
 * waiting.
 */
export function answerProposalWith(
  store: Store,
  proposal: BotProposal,
  apply: boolean,
  alongside: readonly NewFact[],
  clock: () => number = Date.now,
): boolean {
  const moved = moveProposal(store, proposal.id, "pending", apply ? "approved" : "rejected", clock, alongside);
  // A memory change the person rejected is not proposed again for 30 days.
  if (moved && !apply && proposal.kind === "memory") recordRejectedChange(store, proposal.bot, proposal.changes, clock());
  return moved;
}

/** What writing an approved proposal came to; `reason` says why nothing was written. */
export interface FinishedProposal {
  readonly proposal: BotProposal;
  readonly outcome: "applied" | "out-of-date";
  readonly reason?: string | undefined;
}

/**
 * Writes an approved proposal's files, unless a file is no longer as it was
 * when the proposal was made: then nothing is written and the proposal is
 * `out-of-date`.
 */
export function finishProposal(store: Store, id: string, options: ProposeOptions = {}): FinishedProposal {
  const clock = options.clock ?? Date.now;
  const proposal = getProposal(store, id);
  if (proposal.state !== "approved") {
    throw new ProposalError(`proposal "${id}" was not approved, it is ${proposal.state}`);
  }
  try {
    writeProposalFiles(store, proposal, options);
  } catch (error) {
    if (!(error instanceof BotError)) throw error;
    moveProposal(store, id, "approved", "out-of-date", clock);
    return { proposal: getProposal(store, id), outcome: "out-of-date", reason: error.message };
  }
  moveProposal(store, id, "approved", "applied", clock);
  return { proposal: getProposal(store, id), outcome: "applied" };
}

/**
 * Run when the server starts: ends every proposal still waiting for a person,
 * as `expired`, whether it was made in a chat or not, so none waits for ever.
 */
export function expireProposals(store: Store, options: ProposeOptions = {}): readonly BotProposal[] {
  const clock = options.clock ?? Date.now;
  const expired: BotProposal[] = [];
  for (const proposal of listProposals(store, { state: "pending" })) {
    if (moveProposal(store, proposal.id, "pending", "expired", clock)) expired.push(getProposal(store, proposal.id));
  }
  return expired;
}

/** Run when the server starts: finishes every approved proposal the server was killed before it wrote. */
export function recoverProposals(store: Store, options: ProposeOptions = {}): readonly FinishedProposal[] {
  return listProposals(store, { state: "approved" }).map((proposal) => finishProposal(store, proposal.id, options));
}

/** Rejects a pending proposal, leaving every file as it was. */
export function rejectProposal(
  store: Store,
  id: string,
  options: ProposeOptions = {},
): BotProposal {
  const proposal = getProposal(store, id);
  if (proposal.state !== "pending") {
    throw new ProposalError(`proposal "${id}" was already ${proposal.state}`);
  }
  const rejected: BotProposal = {
    ...proposal,
    state: "rejected",
    decidedAt: (options.clock ?? Date.now)(),
  };
  store.put(PROPOSAL_OBJECT_TYPE, id, encodeProposal(rejected), `bot.proposal.reject:${id}`);
  return rejected;
}

function prefixedLines(text: string, prefix: string): string[] {
  return text.length === 0 ? [`${prefix}(empty)`] : text.split(/\r?\n/u).map((line) => `${prefix}${line}`);
}

/** A full review of each change, with the content a person is accepting. */
export function reviewProposal(proposal: BotProposal): string {
  const lines: string[] = [`# ${proposal.title}`, "", `Bot: ${proposal.bot}`, `Kind: ${proposal.kind}`];
  if (proposal.skill !== undefined) lines.push(`Skill: ${proposal.skill}`);
  for (const change of proposal.changes) {
    lines.push("", `## ${change.path}`);
    if (change.before === null) {
      lines.push("(new file)");
      if (change.after !== null) lines.push(...prefixedLines(change.after, "+"));
    } else if (change.after === null) {
      lines.push("(removed)");
      lines.push(...prefixedLines(change.before, "-"));
    } else {
      lines.push("--- before");
      lines.push(...prefixedLines(change.before, "-"));
      lines.push("+++ after");
      lines.push(...prefixedLines(change.after, "+"));
    }
  }
  return lines.join("\n");
}

/** Proposes a whole memory file as text, a convenience over `proposeMemoryChange`. */
export function proposeMemoryFile(
  store: Store,
  botId: string,
  path: string,
  content: string,
  options: ProposeOptions = {},
): BotProposal {
  return proposeMemoryChange(store, botId, [{ path, content }], options);
}

/** Every pending proposal for each bot, keyed by bot id. */
export function pendingByBot(store: Store): Readonly<Record<string, readonly BotProposal[]>> {
  const grouped: Record<string, BotProposal[]> = {};
  for (const bot of listBots(store)) grouped[bot.id] = [];
  for (const proposal of pendingProposals(store)) {
    const list = grouped[proposal.bot] ?? [];
    list.push(proposal);
    grouped[proposal.bot] = list;
  }
  return grouped;
}

/** Just the memory part of a proposal target, for callers that check paths. */
export function memoryProposalPath(bot: Bot, path: string): string {
  try {
    return memoryInputTarget(bot, path).full;
  } catch (error) {
    if (error instanceof BotError) throw new ProposalError(error.message);
    throw error;
  }
}

/** What a bot proposes to do as a task. */
export interface ProposedTaskInput {
  readonly title?: string | undefined;
  /** What to do: the task's first message. */
  readonly text: string;
  /** A model the bot's queue allows. */
  readonly model?: string | undefined;
}

const PROPOSED_TASK_FIELDS: ReadonlySet<string> = new Set(["title", "text", "model"]);

/**
 * Proposes a task for a bot. It waits in the person's inbox as a pending task
 * until the person accepts it; accepting opens it in the bot's own queue. The
 * bot is the opener and has no authority to accept it. Nothing starts before
 * the person accepts it.
 */
export function proposeTask(
  tasks: Tasks,
  botId: string,
  input: ProposedTaskInput,
): Task {
  if (!isRecord(input)) throw new ProposalError("a task proposal must be an object");
  for (const key of Object.keys(input)) {
    if (!PROPOSED_TASK_FIELDS.has(key)) {
      throw new ProposalError(`a task proposal does not take "${key}"`);
    }
  }
  const full: OpenTaskInput = {
    owner: { type: "bot", id: botId },
    opener: { type: "chat", id: `bot-${botId}` },
    message: input.text,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.model === undefined ? {} : { model: input.model }),
    rules: {
      queue: "default",
      checks: [],
      doneBy: "accept",
      openerAuthorised: false,
    },
  };
  return tasks.propose(full);
}
