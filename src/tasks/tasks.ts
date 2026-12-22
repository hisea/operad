/**
 * The tasks module on the store: a task's fields, rules, five states and
 * fixed steps (ADR 0002 D3 to D7). Queues and starting (D8) and the projects
 * module call these operations; the checks and merge ports are faked in tests
 * and supplied by projects later.
 */

import {
  AgentLimiter,
  DEFAULT_AGENT_NAMES,
  agentPlaceClaimed,
  agentSettingsFor,
  defaultAgentNames,
  stopAgentPlace,
  waitingLine,
  type AgentPlace,
  type AgentsSettings,
} from "../agents/index.ts";
import { isRecord, messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import {
  MergeCancelledError,
  TaskAuthorisationError,
  TaskClosedError,
  TaskNotFoundError,
  TaskRuleError,
  TaskStartRefusedError,
  TaskStateError,
} from "./errors.ts";
import {
  beginCheckLink,
  attachAgentLink,
  startOwnLink,
  beginNextWorkLink,
  beginRestoredReviewLink,
  beginReviewLink,
  beginStepLink,
  beginWorkLink,
  chainForNewTask,
  endOpenLink,
  finishAgentLink,
  isReviewLinkTask,
  latestAutomaticReviewOf,
  linkFailedCheck,
  newerTask,
  preparedReadOnly,
  replyLinks,
  restartedTaskLinks,
  reviewLinkToOpen,
  reviewRestoredWait,
  reviewWaitEnd,
  startsWithoutPlace,
  usedWorkTree,
  waitingForReview,
} from "./links.ts";
import {
  agentLinkPassed,
  atCheckAgain,
  chainFailed,
  chainInput,
  chainMayBeAccepted,
  checksFailedOn,
  linkPassed,
  mergeCheckDecides,
  openingChainRun,
  replyChanges,
  replyReturn,
  returnLimit,
  withoutCheck,
} from "./chain-run.ts";
import { execLinkEnded, execRuns, workTreeLink } from "./exec-link.ts";
import { approvalWentStale, personApproved } from "./approval.ts";
import { approvesNextLink, onlyPersonEnds, openPersonLink, personLinkAt, waitForPerson } from "./person-link.ts";
import { isWaitingReason, WAITING_FOR_ACCEPTANCE } from "./waiting.ts";
import { checksHavePlaces } from "./project-settings.ts";
import { saveTask, saveTasks, readTask, readTasks, taskMap } from "./persistence.ts";
import { clearCheckWait, readCheckWait } from "./check-wait.ts";
import {
  DEFAULT_MAX_CHECK_FAILURES,
  assertAfterExists,
  assertBoolean,
  assertChecks,
  assertDoneBy,
  assertName,
  assertNoCycle,
  assertOpener,
  assertOwner,
  assertStart,
  fullQueueReason,
  isStartDue,
  nextStartTime,
  isRepeatingStart,
  normalizeAfter,
  normalizeTitle,
  startDueAt,
  latestStartTime,
  startRuleProblem,
} from "./rules.ts";
import { checkRunNow, runOpening, lastRunWorking, unrecordedRun } from "./run-now.ts";
import {
  DEFAULT_PROJECT_QUEUE,
  queueAgentEntries,
  queueAllowedModels,
  type ProjectSettings,
  type QueueAgent,
  type QueueSettings,
} from "./project-settings.ts";
import type {
  AcceptOptions,
  OpenTaskInput,
  OpenTaskOptions,
  ProjectSettingsSource,
  ReplyOptions,
  RepeatSkip,
  StartDecision,
  StartOptions,
  ChainMove,
  Task,
  TaskAcceptActor,
  TaskBarStep,
  TaskCheckRunner,
  TaskDoneRule,
  TaskFilter,
  TaskFinding,
  TaskMerger,
  TaskMessage,
  TaskOwner,
  TaskRuleChanges,
  TaskRuleInput,
  TaskRules,
  TaskStart,
  Tasks,
  TasksOptions,
  TickResult,
  WorkResult,
  CheckWaitHooks,
} from "./types.ts";

const TASK_ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const TASK_ID_RANDOM_LENGTH = 4;
const MAX_TASK_ID_ATTEMPTS = 100;

function localTaskDate(time: number): string {
  const date = new Date(time);
  const year = String(date.getFullYear() % 100).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function randomTaskIdSuffix(): string {
  const bytes = new Uint8Array(TASK_ID_RANDOM_LENGTH);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (const byte of bytes) {
    suffix += TASK_ID_ALPHABET.charAt(byte % TASK_ID_ALPHABET.length);
  }
  return suffix;
}

interface NormalizedRules {
  readonly after: readonly string[];
  readonly start?: TaskStart | undefined;
  readonly queue: string;
  readonly checks: readonly string[];
  readonly doneBy: TaskDoneRule;
  readonly openerAuthorised: boolean;
}

function requireText(value: unknown, label: string): string {
  assertName(value, label);
  return value;
}

function oneLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeRules(
  input: TaskRuleInput,
  defaultQueue: string,
  label = "rules",
): NormalizedRules {
  if (!isRecord(input)) throw new TaskRuleError(`${label} must be an object`);
  const queue =
    input.queue === undefined
      ? requireText(defaultQueue, "queue")
      : requireText(input.queue, `${label}.queue`);
  const after = normalizeAfter(input.after, `${label}.after`);
  const checks = assertChecks(input.checks);
  const doneBy = input.doneBy ?? "accept";
  assertDoneBy(doneBy);
  const openerAuthorised = input.openerAuthorised ?? false;
  assertBoolean(openerAuthorised, `${label}.openerAuthorised`);
  const start = input.start;
  if (start !== undefined) assertStart(start);
  return {
    after,
    queue,
    checks,
    doneBy,
    openerAuthorised,
    ...(start === undefined ? {} : { start }),
  };
}

/**
 * What stands for a task's result when its agent said nothing. A review has
 * none: its messages are the brief and the server's, never the reviewer's
 * reply, and findings are read from a result only.
 */
function lastMessage(task: Task): string {
  if (task.review !== undefined) return "";
  const last = task.messages[task.messages.length - 1];
  return last?.text ?? "";
}

/** A project task of the fixed steps, done by acceptance, that changed nothing: it is done with its last message and runs no check. */
function doneUnchanged(task: Task): boolean {
  return (
    task.owner.type === "project" &&
    task.chainRun === undefined &&
    task.review === undefined &&
    task.treeOf === undefined &&
    task.rules.doneBy === "accept" &&
    task.changed === false
  );
}

function needsMerge(task: Task): boolean {
  return task.owner.type === "project" && task.changed !== false;
}

/** A task ready to enter the merge step without doing more work or checks. */
function mergesOnStart(task: Task): boolean {
  return (
    task.accepted &&
    (task.checked === task.head || task.unchecked === task.head || mergeCheckDecides(task)) &&
    needsMerge(task)
  );
}

/** Working holds a queue place, and so does a check whose commands have no place of their own; a merge and a review do not (D8). */
function holdsPlace(task: Task): boolean {
  if (task.state !== "working" || task.step === "merge" || task.step === "review") return false;
  if (task.step === "check" && task.checkUnplaced === true) return false;
  return !startsWithoutPlace(task);
}

function isOpenReview(task: Task | undefined): boolean {
  return (
    task !== undefined &&
    task.review !== undefined &&
    (task.state === "queued" || task.state === "working") &&
    task.reviewCancelled !== true &&
    task.reviewHandled !== true
  );
}

function closedAfter(task: Task, map: ReadonlyMap<string, Task>): readonly string[] {
  const closed: string[] = [];
  for (const id of task.rules.after) {
    if (map.get(id)?.state === "closed") closed.push(id);
  }
  return closed;
}

function unwaivedClosedAfter(
  task: Task,
  map: ReadonlyMap<string, Task>,
): readonly string[] {
  return closedAfter(task, map).filter((id) => !task.waived.includes(id));
}

function unfinishedAfter(task: Task, map: ReadonlyMap<string, Task>): readonly string[] {
  const waiting: string[] = [];
  for (const id of task.rules.after) {
    const dependency = map.get(id);
    if (dependency === undefined) {
      waiting.push(id);
      continue;
    }
    if (dependency.state === "done") continue;
    if (dependency.state === "closed" && task.waived.includes(id)) continue;
    waiting.push(id);
  }
  return waiting;
}

/** What the server itself says of a task it opens. */
interface OpeningOptions {
  readonly seriesId?: string | undefined;
  readonly waived?: readonly string[] | undefined;
  readonly proposed?: boolean | undefined;
  readonly localOnly?: true | undefined;
  readonly confirmed?: true | undefined;
}

function nextTemplateTime(task: Pick<Task, "rules" | "createdAt" | "repeatAfter">): number | undefined {
  return isRepeatingStart(task.rules.start) ? nextStartTime(task) : undefined;
}

function repeatTemplateReason(
  task: Task,
  map: ReadonlyMap<string, Task>,
  skippedCount = 0,
): string {
  if (task.confirmed !== true) return "waiting for confirmation";
  if (task.paused === true) return "paused";
  const problem = startRuleProblem(task.rules.start);
  if (problem !== undefined) return `could not open repeat: ${problem}`;
  const waiting = unfinishedAfter(task, map);
  if (waiting.length > 0) return `waiting for tasks: ${waiting.join(", ")}`;
  const next = nextTemplateTime(task) ?? task.createdAt;
  if (skippedCount > 0) return `skipped ${skippedCount} times, next at ${next}`;
  return `next at ${next}`;
}

function queuedReason(
  task: Task,
  map: ReadonlyMap<string, Task>,
  now: number,
): string {
  if (isRepeatTemplate(task)) return repeatTemplateReason(task, map);
  if (task.paused === true) return "paused";
  const waiting = unfinishedAfter(task, map);
  if (waiting.length > 0) return `waiting for tasks: ${waiting.join(", ")}`;
  if (!isStartDue(task, now)) return `starts at ${startDueAt(task) ?? now}`;
  if (mergesOnStart(task)) return "waiting to merge";
  return `waiting for a place in queue "${task.rules.queue}"`;
}

function isProjectSettings(value: unknown): value is ProjectSettings {
  return isRecord(value) && isRecord(value.queues);
}

function queueOrderKey(task: Task): string {
  return `${task.owner.type}:${task.owner.id}\u0000${task.rules.queue}`;
}

/** Whether an agent has had the task: it has finished work, or an agent took it. */
function hasBegun(task: Task): boolean {
  return task.head > 0 || task.lastAgent !== undefined;
}

function compareQueueTasks(left: Task, right: Task): number {
  const leftFront = left.queueFront;
  const rightFront = right.queueFront;
  if (leftFront !== undefined || rightFront !== undefined) {
    if (leftFront === undefined) return 1;
    if (rightFront === undefined) return -1;
    if (leftFront !== rightFront) return rightFront - leftFront;
  }
  // Work that goes back to work is finished before new work starts.
  const leftBegun = hasBegun(left);
  if (leftBegun !== hasBegun(right)) return leftBegun ? -1 : 1;
  if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function isRepeatTemplate(task: Task): boolean {
  return isRepeatingStart(task.rules.start) && task.seriesId === undefined;
}

function isEnded(task: Task): boolean {
  return task.state === "done" || task.state === "closed";
}

function isRepeatNote(message: TaskMessage): boolean {
  return message.note === true;
}

function lastDueBefore(task: Task, now: number): number | undefined {
  const start = task.rules.start;
  if (start === undefined || start.kind === "at") return undefined;
  // A calendar rule made up nothing before the person said yes.
  if (start.kind === "calendar") return now;
  const base = start.from ?? task.createdAt;
  if (now <= base) return undefined;
  const steps = Math.ceil((now - base) / start.everyMs) - 1;
  if (steps < 0) return undefined;
  return base + steps * start.everyMs;
}

function closedReason(task: Task, closed: readonly string[]): string {
  return `after task ${closed.join(", ")} was closed`;
}

function sameChecks(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((check, index) => check === right[index]);
}

/** Code changes accumulate across work rounds until they are merged. */
function accumulatedChanged(
  previous: boolean | undefined,
  round: boolean | undefined,
): boolean {
  if (round === false) return previous === true;
  return true;
}

function changeTask(task: Task, now: number, changes: Partial<Task>): Task {
  return { ...task, ...changes, ...(changes.agent === undefined ? {} : { lastAgent: changes.agent }), updatedAt: now };
}

class TaskService implements Tasks {
  private readonly store: Store;
  private readonly clock: () => number;
  private readonly generateId: () => string;
  private readonly maxCheckFailures: number;
  private readonly checks: TaskCheckRunner | undefined;
  private readonly merge: TaskMerger | undefined;
  private readonly queueCapacities: Readonly<Record<string, number>>;
  private readonly limiter: AgentLimiter;
  private homeAgents: AgentsSettings;
  private readonly agentPlaces = new Map<string, AgentPlace>();
  private readonly projectSettingsByOwner = new Map<string, ProjectSettings>();
  private readonly unservedProjects = new Set<string>();
  private globalProjectSettings: ProjectSettings | undefined;
  private readonly active = new Map<string, AbortController>();
  /** Checks that took a queue place again after waiting for a quiet machine. */
  private readonly placedAgain = new Set<string>();
  /** Looks for a free queue place, for each check that waits to take one again. */
  private readonly placeWaits = new Set<() => void>();
  /** The check runs that have taken a place for a command of theirs. */
  private readonly begunChecks = new WeakSet<AbortController>();
  private frontCounter = 0;

  constructor(options: TasksOptions) {
    this.store = options.store;
    this.clock = options.clock ?? Date.now;
    this.generateId =
      options.newId ??
      (() => `${localTaskDate(this.clock())}-${randomTaskIdSuffix()}`);
    this.maxCheckFailures = options.maxCheckFailures ?? DEFAULT_MAX_CHECK_FAILURES;
    if (
      !Number.isInteger(this.maxCheckFailures) ||
      this.maxCheckFailures < 1
    ) {
      throw new TaskRuleError("maxCheckFailures must be a positive integer");
    }
    this.checks = options.checks;
    this.merge = options.merge;
    this.queueCapacities = options.queuePlaces ?? {};
    const source =
      options.projectSettings ??
      options.queues ??
      options.projectQueues ??
      options.queueSettings ??
      options.projectQueueSettings;
    if (source !== undefined) this.applyProjectSource(source);
    const providedLimiter =
      options.agentLimiter ??
      options.limiter ??
      (options.agents instanceof AgentLimiter ? options.agents : undefined);
    this.homeAgents = this.agentSettingsFrom(options);
    this.limiter =
      providedLimiter ?? new AgentLimiter({ settings: this.homeAgents });
    for (const task of restartedTaskLinks(taskMap(this.store), this.clock)) {
      saveTask(this.store, task, "tasks:link-restart");
    }
    this.restoreReviewStates();
    this.reconcileWorkingAgents();
  }

  private generateUniqueId(map: ReadonlyMap<string, Task>): string {
    for (let attempt = 0; attempt < MAX_TASK_ID_ATTEMPTS; attempt += 1) {
      const id = this.generateId();
      if (!map.has(id)) return id;
    }
    throw new TaskRuleError(
      `could not generate a unique task id after ${MAX_TASK_ID_ATTEMPTS} attempts`,
    );
  }

  private restoreReviewStates(): void {
    const map = taskMap(this.store);
    const now = this.clock();
    const changed = new Map<string, Task>();
    for (const task of map.values()) {
      if (task.review !== undefined) continue;
      const latest = latestAutomaticReviewOf(map.values(), task.id);
      if (
        task.state === "pending" &&
        isWaitingReason(task.reason) &&
        isOpenReview(latest)
      ) {
        changed.set(task.id, beginRestoredReviewLink(task, now, latest));
        continue;
      }
      if (task.state !== "working" || task.step !== "review" || reviewLinkToOpen(task) !== undefined) continue;
      if (latest === undefined) {
        changed.set(task.id, reviewRestoredWait(task, now, "review could not be opened", latest));
        continue;
      }
      if (latest.state === "closed") {
        changed.set(task.id, reviewRestoredWait(task, now, "the review was closed", latest));
        continue;
      }
      if (latest.state === "pending") {
        const why = latest.reason === undefined ? "the review stopped" : oneLine(latest.reason);
        changed.set(task.id, reviewRestoredWait(task, now, `review failed: ${why}`, latest));
        continue;
      }
      if (latest.state === "done" && latest.reviewCancelled === true) {
        changed.set(task.id, reviewRestoredWait(task, now, WAITING_FOR_ACCEPTANCE, latest));
      }
    }
    for (const task of changed.values()) {
      saveTask(this.store, task, "tasks:review-restore");
    }
  }

  private reconcileWorkingAgents(): void {
    for (const task of this.list({ state: "working" })) {
      if (task.agent === undefined || task.step === "merge" || task.step === "review") continue;
      const place = this.limiter.restore(task.agent, task.id);
      this.agentPlaces.set(task.id, place);
    }
  }

  private agentSettingsFrom(options: TasksOptions): AgentsSettings {
    for (const value of [options.agentsSettings, options.agentSettings, options.agents]) {
      if (value !== undefined && !(value instanceof AgentLimiter)) return value;
    }
    return { agents: {} };
  }

  private applyProjectSource(source: ProjectSettingsSource): void {
    if (isProjectSettings(source)) {
      this.globalProjectSettings = source;
      return;
    }
    if (!isRecord(source)) return;
    const values = Object.values(source);
    const queueLike =
      values.length > 0 &&
      values.every(
        (value) =>
          isRecord(value) &&
          !isProjectSettings(value) &&
          (value["agents"] !== undefined || value["workers"] !== undefined),
      );
    if (queueLike) {
      this.globalProjectSettings = {
        defaultQueue: DEFAULT_PROJECT_QUEUE,
        queues: source as unknown as Readonly<Record<string, QueueSettings>>,
      };
      return;
    }
    for (const [id, value] of Object.entries(source)) {
      if (isProjectSettings(value)) this.projectSettingsByOwner.set(id, value);
    }
  }

  private settingsForOwner(owner: TaskOwner): ProjectSettings | undefined {
    const byId =
      this.projectSettingsByOwner.get(owner.id) ??
      this.projectSettingsByOwner.get(`${owner.type}:${owner.id}`);
    if (byId !== undefined) return byId;
    return this.globalProjectSettings;
  }

  private settingsFor(task: Task): ProjectSettings | undefined {
    return this.settingsForOwner(task.owner);
  }

  private unservedReason(task: Task): string | undefined {
    return task.owner.type === "project" && this.unservedProjects.has(task.owner.id)
      ? `project "${task.owner.id}" is not served`
      : undefined;
  }

  private queuedReasonFor(
    task: Task,
    map: ReadonlyMap<string, Task>,
    now: number,
  ): string {
    return this.unservedReason(task) ?? queuedReason(task, map, now);
  }

  private queueConfigForOwner(owner: TaskOwner, queue: string): QueueSettings | undefined {
    const settings = this.settingsForOwner(owner);
    const configured = settings?.queues[queue];
    if (configured !== undefined) {
      if (
        configured.agents === DEFAULT_AGENT_NAMES &&
        owner.type === "project" &&
        queue === settings?.defaultQueue
      ) {
        return { ...configured, agents: defaultAgentNames(this.homeAgents) };
      }
      return configured;
    }
    const noQueues =
      settings === undefined || Object.keys(settings.queues).length === 0;
    if (
      noQueues &&
      owner.type === "project" &&
      queue === DEFAULT_PROJECT_QUEUE
    ) {
      return { agents: defaultAgentNames(this.homeAgents), places: 1 };
    }
    return undefined;
  }

  private queueConfigFor(task: Task): QueueSettings | undefined {
    return this.queueConfigForOwner(task.owner, task.rules.queue);
  }

  /** The queue's agents with their models, or undefined when it names no agents. */
  private queueAgentsOf(task: Task): readonly QueueAgent[] | undefined {
    const queue = this.queueConfigFor(task);
    if (queue === undefined || queue.agents.length === 0) return undefined;
    return queueAgentEntries(queue);
  }

  /** The agents that may run this task, narrowed to those whose models hold its named model. */
  private agentEntriesFor(task: Task): readonly QueueAgent[] | undefined {
    const entries = this.queueAgentsOf(task);
    if (entries === undefined) return undefined;
    const wanted = task.model;
    if (wanted === undefined) return entries;
    return entries.filter((entry) => entry.models?.includes(wanted) === true);
  }

  private modelForAgent(
    task: Task,
    agent: string,
    entries?: readonly QueueAgent[],
  ): string | undefined {
    if (task.model !== undefined) return task.model;
    const all = entries ?? this.queueAgentsOf(task);
    const entry = all?.find((item) => item.agent === agent);
    if (entry?.models !== undefined && entry.models.length > 0) return entry.models[0];
    return agentSettingsFor(this.homeAgents, agent).model;
  }

  agentOf(task: Task): string | undefined {
    return task.agent ?? task.lastAgent ?? this.agentEntriesFor(task)?.[0]?.agent;
  }

  modelOf(task: Task): string | undefined {
    if (task.model !== undefined) return task.model;
    if (task.agentModel !== undefined) return task.agentModel;
    const agent = this.agentOf(task);
    return agent === undefined ? undefined : this.modelForAgent(task, agent);
  }

  open(input: OpenTaskInput, options: OpenTaskOptions = {}): Task {
    if (isRecord(input) && ("seriesId" in input || "waived" in input)) {
      throw new TaskRuleError("open does not accept seriesId or waived");
    }
    return this.openAt(input, undefined, undefined, {
      ...(options.localOnly === true ? { localOnly: true } : {}),
      ...(options.confirmed === true ? { confirmed: true } : {}),
    });
  }

  propose(input: OpenTaskInput, options: OpenTaskOptions = {}): Task {
    if (isRecord(input) && ("seriesId" in input || "waived" in input)) {
      throw new TaskRuleError("propose does not accept seriesId or waived");
    }
    return this.openAt(input, undefined, undefined, {
      proposed: true,
      ...(options.localOnly === true ? { localOnly: true } : {}),
    });
  }

  private openAt(
    input: OpenTaskInput,
    at: number | undefined,
    seededMessages?: readonly TaskMessage[],
    internal: OpeningOptions = {},
  ): Task {
    return saveTask(this.store, this.openingTask(input, at, seededMessages, internal), "tasks:open");
  }

  /**
   * Opens one run of a repeating task and records it in its template, in one
   * store write: a server that stops has both or neither.
   */
  private openRun(
    template: Task,
    now: number,
    recorded: { readonly repeatAfter?: number | undefined; readonly reason?: string | undefined },
    cause: string,
  ): { readonly run: Task; readonly template: Task } {
    const { input, seeded } = runOpening(template, now);
    const opening = this.openingTask(input, now, seeded, { seriesId: template.id, waived: template.waived });
    const changed = changeTask(template, now, { ...recorded, lastRunId: opening.id });
    const [run, saved] = saveTasks(this.store, [opening, changed], cause);
    if (run === undefined || saved === undefined) throw new TaskRuleError(`task "${opening.id}" was not stored`);
    return { run, template: saved };
  }

  /** The task an opening makes, not yet saved. */
  private openingTask(
    input: OpenTaskInput,
    at: number | undefined,
    seededMessages: readonly TaskMessage[] | undefined,
    internal: OpeningOptions,
  ): Task {
    if (!isRecord(input)) throw new TaskRuleError("open needs a task input object");
    assertOwner(input.owner);
    assertOpener(input.opener);
    const message = requireText(input.message, "message");
    const settings = this.settingsForOwner(input.owner);
    const defaultQueue = settings?.defaultQueue ?? DEFAULT_PROJECT_QUEUE;
    const rules = normalizeRules(input.rules, defaultQueue);
    const noQueues =
      settings !== undefined && Object.keys(settings.queues).length === 0;
    const defaultFallback =
      input.owner.type === "project" && rules.queue === DEFAULT_PROJECT_QUEUE && noQueues;
    if (
      settings !== undefined &&
      input.owner.type === "project" &&
      settings.queues[rules.queue] === undefined &&
      !defaultFallback
    ) {
      throw new TaskRuleError(`queue "${rules.queue}" is not in the project settings`);
    }
    if (
      settings !== undefined &&
      input.owner.type === "project" &&
      settings.queues[rules.queue]?.agents.length === 0
    ) {
      throw new TaskRuleError(`queue "${rules.queue}" has no agents`);
    }
    const model = input.model === undefined ? undefined : requireText(input.model, "model");
    if (model !== undefined) {
      const allowed = queueAllowedModels(this.queueConfigForOwner(input.owner, rules.queue));
      if (!allowed.includes(model)) {
        const list = allowed.length === 0 ? "none" : allowed.join(", ");
        throw new TaskRuleError(
          `model "${model}" is not allowed in queue "${rules.queue}"; allowed models: ${list}`,
        );
      }
    }
    const now = at ?? this.clock();
    const map = taskMap(this.store);
    const maxOrder = [...map.values()].reduce(
      (max, item) => Math.max(max, item.createdOrder ?? 0),
      0,
    );
    let id: string;
    if (input.id !== undefined) {
      assertName(input.id, "task id");
      if (map.has(input.id)) {
        throw new TaskRuleError(`task "${input.id}" already exists`);
      }
      id = input.id;
    } else {
      id = this.generateUniqueId(map);
    }
    assertAfterExists(rules.after, (dep) => map.has(dep));
    const repeating = isRepeatingStart(rules.start) && internal.seriesId === undefined;
    const chain = chainForNewTask(input, settings, rules);
    const chainRun = chain === undefined ? undefined : openingChainRun(input, settings);
    const task: Task = {
      id,
      ...(input.title === undefined ? {} : { title: normalizeTitle(input.title) }),
      ...(input.brief === undefined ? {} : { brief: requireText(input.brief, "brief") }),
      ...(input.openerText === undefined
        ? {}
        : { openerText: requireText(input.openerText, "openerText") }),
      ...(input.review === undefined
        ? {}
        : {
            review: {
              of: requireText(input.review.of, "review.of"),
              commit: requireText(input.review.commit, "review.commit"),
            },
          }),
      ...(input.treeOf === undefined ? {} : { treeOf: requireText(input.treeOf, "treeOf") }),
      ...(input.reviewAutomatic === true ? { reviewAutomatic: true } : {}),
      ...(input.reviewSeries === undefined ? {} : { reviewSeries: input.reviewSeries }),
      createdOrder: maxOrder + 1,
      owner: input.owner,
      opener: input.opener,
      rules,
      ...(model === undefined ? {} : { model }),
      state: internal.proposed === true ? "pending" : "queued",
      messages:
        seededMessages !== undefined
          ? [...seededMessages]
          : [{ text: message, time: now, ...(input.sender === undefined ? {} : { sender: input.sender }) }],
      head: 0,
      checked: -1,
      merged: -1,
      fails: 0,
      waived: internal.waived === undefined ? [] : [...internal.waived],
      accepted: false,
      prepareRun: 0,
      createdAt: now,
      updatedAt: now,
      ...(repeating ? { confirmed: internal.confirmed === true } : {}),
      ...(internal.proposed === true ? { proposed: true } : {}),
      ...(internal.localOnly === true ? { localOnly: true } : {}),
      ...(internal.seriesId === undefined ? {} : { seriesId: internal.seriesId }),
      ...(chain === undefined ? {} : { chain }),
      ...(chainRun === undefined ? {} : { chainRun }),
    };
    const initial =
      internal.proposed === true
        ? changeTask(task, now, { reason: WAITING_FOR_ACCEPTANCE })
        : this.refreshDependencyState(task, map, now);
    return initial;
  }

  get(id: string): Task | undefined {
    return readTask(this.store, id);
  }

  agentPlace(id: string): AgentPlace | undefined {
    const place = this.agentPlaces.get(id);
    return place !== undefined && place.held ? place : undefined;
  }

  taskPlace(id: string): AgentPlace | undefined {
    return this.agentPlace(id);
  }

  placeOf(id: string): AgentPlace | undefined {
    return this.agentPlace(id);
  }

  placeFor(id: string): AgentPlace | undefined {
    return this.agentPlace(id);
  }

  agentPlaceOf(id: string): AgentPlace | undefined {
    return this.agentPlace(id);
  }

  takePlace(id: string): AgentPlace | undefined {
    return this.agentPlace(id);
  }

  takeAgentPlace(id: string): AgentPlace | undefined {
    return this.agentPlace(id);
  }

  /**
   * The steps a task with no chain goes through: a prepare only where its
   * project has prepare commands, a check only with check commands (or one that
   * failed), a merge only for project work that may still have something to merge.
   */
  barSteps(task: Task): readonly TaskBarStep[] {
    const ownTree = task.owner.type === "project" && task.review === undefined && task.treeOf === undefined;
    const prepares = ownTree &&
      (task.step === "prepare" || (this.settingsForOwner(task.owner)?.prepare?.length ?? 0) > 0);
    return [
      ...(prepares ? (["prepare"] as const) : []),
      "work",
      ...(task.rules.checks.length > 0 || checksFailedOn(task) ? (["check"] as const) : []),
      ...(ownTree && needsMerge(task) ? (["merge"] as const) : []),
    ];
  }

  list(filter: TaskFilter = {}): readonly Task[] {
    const where: Record<string, string> = {};
    if (filter.owner !== undefined) {
      where.ownerType = filter.owner.type;
      where.ownerId = filter.owner.id;
    }
    if (filter.opener !== undefined) {
      where.openerType = filter.opener.type;
      where.openerId = filter.opener.id;
    }
    if (filter.state !== undefined) where.state = filter.state;
    if (filter.queue !== undefined) where.queue = filter.queue;
    const tasks = readTasks(this.store, where);
    if (filter.after === undefined) return tasks;
    return tasks.filter((task) => task.rules.after.includes(filter.after ?? ""));
  }

  updateRules(id: string, changes: TaskRuleChanges): Task {
    const task = this.requireTask(id);
    if (task.state === "done" || task.state === "closed") {
      throw new TaskStateError(`task "${id}" is ${task.state} and its rules cannot change`);
    }
    const map = taskMap(this.store);
    let after = task.rules.after;
    let afterChanged = false;
    if (changes.after !== undefined) {
      after = normalizeAfter(changes.after, "after");
      assertAfterExists(after, (dep) => map.has(dep));
      assertName(id, "task id");
      if (task.rules.after.join("\0") !== after.join("\0")) {
        afterChanged = true;
        if (task.state === "working") {
          throw new TaskStateError(
            `task "${id}" is working and cannot change what it comes after`,
          );
        }
        assertNoCycle(id, after, (taskId) => {
          if (taskId === id) return after;
          return map.get(taskId)?.rules.after ?? [];
        });
      }
    }
    let start = task.rules.start;
    if (changes.start === null) {
      start = undefined;
    } else if (changes.start !== undefined) {
      assertStart(changes.start);
      start = changes.start;
    }
    let queue = task.rules.queue;
    if (changes.queue !== undefined) queue = requireText(changes.queue, "queue");
    if (queue !== task.rules.queue) {
      const settings = this.settingsFor(task);
      if (
        settings !== undefined &&
        task.owner.type === "project" &&
        settings.queues[queue] === undefined
      ) {
        throw new TaskRuleError(`queue "${queue}" is not in the project settings`);
      }
      if (
        settings !== undefined &&
        task.owner.type === "project" &&
        settings.queues[queue]?.agents.length === 0
      ) {
        throw new TaskRuleError(`queue "${queue}" has no agents`);
      }
      if (this.takesPlace(task)) {
        const moved = { ...task, rules: { ...task.rules, queue } };
        const places = this.placesFor(queue, moved);
        if (places !== undefined && this.usedPlaces(queue, map, moved) >= places) {
          throw new TaskStartRefusedError(fullQueueReason(queue), "queue");
        }
      }
    }
    let checks = task.rules.checks;
    if (changes.checks !== undefined) checks = assertChecks(changes.checks);
    const checksChanged = !sameChecks(task.rules.checks, checks);
    let doneBy = task.rules.doneBy;
    if (changes.doneBy !== undefined) {
      assertDoneBy(changes.doneBy);
      doneBy = changes.doneBy;
    }
    let openerAuthorised = task.rules.openerAuthorised;
    if (changes.openerAuthorised !== undefined) {
      assertBoolean(changes.openerAuthorised, "openerAuthorised");
      openerAuthorised = changes.openerAuthorised;
    }
    const rules: TaskRules = {
      after,
      queue,
      checks,
      doneBy,
      openerAuthorised,
      ...(start === undefined ? {} : { start }),
    };
    const now = this.clock();
    let changed = changeTask(task, now, { rules });
    changed = this.refreshDependencyState(changed, map, now, afterChanged);
    if (checksChanged) {
      if (task.state === "working") this.stopTaskSession(id);
      clearCheckWait(this.store, id);
      this.abortActive(id);
      const invalidated = changeTask(changed, now, {
        checked: -1,
        fails: 0,
        lastFailure: undefined,
        accepted: false,
        acceptedBy: undefined,
        unchecked: undefined,
        failedRevision: undefined,
        mergingRevision: undefined,
      });
      const again = changed.unworked === true ? invalidated : atCheckAgain(invalidated);
      if (again === undefined) {
        changed = withoutCheck(invalidated, changed.accepted, now);
      } else if (changed.state === "pending") {
        changed = this.checkAgain(changed, again, map, now, "checks changed, run again");
      } else if (
        changed.state === "working" &&
        (changed.step === "check" || changed.step === "merge")
      ) {
        changed = this.backToCheck(task, again, map, now, "checks changed, run again");
      } else if (changed.state === "queued") {
        const waitingAtCheck =
          changed.head > 0 && (changed.accepted || changed.step === "check");
        changed = changeTask(waitingAtCheck ? again : invalidated, now, {
          step: waitingAtCheck ? "check" : undefined,
          reason: queuedReason(invalidated, map, now),
        });
      } else {
        changed = invalidated;
      }
    }
    const saved = saveTask(this.store, changed, "tasks:rules");
    if (saved.state !== "working" || (saved.step === "check" && saved.checkUnplaced === true)) this.leaveWorking(id);
    return saved;
  }

  setAfter(id: string, after: readonly string[]): Task {
    return this.updateRules(id, { after });
  }

  moveToFront(id: string): Task {
    const task = this.requireTask(id);
    if (task.state === "done" || task.state === "closed") {
      throw new TaskStateError(`task "${id}" is ${task.state} and cannot move to the front`);
    }
    const maxFront = this.list().reduce(
      (max, item) => Math.max(max, item.queueFront ?? 0),
      0,
    );
    this.frontCounter = Math.max(this.frontCounter, maxFront) + 1;
    const now = this.clock();
    const moved = changeTask(task, now, { queueFront: this.frontCounter });
    return saveTask(this.store, moved, "tasks:front");
  }

  confirm(id: string): Task {
    const task = this.requireTask(id);
    if (!isRepeatingStart(task.rules.start)) return task;
    if (task.confirmed === true) return task;
    const now = this.clock();
    const last = lastDueBefore(task, now);
    let next = changeTask(task, now, {
      confirmed: true,
      ...(last === undefined ? {} : { repeatAfter: last }),
    });
    if (next.state === "queued") {
      next = changeTask(next, now, {
        reason: this.queuedReasonFor(next, taskMap(this.store), now),
      });
    }
    return saveTask(this.store, next, "tasks:confirmed");
  }

  /** A scheduled task that goes on: a repeating one, or one that waits for its single time. */
  private requireScheduled(id: string): Task {
    const task = this.requireTask(id);
    const once =
      task.rules.start?.kind === "at" && task.seriesId === undefined && task.state === "queued";
    if (!once && (!isRepeatTemplate(task) || isEnded(task))) {
      throw new TaskStateError(`task "${id}" is not a scheduled task that goes on`);
    }
    return task;
  }

  /** Why a scheduled task waits, as it stands now. */
  private scheduledReason(task: Task, now: number): string {
    const map = taskMap(this.store);
    return isRepeatTemplate(task) ? repeatTemplateReason(task, map) : queuedReason(task, map, now);
  }

  pause(id: string): Task {
    const task = this.requireScheduled(id);
    if (task.paused === true) return task;
    const now = this.clock();
    const paused = changeTask(task, now, { paused: true });
    return saveTask(
      this.store,
      changeTask(paused, now, { reason: this.scheduledReason(paused, now) }),
      "tasks:paused",
    );
  }

  resume(id: string): Task {
    const task = this.requireScheduled(id);
    if (task.paused !== true) return task;
    const now = this.clock();
    // What came due while a repeating task was paused is not made up. A task that
    // starts once keeps its time: when that has passed, it starts at the next start.
    const resumed = changeTask(task, now, {
      paused: undefined,
      ...(isRepeatTemplate(task) ? { repeatAfter: now } : {}),
    });
    return saveTask(
      this.store,
      changeTask(resumed, now, { reason: this.scheduledReason(resumed, now) }),
      "tasks:resumed",
    );
  }

  runNow(id: string): Task {
    const template = this.requireScheduled(id);
    const map = taskMap(this.store);
    if (!isRepeatTemplate(template)) {
      throw new TaskStateError(`task "${id}" is not a repeating task`);
    }
    checkRunNow(template, map);
    const now = this.clock();
    // The next time it is due stays where it was: only the last run changes,
    // and what an earlier run had covered without the template recording it.
    const covered = unrecordedRun(template, map, now);
    let recorded = {};
    if (covered !== undefined) {
      // The record moves here, so the line that names the next time is said again.
      const repaired = changeTask(template, now, { repeatAfter: covered.repeatAfter });
      recorded = { repeatAfter: covered.repeatAfter, reason: this.scheduledReason(repaired, now) };
    }
    return this.openRun(template, now, recorded, "tasks:run-now").run;
  }

  reschedule(id: string, start: TaskStart): Task {
    const current = this.requireScheduled(id);
    const once = current.rules.start?.kind === "at";
    if (once ? start.kind !== "at" : !isRepeatingStart(start)) {
      throw new TaskRuleError(
        once
          ? "a task that starts once takes a new time, not a repeating rule"
          : "a scheduled task needs a repeating start rule",
      );
    }
    this.updateRules(id, { start });
    const now = this.clock();
    // The new rule counts from now: a time of day that has already passed today is not made up.
    const task = changeTask(this.requireTask(id), now, once ? {} : { repeatAfter: now });
    return saveTask(
      this.store,
      changeTask(task, now, { reason: this.scheduledReason(task, now) }),
      "tasks:rescheduled",
    );
  }

  confirmRepeat(id: string): Task {
    return this.confirm(id);
  }

  confirmRepeating(id: string): Task {
    return this.confirm(id);
  }

  setProjectSettings(projectId: string | undefined, settings: ProjectSettings): void {
    if (projectId === undefined) {
      this.globalProjectSettings = settings;
    } else {
      this.unservedProjects.delete(projectId);
      this.projectSettingsByOwner.set(projectId, settings);
    }
    this.decideWaitingChecks();
  }

  /**
   * A check still waiting for places its commands no longer have leaves the line,
   * and its task takes its queue place again. A check that runs keeps what it
   * started with.
   */
  private decideWaitingChecks(): void {
    const waiting: Task[] = [];
    for (const [id, controller] of this.active) {
      const task = readTask(this.store, id);
      if (task?.state !== "working" || task.step !== "check" || task.checkUnplaced !== true) continue;
      if (!this.begunChecks.has(controller)) waiting.push(task);
    }
    for (const task of waiting.sort(compareQueueTasks)) {
      if (this.settingsFor(task) === undefined || this.checksTakePlaces(task)) continue;
      this.abortActive(task.id);
      this.decideCheckPlace(task);
    }
  }

  /** Decides again, for a check about to start, whether its task holds a place of its queue. */
  private decideCheckPlace(task: Task): Task {
    if (startsWithoutPlace(task) || this.settingsFor(task) === undefined) return task;
    const unplaced = this.checksTakePlaces(task);
    if (unplaced === (task.checkUnplaced === true)) return task;
    if (unplaced) {
      const saved = saveTask(this.store, this.enterCheck(task), "tasks:check-unplaced");
      this.leaveWorking(task.id);
      return saved;
    }
    const now = this.clock();
    const queued = changeTask(task, now, {
      state: "queued",
      reason: undefined,
      agent: undefined,
      agentModel: undefined,
      checkUnplaced: undefined,
    });
    const decision = this.placementDecision(queued, taskMap(this.store));
    if (!decision.ok) {
      const waiting = changeTask(endOpenLink(queued, now, "stoppedByPerson"), now, { reason: decision.reason });
      const saved = saveTask(this.store, waiting, "tasks:check-placed");
      this.leaveWorking(task.id);
      return saved;
    }
    const acquired = this.acquireAgent(task);
    const placed = changeTask(task, now, {
      checkUnplaced: undefined,
      reason: undefined,
      agent: acquired?.agent,
      ...(acquired?.model === undefined ? {} : { agentModel: acquired.model }),
    });
    return saveTask(this.store, placed, "tasks:check-placed");
  }

  unserveProject(projectId: string): void {
    this.projectSettingsByOwner.delete(projectId);
    this.projectSettingsByOwner.delete(`project:${projectId}`);
    this.unservedProjects.add(projectId);
    const now = this.clock();
    const map = taskMap(this.store);
    for (const task of map.values()) {
      if (task.owner.type !== "project" || task.owner.id !== projectId) continue;
      if (task.state !== "queued") continue;
      const reason = this.queuedReasonFor(task, map, now);
      if (task.reason === reason) continue;
      saveTask(this.store, changeTask(task, now, { reason }), "tasks:waiting");
    }
  }

  setQueues(settings: ProjectSettings): void {
    this.setProjectSettings(undefined, settings);
  }

  setAgentsSettings(settings: AgentsSettings): void {
    this.homeAgents = settings;
    this.limiter.setSettings(settings);
  }

  rename(id: string, title: string): Task {
    const task = this.requireTask(id);
    const now = this.clock();
    const renamed = changeTask(task, now, { title: normalizeTitle(title) });
    return saveTask(this.store, renamed, "tasks:rename");
  }

  report(id: string, text: string, options: { readonly silent?: boolean | undefined } = {}): Task {
    const task = this.requireTask(id);
    const now = this.clock();
    const report = {
      text: requireText(text, "report"),
      time: now,
      silent: options.silent === true,
    };
    const next = changeTask(task, now, { reports: [...(task.reports ?? []), report] });
    return saveTask(this.store, next, "tasks:report");
  }

  recordAdded(id: string, index: number, text: string): Task {
    const task = this.requireTask(id);
    const target = task.messages[index];
    if (target === undefined) throw new TaskRuleError(`task "${id}" has no message ${index}`);
    const added = requireText(text, "added");
    const combined =
      target.added === undefined ? added : `${target.added}\n\n---\n\n${added}`;
    const messages = task.messages.map((message, at) =>
      at === index ? { ...message, added: combined } : message,
    );
    return saveTask(this.store, changeTask(task, this.clock(), { messages }), "tasks:added");
  }

  recheck(id: string): Task {
    const task = this.requireTask(id);
    const atCheck = task.state === "working" && (task.step === "check" || task.step === "merge");
    const again = atCheckAgain(task);
    if (again === undefined || (!atCheck && !(task.state === "pending" && task.head > 0 && task.unworked !== true))) {
      throw new TaskStateError(`task "${id}" has no finished work to check now`);
    }
    const map = taskMap(this.store);
    const now = this.clock();
    clearCheckWait(this.store, id);
    this.abortActive(id);
    const invalidated = changeTask(again, now, {
      checked: -1,
      fails: 0,
      lastFailure: undefined,
      accepted: false,
      acceptedBy: undefined,
      unchecked: undefined,
      failedRevision: undefined,
      mergingRevision: undefined,
    });
    const next =
      task.state === "pending"
        ? this.checkAgain(task, invalidated, map, now, "checks run again")
        : this.backToCheck(task, invalidated, map, now, "checks run again");
    const saved = saveTask(this.store, next, "tasks:recheck");
    if (saved.state !== "working" || saved.checkUnplaced === true) this.leaveWorking(id);
    return saved;
  }

  /** Whether every check command of the task runs in a place of its own queue. */
  private checksTakePlaces(task: Task): boolean {
    const settings = this.settingsFor(task);
    return settings !== undefined && checksHavePlaces(task, settings);
  }

  /** Whether a queued task goes straight to a check that takes no place of its queue. */
  private startsAtUnplacedCheck(task: Task): boolean {
    return task.step === "check" && this.checksTakePlaces(task);
  }

  /** A task at its check step: it holds no place when its commands have places of their own. */
  private enterCheck(task: Task): Task {
    if (!this.checksTakePlaces(task)) return { ...task, checkUnplaced: undefined };
    return { ...task, checkUnplaced: true, agent: undefined, agentModel: undefined };
  }

  /**
   * A task at its check or merge step put back at its check, its earlier result
   * cleared. One that holds no place and needs one for these commands waits for it.
   */
  private backToCheck(
    before: Task,
    invalidated: Task,
    map: ReadonlyMap<string, Task>,
    now: number,
    note: string,
  ): Task {
    const ended = endOpenLink(invalidated, now, "stoppedByPerson");
    if (holdsPlace(before) || startsWithoutPlace(ended) || this.checksTakePlaces(ended)) {
      const checking = changeTask(ended, now, { step: "check", reason: undefined });
      return beginCheckLink(this.enterCheck(checking), now);
    }
    return this.checkAgain(before, ended, map, now, note);
  }

  /** Sends a pending task with its checks cleared back to where it can be checked. */
  private checkAgain(
    task: Task,
    invalidated: Task,
    map: ReadonlyMap<string, Task>,
    now: number,
    note: string,
  ): Task {
    // Checking the older work would pass over the reply: it stays with a person.
    if (task.unworked === true && task.head > 0) return invalidated;
    const closed = unwaivedClosedAfter(task, map);
    if (closed.length > 0) {
      return changeTask(invalidated, now, {
        state: "pending",
        step: undefined,
        reason: closedReason(task, closed),
      });
    }
    const waiting = unfinishedAfter(task, map);
    if (waiting.length > 0) {
      return changeTask(invalidated, now, {
        state: "queued",
        step: task.head > 0 ? "check" : undefined,
        reason: `waiting for tasks: ${waiting.join(", ")}`,
        agent: undefined,
      });
    }
    if (task.head === 0) {
      return changeTask(invalidated, now, {
        state: "queued",
        step: undefined,
        reason: this.queuedReasonFor(task, map, now),
        agent: undefined,
      });
    }
    const queued = changeTask(invalidated, now, { state: "queued", step: "check", reason: note });
    const decision = this.startDecision(queued, map, now);
    if (decision.ok) return this.startTransition(queued, now, {}, note);
    if (decision.blockedBy === "closed") {
      return changeTask(invalidated, now, {
        state: "pending",
        step: undefined,
        reason: decision.reason,
      });
    }
    if (decision.blockedBy === "queue") return queued;
    return changeTask(queued, now, { reason: decision.reason });
  }

  settleOffer(id: string, at: number, taken: boolean): void {
    const task = this.requireTask(id);
    const offered = task.messages[at];
    if (offered?.offered !== true) return;
    const { offered: _offered, ...message } = offered;
    const messages = task.messages.with(at, taken ? { ...message, delivered: true } : message);
    if (!taken) {
      clearCheckWait(this.store, id);
      this.abortActive(id);
    }
    saveTask(this.store, changeTask(task, this.clock(), { messages }), "tasks:offer");
  }

  reply(id: string, text: string, options: ReplyOptions = {}): Task {
    const task = this.requireTask(id);
    const message = requireText(text, "reply");
    const now = this.clock();
    const sender = options.sender;
    const fromPersonOrOpener = sender?.type !== "server";
    if (fromPersonOrOpener) this.cancelAutomaticRound(task, now);
    if (task.state === "pending") this.closeLinkTasks(task.id);
    const posted = {
      text: message,
      time: now,
      ...(sender === undefined ? {} : { sender }),
    };
    const withMessage = changeTask(task, now, {
      messages: [...task.messages, posted],
      fails: 0,
      lastFailure: undefined,
      result: undefined,
      accepted: false,
      acceptedBy: undefined,
      unchecked: undefined,
      unworked: true,
      ...(fromPersonOrOpener && task.review === undefined
        ? { reviewSeries: (task.reviewSeries ?? 0) + 1 }
        : {}),
      ...replyChanges(task, fromPersonOrOpener),
    });
    const returned = replyReturn(task, withMessage, now);
    if (returned !== undefined) {
      clearCheckWait(this.store, id);
      this.abortActive(id);
      const waived = [...task.waived, ...unwaivedClosedAfter(task, taskMap(this.store))];
      return this.moveChain(id, "tasks:reply", () => ({ ...returned, waived }));
    }
    if (task.state === "working" && task.step === "work" && options.delivered !== true &&
      task.links?.some((link) => link.state === "open" && link.taskId !== undefined) === true) {
      return saveTask(this.store, withMessage, "tasks:reply");
    }
    if (task.state === "queued") {
      // A reply changes what it will do; it still waits for what it waited for,
      // and it will work on the reply before any check from an older round.
      const queued = changeTask(withMessage, now, { step: undefined });
      const map = taskMap(this.store);
      const next = this.refreshDependencyState(queued, map, now);
      return saveTask(this.store, next, "tasks:reply");
    }
    if (task.state === "closed") {
      throw new TaskClosedError(`task "${id}" is closed; a reply cannot reopen it`);
    }
    if (task.state === "done") {
      // Main was already written; a later reply opens a new task that follows it.
      return this.open({
        owner: task.owner,
        opener: task.opener,
        message,
        ...(sender === undefined ? {} : { sender }),
        ...(task.model === undefined ? {} : { model: task.model }),
        rules: {
          after: [task.id],
          queue: task.rules.queue,
          checks: task.rules.checks,
          doneBy: task.rules.doneBy,
          openerAuthorised: task.rules.openerAuthorised,
        },
      });
    }
    const held = options.delivered === true ? { delivered: true } : options.offered === true ? { offered: true } : undefined;
    if (held !== undefined && task.state === "working" && task.step === "work") {
      const taken = [...task.messages, { ...posted, ...held }];
      return saveTask(this.store, { ...withMessage, messages: taken }, "tasks:reply");
    }
    clearCheckWait(this.store, id);
    this.abortActive(id);
    const unplacedCheck = task.step === "check" && task.checkUnplaced === true;
    if (task.state === "working" && (task.step === "review" || unplacedCheck)) {
      // A review holds no place and no agent, nor does such a check: a reply returns the task to its queue.
      const map = taskMap(this.store);
      const queued = replyLinks(
        task,
        changeTask(withMessage, now, {
          state: "queued",
          step: unplacedCheck && task.prepareAgain === true ? "prepare" : undefined,
          reason: undefined,
          agent: undefined,
          mergingRevision: undefined,
        }),
        now,
        fromPersonOrOpener,
      );
      const next = this.refreshDependencyState(queued, map, now);
      const saved = saveTask(this.store, next, "tasks:reply");
      this.leaveWorking(id);
      return saved;
    }
    if (task.state === "working" && task.step === "merge") {
      // A merge holds no place: a reply stops it and returns the task to its queue.
      const preparing = task.prepareAgain === true;
      const map = taskMap(this.store);
      const queued = changeTask(withMessage, now, {
        state: "queued",
        step: preparing ? "prepare" : undefined,
        reason: undefined,
        agent: undefined,
        mergingRevision: undefined,
        prepareCancelled: undefined,
      });
      const next = this.refreshDependencyState(queued, map, now);
      const saved = saveTask(this.store, next, "tasks:reply");
      this.leaveWorking(id);
      return saved;
    }
    if (task.state === "working") {
      this.stopTaskSession(id);
      const preparing = task.step === "prepare" || task.prepareAgain === true;
      const moved = changeTask(withMessage, now, {
        state: "working",
        step: preparing ? "prepare" : "work",
        reason: undefined,
        mergingRevision: undefined,
        ...(preparing
          ? {
              prepareRun: task.prepareRun + 1,
              prepareCancelled: task.step === "prepare" ? true : undefined,
            }
          : { prepareCancelled: undefined }),
      });
      return saveTask(this.store, replyLinks(task, moved, now, true), "tasks:reply");
    }
    // Pending with an earlier task closed: go on without those closed tasks.
    const map = taskMap(this.store);
    const blockedClosed = unwaivedClosedAfter(task, map);
    if (blockedClosed.length > 0) {
      const waivedTask = changeTask(withMessage, now, {
        waived: [...task.waived, ...blockedClosed],
        state: "queued",
        step: undefined,
        reason: undefined,
        agent: undefined,
        mergingRevision: undefined,
      });
      const next = this.refreshDependencyState(waivedTask, map, now);
      const saved = saveTask(this.store, next, "tasks:reply");
      this.leaveWorking(id);
      return saved;
    }
    // A pending task holds no place (D8): it goes back to its queue and waits
    // for a place before it works on the new message.
    const queued = changeTask(withMessage, now, {
      state: "queued",
      step: undefined,
      reason: undefined,
      agent: undefined,
      mergingRevision: undefined,
    });
    const next = this.refreshDependencyState(queued, map, now);
    const saved = saveTask(this.store, next, "tasks:reply");
    this.leaveWorking(id);
    return saved;
  }

  close(id: string): Task {
    const task = this.requireTask(id);
    if (task.state === "done" || task.state === "closed") {
      throw new TaskStateError(`task "${id}" is already ${task.state}`);
    }
    clearCheckWait(this.store, id);
    this.abortActive(id);
    const now = this.clock();
    const ended = endOpenLink(task, now, "stoppedByPerson");
    const closed = changeTask(ended, now, {
      state: "closed",
      reason: undefined,
      step: undefined,
      agent: undefined,
      mergingRevision: undefined,
    });
    const saved = saveTask(this.store, closed, "tasks:closed");
    this.leaveWorking(id);
    this.closeLinkTasks(id);
    const map = taskMap(this.store);
    map.set(id, saved);
    for (const candidate of map.values()) {
      if (
        candidate.id === id ||
        candidate.state === "done" ||
        candidate.state === "closed"
      ) {
        continue;
      }
      if (!candidate.rules.after.includes(id)) continue;
      const closedIds = unwaivedClosedAfter(candidate, map);
      if (closedIds.length === 0) continue;
      if (candidate.state === "working") this.abortActive(candidate.id);
      const next = changeTask(endOpenLink(candidate, now, "stoppedByPerson"), now, {
        state: "pending",
        reason: closedReason(candidate, closedIds),
        step: undefined,
        agent: undefined,
        mergingRevision: undefined,
      });
      saveTask(this.store, next, "tasks:dependency-closed");
      this.closeLinkTasks(candidate.id);
    }
    return saved;
  }

  canStart(id: string, options: StartOptions = {}): StartDecision {
    const task = this.requireTask(id);
    const map = taskMap(this.store);
    const now = options.now ?? this.clock();
    return this.startDecision(task, map, now);
  }

  private startDecision(
    task: Task,
    map: ReadonlyMap<string, Task>,
    now: number,
  ): StartDecision {
    if (task.state !== "queued") {
      return {
        ok: false,
        reason: `task is ${task.state}`,
        blockedBy: "state",
      };
    }
    const unserved = this.unservedReason(task);
    if (unserved !== undefined) {
      return {
        ok: false,
        reason: unserved,
        blockedBy: "project",
      };
    }
    if (isRepeatTemplate(task)) {
      return {
        ok: false,
        reason: repeatTemplateReason(task, map),
        blockedBy: "start",
      };
    }
    if (task.paused === true) {
      return { ok: false, reason: "paused", blockedBy: "start" };
    }
    const closed = unwaivedClosedAfter(task, map);
    if (closed.length > 0) {
      return {
        ok: false,
        reason: closedReason(task, closed),
        blockedBy: "closed",
      };
    }
    const waiting = unfinishedAfter(task, map);
    if (waiting.length > 0) {
      return {
        ok: false,
        reason: `waiting for tasks: ${waiting.join(", ")}`,
        blockedBy: "after",
      };
    }
    if (!isStartDue(task, now)) {
      return {
        ok: false,
        reason: `starts at ${startDueAt(task) ?? now}`,
        blockedBy: "start",
      };
    }
    if (mergesOnStart(task)) {
      if (this.mergeInProgress(task, map)) {
        return { ok: false, reason: "waiting to merge", blockedBy: "merge" };
      }
      return { ok: true };
    }
    if (startsWithoutPlace(task) || this.startsAtUnplacedCheck(task)) return { ok: true };
    const placement = this.placementDecision(task, map);
    if (!placement.ok) {
      return {
        ok: false,
        reason: placement.reason,
        blockedBy: placement.blockedBy,
      };
    }
    return { ok: true };
  }

  private startTransition(
    task: Task,
    now: number,
    options: StartOptions,
    reason: string | undefined,
  ): Task {
    if (personLinkAt(task) !== undefined) return waitForPerson(task, now);
    const merging = mergesOnStart(task);
    const step = merging
      ? "merge"
      : task.step === "check"
        ? "check"
        : task.step === "prepare" ||
            task.prepareAgain === true ||
            (options.prepare === true && !preparedReadOnly(task)) ||
            (startsWithoutPlace(task) && !usedWorkTree(task))
          ? "prepare"
          : "work";
    const preparing = step === "prepare";
    this.leaveWorking(task.id);
    const unplaced = step === "check" && this.checksTakePlaces(task);
    const acquired = merging || unplaced || startsWithoutPlace(task) ? undefined : this.acquireAgent(task);
    const next = changeTask(task, now, {
      state: "working",
      step,
      reason,
      mergingRevision: merging ? task.head : undefined,
      checkUnplaced: unplaced ? true : undefined,
      ...(acquired === undefined
        ? { agent: undefined, agentModel: undefined }
        : {
            agent: acquired.agent,
            ...(acquired.model === undefined ? {} : { agentModel: acquired.model }),
          }),
      ...(preparing
        ? { prepareRun: task.prepareRun + 1, prepareCancelled: undefined }
        : { prepareCancelled: undefined }),
    });
    return beginStepLink(next, now, step);
  }

  start(id: string, options: StartOptions = {}): Task {
    const task = this.requireTask(id);
    const decision = this.canStart(id, options);
    if (!decision.ok) {
      if (task.state === "queued" && task.reason !== decision.reason) {
        const now = options.now ?? this.clock();
        saveTask(
          this.store,
          changeTask(task, now, { reason: decision.reason }),
          "tasks:waiting",
        );
      }
      throw new TaskStartRefusedError(decision.reason, decision.blockedBy);
    }
    const now = options.now ?? this.clock();
    const next = this.startTransition(task, now, options, undefined);
    return saveTask(this.store, next, "tasks:start");
  }

  startNext(
    queue: string,
    options: Pick<StartOptions, "now" | "prepare"> = {},
  ): Task | undefined {
    return this.startNextIn(queue, options);
  }

  private startNextIn(
    queue: string,
    options: Pick<StartOptions, "now" | "prepare">,
    ownerKey: string | undefined = undefined,
  ): Task | undefined {
    assertName(queue, "queue");
    const queued = this.list({ queue, state: "queued" })
      .filter((task) => !isRepeatTemplate(task))
      .filter(
        (task) => ownerKey === undefined || queueOrderKey(task) === ownerKey,
      )
      .slice()
      .sort(compareQueueTasks);
    const now = options.now ?? this.clock();
    let chosen: Task | undefined;
    for (const task of queued) {
      const decision = this.canStart(task.id, {
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      if (decision.ok) {
        if (chosen === undefined) chosen = task;
        continue;
      }
      if (task.state === "queued" && task.reason !== decision.reason) {
        saveTask(
          this.store,
          changeTask(task, now, { reason: decision.reason }),
          "tasks:waiting",
        );
      }
    }
    if (chosen === undefined) return undefined;
    const started = this.start(chosen.id, {
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.prepare === undefined ? {} : { prepare: options.prepare }),
    });
    for (const task of queued) {
      if (task.id === chosen.id) continue;
      const current = this.requireTask(task.id);
      if (current.state !== "queued") continue;
      const decision = this.canStart(task.id, {
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      if (!decision.ok && current.reason !== decision.reason) {
        saveTask(
          this.store,
          changeTask(current, now, { reason: decision.reason }),
          "tasks:waiting",
        );
      }
    }
    return started;
  }

  queuePlacesUsed(queue: string): number {
    assertName(queue, "queue");
    return this.list({ queue }).filter((task) => this.takesPlace(task)).length;
  }

  tick(now?: number): TickResult {
    const reopened = this.fireRepeats(now);
    const started = this.startQueued(now);
    return {
      opened: reopened.opened.map((task) => this.requireTask(task.id)),
      started,
      skipped: reopened.skipped,
      lines: reopened.lines,
    };
  }

  runDue(now?: number): TickResult {
    return this.tick(now);
  }

  schedule(now?: number): TickResult {
    return this.tick(now);
  }

  fireRepeats(now?: number): TickResult {
    const at = now ?? this.clock();
    const opened: Task[] = [];
    const skipped: RepeatSkip[] = [];
    const lines: string[] = [];
    const templates = this.list()
      .filter((task) => isRepeatTemplate(task) && task.state === "queued")
      .slice()
      .sort(compareQueueTasks);
    for (const initial of templates) {
      let template = this.requireTask(initial.id);
      const skippedTimes: number[] = [];
      const failures: { readonly time: number; readonly line: string }[] = [];
      let skippedCount = 0;
      if (template.confirmed === true && template.paused !== true) {
        const covered = unrecordedRun(template, taskMap(this.store), at);
        if (covered !== undefined) {
          template = saveTask(this.store, changeTask(template, at, covered), "tasks:repeat-open");
        }
        // Times missed while the computer slept are passed over at once and made up with one run.
        let latest = latestStartTime(template, at);
        while (latest !== undefined) {
          const due = latest.time;
          const map = taskMap(this.store);
          if (lastRunWorking(template, map)) {
            skippedTimes.push(due);
            skippedCount += latest.count;
            template = changeTask(template, at, { repeatAfter: due });
          } else {
            try {
              const made = this.openRun(template, at, { repeatAfter: due }, "tasks:repeat-open");
              opened.push(made.run);
              template = made.template;
            } catch (error) {
              failures.push({
                time: due,
                line: `could not open repeat at ${due}: ${messageOf(error)}`,
              });
              template = changeTask(template, at, { repeatAfter: due });
            }
          }
          latest = latestStartTime(template, at);
        }
      }
      const next = nextTemplateTime(template) ?? at;
      const notes: string[] = [];
      if (skippedTimes.length > 0) {
        const line = `skipped ${skippedCount} times, next at ${next}`;
        notes.push(line);
        skipped.push({
          taskId: template.id,
          time: skippedTimes[skippedTimes.length - 1] ?? at,
          line,
          count: skippedCount,
        });
        lines.push(line);
      }
      if (failures.length > 0) {
        const last = failures[failures.length - 1];
        if (last !== undefined) {
          const line =
            failures.length === 1 ? last.line : `${last.line} (${failures.length} times)`;
          notes.push(line);
          lines.push(line);
        }
      }
      const reason = repeatTemplateReason(template, taskMap(this.store), skippedCount);
      const changes: {
        lastSkip?: string;
        messages?: readonly TaskMessage[];
        reason?: string;
      } = {};
      if (notes.length > 0) {
        const note = notes[notes.length - 1];
        if (note !== undefined) changes.lastSkip = note;
        changes.messages = [
          ...template.messages,
          ...notes.map((text) => ({ text, time: at, note: true })),
        ];
      }
      if (template.reason !== reason) changes.reason = reason;
      if (Object.keys(changes).length > 0) {
        template = saveTask(this.store, changeTask(template, at, changes), "tasks:repeat-tick");
      }
    }
    return { opened, started: [], skipped, lines };
  }

  startQueued(
    now?: number,
    scope: { readonly owner?: TaskOwner | undefined; readonly prepare?: boolean | undefined } = {},
  ): readonly Task[] {
    // A check that waits for its place again is ahead of the queued tasks.
    for (const look of [...this.placeWaits]) look();
    const started: Task[] = [];
    const groups = new Set<string>();
    const filter = scope.owner === undefined ? {} : { owner: scope.owner };
    for (const task of this.list({ ...filter, state: "queued" })) {
      if (!isRepeatTemplate(task)) groups.add(queueOrderKey(task));
    }
    for (const group of [...groups].sort()) {
      for (;;) {
        const separator = group.indexOf("\u0000");
        const queue = separator < 0 ? "" : group.slice(separator + 1);
        const task = this.startNextIn(
          queue,
          {
            ...(now === undefined ? {} : { now }),
            ...(scope.prepare === undefined ? {} : { prepare: scope.prepare }),
          },
          group,
        );
        if (task === undefined) break;
        started.push(task);
      }
    }
    return started;
  }

  finishPrepare(id: string, run?: number): Task {
    const task = this.requireWorkingStep(id, "prepare");
    if (!this.prepareOutcomeApplies(task, run)) return task;
    const now = this.clock();
    const next = changeTask(task, now, {
      step: "work",
      prepareCancelled: undefined,
      prepareAgain: undefined,
    });
    return saveTask(this.store, beginNextWorkLink(next, now), "tasks:prepared");
  }

  prepareNothingToDo(id: string, answer: string, run?: number): Task {
    const task = this.requireWorkingStep(id, "prepare");
    if (!this.prepareOutcomeApplies(task, run)) return task;
    if (task.head > 0) {
      throw new TaskStateError(
        `task "${id}" has work from an earlier round and cannot end in prepare`,
      );
    }
    const text = requireText(answer, "answer");
    const now = this.clock();
    const next = changeTask(task, now, {
      state: "done",
      step: undefined,
      reason: undefined,
      result: text,
      agent: undefined,
      mergingRevision: undefined,
      prepareCancelled: undefined,
      prepareAgain: undefined,
    });
    const saved = saveTask(this.store, next, "tasks:prepare-nothing");
    this.leaveWorking(id);
    return saved;
  }

  prepareFailed(id: string, reason: string, run?: number): Task {
    const task = this.requireWorkingStep(id, "prepare");
    if (!this.prepareOutcomeApplies(task, run)) return task;
    const failure = requireText(reason, "prepare failure reason");
    const now = this.clock();
    const next = changeTask(task, now, {
      state: "pending",
      step: undefined,
      reason: `prepare failed: ${failure}`,
      fails: task.fails + 1,
      lastFailure: failure,
      mergingRevision: undefined,
      prepareCancelled: undefined,
      prepareAgain: undefined,
    });
    return saveTask(this.store, next, "tasks:prepare-failed");
  }

  prepareConflicted(id: string, conflict: string, run?: number): Task {
    const task = this.requireWorkingStep(id, "prepare");
    if (run !== undefined && run !== task.prepareRun) return task;
    const text = requireText(conflict, "conflict");
    const now = this.clock();
    const next = changeTask(task, now, {
      state: "working",
      step: "work",
      reason: undefined,
      mergingRevision: undefined,
      prepareCancelled: undefined,
      prepareAgain: true,
      messages: [...task.messages, { text, time: now, sender: { type: "server" } }],
    });
    return saveTask(this.store, beginNextWorkLink(next, now), "tasks:prepare-conflict");
  }

  restartPrepare(id: string): Task {
    const task = this.requireTask(id);
    if (task.state !== "working") {
      throw new TaskStateError(`task "${id}" is ${task.state}, not working`);
    }
    const now = this.clock();
    const next = changeTask(endOpenLink(task, now, "stoppedByPerson"), now, {
      step: "prepare",
      reason: undefined,
      mergingRevision: undefined,
      prepareCancelled: undefined,
      prepareRun: task.step === "prepare" ? task.prepareRun : task.prepareRun + 1,
    });
    return saveTask(this.store, next, "tasks:prepare-again");
  }

  finishWork(id: string, result: WorkResult = {}): Task {
    const task = this.requireWorkingStep(id, "work");
    const now = this.clock();
    if (task.chainRun !== undefined) {
      return this.moveChain(id, "tasks:work-finished", () => agentLinkPassed(task, now, result));
    }
    const ended = endOpenLink(task, now, "passed", {
      ...(result.commit === undefined ? {} : { commit: result.commit }),
    });
    const changed = accumulatedChanged(task.changed, result.changed);
    if (doneUnchanged({ ...task, changed })) {
      const done = changeTask(ended, now, {
        head: task.head + 1,
        unworked: undefined,
        state: "done",
        step: undefined,
        reason: undefined,
        mergingRevision: undefined,
        agent: undefined,
        changed,
        result: result.result ?? lastMessage(task),
      });
      const saved = saveTask(this.store, done, "tasks:work-finished");
      this.leaveWorking(id);
      return saved;
    }
    const next = this.enterCheck(changeTask(beginCheckLink(ended, now), now, {
      head: task.head + 1,
      unworked: undefined,
      step: "check",
      reason: undefined,
      mergingRevision: undefined,
      changed,
      result: result.result,
    }));
    const saved = saveTask(this.store, next, "tasks:work-finished");
    if (saved.checkUnplaced === true) this.leaveWorking(id);
    return saved;
  }

  checkPassed(id: string, revision?: number): Task {
    const task = this.requireWorkingStep(id, "check");
    if (revision !== undefined && revision !== task.head) {
      throw new TaskStateError(
        `check result is for revision ${revision}, but the task is at ${task.head}`,
      );
    }
    return this.applyCheckPassed(task, undefined);
  }

  checkFailed(id: string, reason: string, revision?: number): Task {
    const task = this.requireWorkingStep(id, "check");
    if (revision !== undefined && revision !== task.head) {
      throw new TaskStateError(
        `check result is for revision ${revision}, but the task is at ${task.head}`,
      );
    }
    return this.applyCheckFailed(task, reason);
  }

  async runChecks(id: string): Promise<Task> {
    let task = this.requireWorkingStep(id, "check");
    // ADR 0002 D6: the server enforces only the checks. A bot task with no
    // checks has no check that can pass on its behalf, so it never becomes
    // done unseen by a pass that ran nothing; it waits for the person (D3).
    if (task.owner.type === "bot" && task.rules.checks.length === 0) {
      const now = this.clock();
      const next = changeTask(task, now, {
        state: "pending",
        step: undefined,
        reason: WAITING_FOR_ACCEPTANCE,
        agent: undefined,
        mergingRevision: undefined,
      });
      const saved = saveTask(this.store, next, "tasks:awaiting-acceptance");
      this.leaveWorking(id);
      return saved;
    }
    const runner = this.checks;
    if (runner === undefined) {
      throw new TaskStateError("no check runner is configured for the tasks module");
    }
    // The settings may have changed since the task came to its check.
    task = this.decideCheckPlace(task);
    if (task.state !== "working") return task;
    const revision = task.head;
    const controller = new AbortController();
    this.abortActive(id);
    this.active.set(id, controller);
    const wait: CheckWaitHooks = {
      onWait: (reason) => this.setWaitReason(id, controller, "check", reason),
      onStart: () => {
        this.begunChecks.add(controller);
        this.clearWaitReason(id, controller, "check");
      },
      onBegun: () => this.begunChecks.add(controller),
      // Only a check that holds its task's place gives it up for a quiet machine.
      ...(holdsPlace(task)
        ? {
            onQuietWait: () => this.releaseForQuiet(id, controller),
            placeAgain: () => this.placeAgain(id, controller),
          }
        : {}),
    };
    let result;
    try {
      result = await Promise.resolve(runner.run(task, controller.signal, wait));
    } catch (error) {
      if (controller.signal.aborted) return this.requireTask(id);
      throw error;
    } finally {
      if (this.active.get(id) === controller) {
        this.active.delete(id);
        this.placedAgain.delete(id);
      }
    }
    const current = this.requireTask(id);
    if (
      controller.signal.aborted ||
      current.state !== "working" ||
      current.step !== "check" ||
      current.head !== revision
    ) {
      return current;
    }
    if (workTreeLink(current) !== undefined) {
      return this.moveChain(id, "tasks:exec-ended", (at, time, limit) => execLinkEnded(at, result, time, limit));
    }
    if (result.passed) return this.applyCheckPassed(current, result.changed, result.commit);
    if (result.waitForPerson === true) {
      return this.applyCheckWaiting(current, result.reason ?? "checks failed", result.commit);
    }
    return this.applyCheckFailed(current, result.reason ?? "checks failed", result.commit);
  }

  accept(id: string, by: TaskAcceptActor, options: AcceptOptions = {}): Task {
    if (by !== "person" && by !== "opener" && by !== "server") {
      throw new TaskRuleError('an acceptance must come from "person", "opener" or "server"');
    }
    const task = this.requireTask(id);
    const inReview = task.state === "working" && task.step === "review";
    const stopsExec = by === "person" && execRuns(task);
    if (task.state !== "pending" && !inReview && !stopsExec) {
      throw new TaskStateError(`task "${id}" is ${task.state}, not pending`);
    }
    if (task.proposed === true) {
      if (by !== "person" && !(by === "opener" && task.rules.openerAuthorised)) {
        throw new TaskAuthorisationError(
          `only a person can accept proposed task "${id}"`,
        );
      }
      this.assertDependenciesDone(task);
      const now = this.clock();
      const map = taskMap(this.store);
      const accepting = changeTask(task, now, {
        proposed: undefined,
        state: "queued",
        step: undefined,
        reason: undefined,
        ...(isRepeatingStart(task.rules.start) ? { confirmed: true } : {}),
      });
      map.set(id, accepting);
      const opened = changeTask(accepting, now, {
        reason: this.queuedReasonFor(accepting, map, now),
      });
      return saveTask(this.store, opened, "tasks:proposed-opened");
    }
    if (by !== "person" && onlyPersonEnds(task)) {
      throw new TaskAuthorisationError(
        `task "${id}" waits for the person: only the person may accept it, or its opener may relay the person's decision with relayed: true`,
      );
    }
    if (approvesNextLink(task)) {
      this.assertDependenciesDone(task);
      return this.moveChain(id, "tasks:approved", (at, time) => personApproved(at, time, options.commit));
    }
    const approves = openPersonLink(task) !== undefined;
    if (task.unworked === true) {
      throw new TaskStateError(
        `no work has answered the latest reply to task "${id}"; reply again to have it done`,
      );
    }
    const noChecks = task.owner.type === "bot" && task.rules.checks.length === 0;
    const passed =
      noChecks ||
      ((stopsExec || approves) && task.changed !== true) ||
      (chainMayBeAccepted(task) && ((task.head > 0 && task.checked === task.head) || mergeCheckDecides(task)));
    const failed = !noChecks && !passed && checksFailedOn(task);
    if (failed && by !== "person") {
      throw new TaskAuthorisationError(
        `the checks of task "${id}" failed; only a person can accept it without them`,
      );
    }
    if (!passed && !(failed && options.pastFailedChecks === true)) {
      throw new TaskStateError(
        `task "${id}" has not passed its checks on the latest work${
          failed ? "; a person can confirm to merge it without them" : ""
        }`,
      );
    }
    if (by === "opener" && !task.rules.openerAuthorised) {
      throw new TaskAuthorisationError(
        `the opener is not authorised to accept task "${id}" as done`,
      );
    }
    this.assertDependenciesDone(task);
    if (inReview) this.closeLinkTasks(id);
    if (stopsExec) {
      clearCheckWait(this.store, id);
      this.abortActive(id);
    }
    const now = this.clock();
    const ended = approves
      ? personApproved(task, now, options.commit)
      : endOpenLink(task, now, by === "server" ? "passed" : "stoppedByPerson");
    const accepted = changeTask(ended, now, {
      accepted: true,
      acceptedBy: by,
      reason: undefined,
      unchecked: passed ? undefined : task.head,
      ...(stopsExec ? { changed: task.changed === true } : {}),
    });
    if (!needsMerge(accepted)) {
      const next = changeTask(accepted, now, {
        state: "done",
        step: undefined,
        result: accepted.result ?? lastMessage(accepted),
        agent: undefined,
        mergingRevision: undefined,
      });
      const saved = saveTask(this.store, next, "tasks:accepted");
      this.leaveWorking(id);
      return saved;
    }
    const map = taskMap(this.store);
    map.set(id, accepted);
    if (this.mergeInProgress(accepted, map)) {
      const queued = changeTask(accepted, now, {
        state: "queued",
        step: undefined,
        reason: "waiting to merge",
        agent: undefined,
        mergingRevision: undefined,
      });
      const saved = saveTask(this.store, queued, "tasks:accepted-waiting");
      this.leaveWorking(id);
      return saved;
    }
    this.leaveWorking(id);
    const next = changeTask(accepted, now, {
      state: "working",
      step: "merge",
      reason: undefined,
      mergingRevision: accepted.head,
      agent: undefined,
      agentModel: undefined,
    });
    return saveTask(this.store, next, "tasks:accepted");
  }

  completeMerge(id: string, revision?: number): Task {
    const task = this.requireWorkingStep(id, "merge");
    const expected = task.mergingRevision;
    if (expected === undefined || expected !== task.head) {
      throw new MergeCancelledError(`the merge of task "${id}" was cancelled`);
    }
    if (revision !== undefined && revision !== expected) {
      throw new MergeCancelledError(
        `the merge of revision ${revision} of task "${id}" was cancelled`,
      );
    }
    if (task.checked !== task.head && task.unchecked !== task.head && !mergeCheckDecides(task)) {
      throw new TaskStateError(
        `task "${id}" cannot merge until its checks pass on revision ${task.head}`,
      );
    }
    if (!task.accepted && task.rules.doneBy !== "checks") {
      throw new TaskAuthorisationError(
        `task "${id}" has not been accepted as done`,
      );
    }
    this.assertDependenciesDone(task);
    const now = this.clock();
    const next = changeTask(task, now, {
      merged: task.head,
      // The checks passed on the merged content, which is what wrote main.
      ...(mergeCheckDecides(task) && task.unchecked !== task.head ? { checked: task.head } : {}),
      state: "done",
      step: undefined,
      reason: undefined,
      agent: undefined,
      mergingRevision: undefined,
    });
    const saved = saveTask(this.store, next, "tasks:merged");
    this.leaveWorking(id);
    return saved;
  }

  mergeConflicted(id: string, conflict: string, revision?: number): Task {
    const text = requireText(conflict, "conflict");
    const task = this.requireWorkingStep(id, "merge");
    if (revision !== undefined && revision !== task.head) {
      throw new MergeCancelledError(
        `the merge of revision ${revision} of task "${id}" was cancelled`,
      );
    }
    const now = this.clock();
    return this.queueAfterMergeFailure(task, now, "tasks:merge-conflict", {
      text,
      time: now,
      sender: { type: "server" },
    });
  }

  stopActive(): void {
    for (const id of [...this.active.keys()]) this.abortActive(id);
  }

  stepFailed(id: string, reason: string): Task {
    const task = this.requireTask(id);
    if (task.state !== "working") {
      throw new TaskStateError(`task "${id}" is ${task.state}, not working`);
    }
    this.abortActive(id);
    const text = requireText(reason, "reason");
    const now = this.clock();
    if (task.step === "merge") {
      return this.queueAfterMergeFailure(task, now, "tasks:merge-failed", { text, time: now });
    }
    const next = changeTask(endOpenLink(task, now, "failed"), now, {
      state: "pending",
      step: undefined,
      reason: text,
      agent: undefined,
      mergingRevision: undefined,
      prepareCancelled: undefined,
    });
    const saved = saveTask(this.store, next, "tasks:step-failed");
    this.leaveWorking(id);
    return saved;
  }

  /** A failed merge goes back to its queue: it needs a place and an agent to work again. */
  private queueAfterMergeFailure(
    task: Task,
    now: number,
    cause: string,
    posted: TaskMessage,
  ): Task {
    if (task.chainRun !== undefined) {
      const failure = { text: posted.text, reason: oneLine(posted.text) };
      return this.moveChain(task.id, cause, (at, time, limit) => chainFailed(at, failure, time, limit));
    }
    const again = task.prepareAgain === true;
    const queued = changeTask(task, now, {
      state: "queued",
      step: again ? "prepare" : undefined,
      reason: undefined,
      accepted: false,
      acceptedBy: undefined,
      mergingRevision: undefined,
      agent: undefined,
      prepareCancelled: undefined,
      messages: [...task.messages, posted],
    });
    const map = taskMap(this.store);
    map.set(task.id, queued);
    const next = changeTask(queued, now, {
      reason: queuedReason(queued, map, now),
    });
    const saved = saveTask(this.store, next, cause);
    this.leaveWorking(task.id);
    return saved;
  }

  reviewRead(id: string, commit: string): Task {
    const task = this.requireTask(id);
    if (task.review === undefined) throw new TaskStateError(`task "${id}" is not a review`);
    if (task.review.commit === commit) return task;
    const next = changeTask(task, this.clock(), {
      review: { of: task.review.of, commit: requireText(commit, "commit") },
    });
    return saveTask(this.store, next, "tasks:review-read");
  }

  reviewFinished(id: string, findings: readonly TaskFinding[] | undefined): Task {
    const task = this.requireTask(id);
    if (task.review === undefined) throw new TaskStateError(`task "${id}" is not a review`);
    const next = changeTask(task, this.clock(), {
      ...(findings === undefined
        ? {}
        : { findings: findings.map((finding) => ({ ...finding })) }),
      reviewHandled: true,
    });
    return saveTask(this.store, next, "tasks:review-findings");
  }

  reviewStarted(id: string, reviewTaskId?: string): Task {
    const task = this.requireTask(id);
    if (task.state === "working" && task.step === "review") return task;
    if (task.state !== "pending" || !isWaitingReason(task.reason)) {
      throw new TaskStateError(`task "${id}" is not waiting for the person`);
    }
    const now = this.clock();
    const map = taskMap(this.store);
    const latest = latestAutomaticReviewOf(map.values(), id);
    const reviewId = reviewTaskId ?? latest?.id;
    const reviewCommit = reviewId === undefined ? undefined : map.get(reviewId)?.review?.commit;
    const next = changeTask(task, now, {
      state: "working",
      step: "review",
      reason: undefined,
      agent: undefined,
      agentModel: undefined,
      mergingRevision: undefined,
    });
    const saved = saveTask(
      this.store,
      beginReviewLink(next, now, reviewId, reviewCommit),
      "tasks:review-started",
    );
    this.leaveWorking(id);
    return saved;
  }

  ownLinkStarted(id: string, commit: string, fresh: boolean): Task {
    const task = this.requireWorkingStep(id, "work");
    const next = startOwnLink(task, commit, fresh);
    return next === task ? task : saveTask(this.store, next, "tasks:own-link-started");
  }

  agentLinkStarted(id: string, taskId: string, commit: string): Task {
    const task = this.requireWorkingStep(id, "work");
    return saveTask(this.store, attachAgentLink(task, taskId, commit), "tasks:agent-link-started");
  }

  moveChain(id: string, cause: string, move: ChainMove): Task {
    const task = this.requireTask(id);
    const now = this.clock();
    const limit = returnLimit(this.settingsFor(task), this.maxCheckFailures);
    const moved = move(task, now, limit);
    const waits = moved.state === "queued";
    const next = waits ? this.refreshDependencyState(moved, taskMap(this.store), now) : moved;
    const saved = saveTask(this.store, next, cause);
    this.leaveWorking(id);
    return saved;
  }

  agentLinkFinished(id: string, state: "passed" | "failed" | "stoppedByPerson", commit: string | undefined, reason?: string, work: WorkResult = {}): Task {
    const task = this.requireWorkingStep(id, "work");
    const now = this.clock();
    if (task.chainRun !== undefined && state === "passed") {
      return this.moveChain(id, "tasks:agent-link-finished", () => agentLinkPassed(task, now, { ...work, commit }));
    }
    const ended = finishAgentLink(task, now, state, commit);
    const pending = state !== "passed";
    const next = changeTask(ended, now, pending
      ? { state: "pending", step: undefined, reason, agent: undefined, agentModel: undefined }
      : startsWithoutPlace(ended)
        ? { state: "working", step: "work", reason: undefined, agent: undefined, agentModel: undefined }
        : { state: "queued", step: undefined, reason: undefined, agent: undefined, agentModel: undefined });
    const map = taskMap(this.store);
    return saveTask(this.store, next.state === "queued" ? this.refreshDependencyState(next, map, now) : next, "tasks:agent-link-finished");
  }

  reviewWait(id: string, reason: string): Task {
    const task = this.requireTask(id);
    const text = requireText(reason, "reason");
    if (task.state === "working" && task.step === "review") {
      const next = waitingForReview(task, this.clock(), text);
      const saved = saveTask(
        this.store,
        endOpenLink(next, this.clock(), reviewWaitEnd(text)),
        "tasks:review-wait",
      );
      this.leaveWorking(id);
      return saved;
    }
    if (task.state !== "pending" || task.reason === text) return task;
    const next = changeTask(task, this.clock(), { reason: text });
    return saveTask(this.store, next, "tasks:review-wait");
  }

  dismissFindings(id: string): Task {
    const task = this.requireTask(id);
    let target: Task | undefined;
    if (task.review !== undefined) {
      target = task;
    } else {
      for (const candidate of this.list({ owner: task.owner })) {
        if (candidate.review?.of !== task.id || candidate.state === "closed") continue;
        if (target === undefined || newerTask(candidate, target)) target = candidate;
      }
    }
    if (target === undefined) {
      throw new TaskStateError(`task "${id}" has no findings to dismiss`);
    }
    if (target.followUpsDismissed === true) return target;
    const next = changeTask(target, this.clock(), { followUpsDismissed: true });
    return saveTask(this.store, next, "tasks:findings-dismissed");
  }

  private cancelAutomaticRound(task: Task, now: number): void {
    if (task.review !== undefined) return;
    for (const candidate of taskMap(this.store).values()) {
      if (candidate.review?.of !== task.id) continue;
      if (candidate.reviewAutomatic !== true) continue;
      if (candidate.reviewCancelled === true) continue;
      if (candidate.reviewHandled === true) continue;
      if (candidate.state === "closed") continue;
      if (candidate.state === "done") {
        saveTask(
          this.store,
          changeTask(candidate, now, { reviewCancelled: true }),
          "tasks:review-stopped",
        );
        continue;
      }
      this.close(candidate.id);
    }
  }

  closeLinkTasks(id: string, except?: string): void {
    const task = this.requireTask(id);
    for (const candidate of taskMap(this.store).values()) {
      if ((candidate.treeOf !== id && !isReviewLinkTask(task, candidate)) || candidate.id === except) continue;
      if (candidate.state === "done" || candidate.state === "closed") continue;
      this.close(candidate.id);
    }
  }

  async runMerge(id: string): Promise<Task> {
    const queued = this.requireTask(id);
    if (queued.state === "queued" && mergesOnStart(queued)) {
      const now = this.clock();
      const started = changeTask(queued, now, {
        state: "working",
        step: "merge",
        reason: undefined,
        mergingRevision: queued.head,
        agent: undefined,
      });
      saveTask(this.store, started, "tasks:merge-start");
    }
    const task = this.requireWorkingStep(id, "merge");
    const merger = this.merge;
    if (merger === undefined) {
      throw new TaskStateError("no merger is configured for the tasks module");
    }
    const revision = task.mergingRevision ?? task.head;
    const controller = new AbortController();
    this.abortActive(id);
    this.active.set(id, controller);
    let committed = false;
    const commit = (): void => {
      if (committed) return;
      const current = this.requireTask(id);
      if (!this.mergeStillActive(current, controller, revision)) {
        throw new MergeCancelledError(`the merge of task "${id}" was cancelled`);
      }
      this.completeMerge(id, revision);
      committed = true;
    };
    let result;
    const wait: CheckWaitHooks = {
      onWait: (reason) => this.setWaitReason(id, controller, "merge", reason),
      onStart: () => this.clearWaitReason(id, controller, "merge"),
    };
    try {
      result = await Promise.resolve(merger.merge(task, controller.signal, commit, wait));
    } catch (error) {
      if (committed || controller.signal.aborted) return this.requireTask(id);
      throw error;
    } finally {
      if (this.active.get(id) === controller) this.active.delete(id);
    }
    const current = this.requireTask(id);
    if (result.ok) {
      if (committed) return current;
      if (!this.mergeStillActive(current, controller, revision)) return current;
      // A simple synchronous merger need not call commit; its resolution is the
      // commit point while the merge is still in progress.
      commit();
      return this.requireTask(id);
    }
    if (committed) return current;
    if (!this.mergeStillActive(current, controller, revision)) return current;
    const { notApproved } = result;
    if (notApproved !== undefined) return this.moveChain(id, "tasks:approval-stale", (at, now) => approvalWentStale(at, now, notApproved));
    return this.mergeConflicted(id, result.conflict, revision);
  }

  private applyCheckPassed(task: Task, changedByCheck?: boolean, commit?: string): Task {
    clearCheckWait(this.store, task.id);
    const now = this.clock();
    const ended = endOpenLink(task, now, "passed", {
      ...(commit === undefined ? {} : { commit }),
    });
    const passed = changeTask(ended, now, {
      checked: task.head,
      fails: 0,
      lastFailure: undefined,
      ...(changedByCheck === false ? { changed: false } : {}),
    });
    if (task.chainRun !== undefined) return this.moveChain(task.id, "tasks:check-passed", () => linkPassed(passed, now));
    if (passed.rules.doneBy === "checks") {
      if (!needsMerge(passed)) {
        const next = changeTask(passed, now, {
          state: "done",
          step: undefined,
          reason: undefined,
          result: passed.result ?? lastMessage(passed),
          agent: undefined,
          mergingRevision: undefined,
        });
        const saved = saveTask(this.store, next, "tasks:check-passed");
        this.leaveWorking(task.id);
        return saved;
      }
      const accepted = changeTask(passed, now, {
        accepted: true,
        acceptedBy: "itself",
      });
      const map = taskMap(this.store);
      map.set(task.id, accepted);
      if (this.mergeInProgress(accepted, map)) {
        const next = changeTask(accepted, now, {
          state: "queued",
          step: undefined,
          reason: "waiting to merge",
          agent: undefined,
          mergingRevision: undefined,
        });
        const saved = saveTask(this.store, next, "tasks:check-passed");
        this.leaveWorking(task.id);
        return saved;
      }
      const next = changeTask(accepted, now, {
        state: "working",
        step: "merge",
        reason: undefined,
        mergingRevision: passed.head,
        agent: undefined,
      });
      const saved = saveTask(this.store, next, "tasks:check-passed");
      this.leaveWorking(task.id);
      return saved;
    }
    const unchanged = doneUnchanged(passed);
    const next = changeTask(passed, now, {
      state: unchanged ? "done" : "pending",
      step: undefined,
      reason: unchanged ? undefined : WAITING_FOR_ACCEPTANCE,
      ...(unchanged ? { result: passed.result ?? lastMessage(passed) } : {}),
      agent: undefined,
      mergingRevision: undefined,
    });
    const saved = saveTask(this.store, next, "tasks:check-passed");
    this.leaveWorking(task.id);
    return saved;
  }

  private applyCheckWaiting(task: Task, reason: string, commit?: string): Task {
    const failure = requireText(reason, "check failure reason");
    const now = this.clock();
    const ended = endOpenLink(task, now, "failed", {
      ...(commit === undefined ? {} : { commit }),
    });
    const next = changeTask(ended, now, {
      state: "pending",
      step: undefined,
      reason: failure,
      agent: undefined,
      mergingRevision: undefined,
      failedRevision: task.head,
    });
    const saved = saveTask(this.store, next, "tasks:check-waiting");
    this.leaveWorking(task.id);
    return saved;
  }

  private applyCheckFailed(task: Task, reason: string, commit?: string): Task {
    clearCheckWait(this.store, task.id);
    const failure = requireText(reason, "check failure reason");
    const now = this.clock();
    const fails = task.fails + 1;
    const base = changeTask(task, now, {
      fails,
      lastFailure: failure,
      failures: (task.failures ?? 0) + 1,
      failedRevision: task.head,
    });
    const waits = `check failed ${fails} times: ${failure}`;
    if (task.chainRun !== undefined) {
      return this.moveChain(task.id, "tasks:check-failed", (_at, time, limit) => chainFailed(base, { reason: waits, commit }, time, limit));
    }
    if (fails >= this.maxCheckFailures) {
      const next = changeTask(base, now, {
        state: "pending",
        step: undefined,
        reason: waits,
        agent: undefined,
        mergingRevision: undefined,
      });
      const saved = saveTask(
        this.store,
        linkFailedCheck(task, next, now, commit),
        "tasks:check-failed",
      );
      this.leaveWorking(task.id);
      return saved;
    }
    const again = task.prepareAgain === true;
    if (task.checkUnplaced === true) {
      // It held no place at its check, so it waits for one, as after a review.
      const queued = changeTask(base, now, {
        state: "queued",
        step: again ? "prepare" : undefined,
        reason: undefined,
        agent: undefined,
        mergingRevision: undefined,
        prepareCancelled: undefined,
      });
      const map = taskMap(this.store);
      map.set(task.id, queued);
      const waiting = this.refreshDependencyState(linkFailedCheck(task, queued, now, commit), map, now);
      const saved = saveTask(this.store, waiting, "tasks:check-failed");
      this.leaveWorking(task.id);
      return saved;
    }
    const next = changeTask(base, now, {
      state: "working",
      step: again ? "prepare" : "work",
      reason: undefined,
      mergingRevision: undefined,
      ...(again ? { prepareRun: task.prepareRun + 1, prepareCancelled: undefined } : {}),
    });
    return saveTask(
      this.store,
      linkFailedCheck(task, next, now, commit),
      "tasks:check-failed",
    );
  }

  private refreshDependencyState(
    task: Task,
    map: ReadonlyMap<string, Task>,
    now: number,
    afterChanged = false,
  ): Task {
    if (task.state === "queued") {
      const unserved = this.unservedReason(task);
      if (unserved !== undefined) {
        return changeTask(task, now, { reason: unserved });
      }
      const closed = unwaivedClosedAfter(task, map);
      if (closed.length > 0) {
        return changeTask(task, now, {
          state: "pending",
          step: undefined,
          reason: closedReason(task, closed),
          mergingRevision: undefined,
        });
      }
      return changeTask(task, now, { reason: queuedReason(task, map, now) });
    }
    if (task.state === "pending") {
      const closed = unwaivedClosedAfter(task, map);
      const closedReasonShown = task.reason?.startsWith("after task ") === true;
      if (closed.length > 0) {
        const reason = closedReason(task, closed);
        if (closedReasonShown && task.reason === reason) return task;
        return changeTask(task, now, {
          state: "pending",
          step: undefined,
          reason,
          mergingRevision: undefined,
        });
      }
      if (afterChanged && closedReasonShown) {
        // It had come to the person link: the person is asked again.
        if (personLinkAt(task) !== undefined && task.links !== undefined) return waitForPerson(task, now);
        return changeTask(task, now, {
          state: "queued",
          step: undefined,
          reason: this.queuedReasonFor(task, map, now),
          mergingRevision: undefined,
        });
      }
    }
    return task;
  }

  private prepareOutcomeApplies(task: Task, run: number | undefined): boolean {
    if (run !== undefined) return run === task.prepareRun;
    return task.prepareCancelled !== true;
  }

  private requireTask(id: string): Task {
    const task = readTask(this.store, id);
    if (task === undefined) throw new TaskNotFoundError(id);
    return task;
  }

  private placesFor(queue: string, task?: Task): number | undefined {
    if (task !== undefined) {
      const configured = this.queueConfigFor(task);
      if (configured !== undefined) return configured.places;
    }
    const places = this.queueCapacities[queue];
    if (places === undefined) return undefined;
    if (!Number.isInteger(places) || places < 1) {
      throw new TaskRuleError(`queue "${queue}" places must be a positive integer`);
    }
    return places;
  }

  private usedPlaces(
    queue: string,
    map?: ReadonlyMap<string, Task>,
    task?: Task,
  ): number {
    const tasks =
      map === undefined
        ? this.list({ queue })
        : [...map.values()].filter((item) => item.rules.queue === queue);
    const scoped =
      task === undefined
        ? tasks
        : tasks.filter(
            (item) =>
              item.owner.type === task.owner.type && item.owner.id === task.owner.id,
          );
    return scoped.filter((item) => this.takesPlace(item)).length;
  }

  private mergeInProgress(
    task: Task,
    map: ReadonlyMap<string, Task>,
  ): boolean {
    if (task.owner.type !== "project") return false;
    for (const other of map.values()) {
      if (other.id === task.id) continue;
      if (other.owner.type !== "project" || other.owner.id !== task.owner.id) continue;
      if (other.state === "working" && other.step === "merge") return true;
    }
    return false;
  }

  private placementDecision(
    task: Task,
    map: ReadonlyMap<string, Task>,
  ):
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly reason: string;
        readonly blockedBy: "queue" | "agent";
      } {
    const unserved = this.unservedReason(task);
    if (unserved !== undefined) {
      return { ok: false, reason: unserved, blockedBy: "queue" };
    }
    if (mergesOnStart(task) || startsWithoutPlace(task) || this.startsAtUnplacedCheck(task)) return { ok: true };
    if (this.queueConfigFor(task) === undefined) {
      const settings = this.settingsFor(task);
      return {
        ok: false,
        reason:
          settings === undefined
            ? `queue "${task.rules.queue}" has no settings`
            : `queue "${task.rules.queue}" is not in the project settings`,
        blockedBy: "queue",
      };
    }
    const places = this.placesFor(task.rules.queue, task);
    if (places !== undefined && this.usedPlaces(task.rules.queue, map, task) >= places) {
      return { ok: false, reason: fullQueueReason(task.rules.queue), blockedBy: "queue" };
    }
    const configured = this.queueConfigFor(task);
    if (configured !== undefined && configured.agents.length === 0) {
      return {
        ok: false,
        reason: `queue "${task.rules.queue}" has no agents`,
        blockedBy: "queue",
      };
    }
    const entries = this.agentEntriesFor(task);
    if (entries === undefined && task.model !== undefined) {
      return { ok: false, reason: this.noModelAgentReason(task), blockedBy: "agent" };
    }
    if (entries !== undefined) {
      if (entries.length === 0) {
        return { ok: false, reason: this.noModelAgentReason(task), blockedBy: "agent" };
      }
      const agents = entries.map((entry) => entry.agent);
      if (!agents.some((agent) => this.limiter.hasRoom(agent))) {
        return {
          ok: false,
          reason: this.agentWaitReason(task, agents),
          blockedBy: "agent",
        };
      }
    }
    return { ok: true };
  }

  private agentWaitReason(task: Task, agents: readonly string[]): string {
    const first = agents[0];
    if (first === undefined) return `waiting for a place in queue "${task.rules.queue}"`;
    const detail = waitingLine(
      first,
      this.limiter.used(first),
      this.limiter.limitOf(first),
      this.limiter.holders(first),
    );
    return `waiting for an agent in queue "${task.rules.queue}": ${detail}`;
  }

  private noModelAgentReason(task: Task): string {
    const allowed = queueAllowedModels(this.queueConfigFor(task));
    const list = allowed.length === 0 ? "none" : allowed.join(", ");
    return `no agent in queue "${task.rules.queue}" allows model "${task.model ?? ""}"; allowed models: ${list}`;
  }

  private acquireAgent(
    task: Task,
  ): { readonly agent: string; readonly model?: string | undefined } | undefined {
    const entries = this.agentEntriesFor(task);
    if (entries === undefined) return undefined;
    if (entries.length === 0) {
      throw new TaskStartRefusedError(this.noModelAgentReason(task), "agent");
    }
    const all = this.queueAgentsOf(task);
    for (const entry of entries) {
      const place = this.limiter.tryAcquire(entry.agent, { holder: task.id });
      if (place !== undefined) {
        this.agentPlaces.set(task.id, place);
        const model = this.modelForAgent(task, entry.agent, all);
        return {
          agent: entry.agent,
          ...(model === undefined ? {} : { model }),
        };
      }
    }
    throw new TaskStartRefusedError(
      this.agentWaitReason(
        task,
        entries.map((entry) => entry.agent),
      ),
      "agent",
    );
  }

  private stopTaskSession(id: string): void {
    const place = this.agentPlaces.get(id);
    if (place === undefined) return;
    void stopAgentPlace(place).catch(() => undefined);
  }

  workWaits(id: string, reason: string | undefined): void {
    const task = readTask(this.store, id);
    if (task === undefined || task.state !== "working" || task.step !== "work" || task.reason === reason) return;
    saveTask(this.store, changeTask(task, this.clock(), { reason }), "tasks:waiting");
  }

  private setWaitReason(
    id: string,
    controller: AbortController,
    step: "check" | "merge",
    reason: string,
  ): void {
    if (this.active.get(id) !== controller) return;
    const task = readTask(this.store, id);
    if (task === undefined || task.state !== "working" || task.step !== step) return;
    if (task.reason === reason) return;
    saveTask(
      this.store,
      changeTask(task, this.clock(), { reason }),
      "tasks:waiting",
    );
  }

  private clearWaitReason(
    id: string,
    controller: AbortController,
    step: "check" | "merge",
  ): void {
    if (this.active.get(id) !== controller) return;
    const task = readTask(this.store, id);
    if (
      task === undefined ||
      task.state !== "working" ||
      task.step !== step ||
      task.reason === undefined
    ) {
      return;
    }
    saveTask(
      this.store,
      changeTask(task, this.clock(), { reason: undefined }),
      "tasks:waiting",
    );
  }

  /** Whether the task counts against its queue's places now: a wait for a quiet machine does not (D3). */
  private takesPlace(task: Task): boolean {
    if (!holdsPlace(task)) return false;
    if (task.step !== "check" || this.placedAgain.has(task.id)) return true;
    return readCheckWait(this.store, task.id)?.revision !== task.head;
  }

  private releaseForQuiet(id: string, controller: AbortController): void {
    if (this.active.get(id) !== controller) return;
    this.placedAgain.delete(id);
    const task = readTask(this.store, id);
    if (task === undefined || task.state !== "working" || task.step !== "check") return;
    // The fact this writes is what lets a queued task start in the freed place.
    saveTask(this.store, changeTask(task, this.clock(), { reason: undefined }), "tasks:waiting");
  }

  /** Takes a queue place for a check's second run, waiting while the queue is full. */
  private placeAgain(id: string, controller: AbortController): Promise<boolean> {
    return new Promise((resolve) => {
      const finish = (placed: boolean): void => {
        this.placeWaits.delete(look);
        controller.signal.removeEventListener("abort", cancel);
        resolve(placed);
      };
      const cancel = (): void => finish(false);
      const look = (): void => {
        const task = readTask(this.store, id);
        if (task === undefined || task.state !== "working" || task.step !== "check") return cancel();
        const places = this.placesFor(task.rules.queue, task);
        if (places !== undefined && this.usedPlaces(task.rules.queue, undefined, task) >= places) {
          this.setWaitReason(id, controller, "check", fullQueueReason(task.rules.queue));
          return;
        }
        this.placedAgain.add(id);
        this.clearWaitReason(id, controller, "check");
        finish(true);
      };
      if (controller.signal.aborted) return cancel();
      controller.signal.addEventListener("abort", cancel, { once: true });
      this.placeWaits.add(look);
      look();
    });
  }

  private leaveWorking(id: string): void {
    const place = this.agentPlaces.get(id);
    if (place === undefined) return;
    this.stopTaskSession(id);
    if (agentPlaceClaimed(place)) {
      if (!place.held) this.agentPlaces.delete(id);
      return;
    }
    place.release();
    this.agentPlaces.delete(id);
  }

  private assertDependenciesDone(task: Task): void {
    const map = taskMap(this.store);
    const closed = unwaivedClosedAfter(task, map);
    if (closed.length > 0) {
      throw new TaskStateError(`task "${task.id}" cannot finish: ${closedReason(task, closed)}`);
    }
    const waiting = unfinishedAfter(task, map);
    if (waiting.length > 0) {
      throw new TaskStateError(
        `task "${task.id}" cannot finish: waiting for tasks: ${waiting.join(", ")}`,
      );
    }
  }

  private mergeStillActive(
    task: Task,
    controller: AbortController,
    revision: number,
  ): boolean {
    return (
      !controller.signal.aborted &&
      task.state === "working" &&
      task.step === "merge" &&
      task.mergingRevision === revision &&
      task.head === revision
    );
  }

  private requireWorkingStep(id: string, step: Task["step"]): Task {
    const task = this.requireTask(id);
    if (task.state !== "working" || task.step !== step) {
      throw new TaskStateError(
        `task "${id}" is not working at step ${step ?? "none"}`,
      );
    }
    return task;
  }

  private abortActive(id: string): void {
    const controller = this.active.get(id);
    if (controller === undefined) return;
    controller.abort();
    this.active.delete(id);
    this.placedAgain.delete(id);
  }
}

/** Opens the tasks module on a store. */
export function openTasks(options: TasksOptions): Tasks {
  if (!isRecord(options)) throw new TaskRuleError("openTasks needs an options object");
  if (options.store === undefined) throw new TaskRuleError("openTasks needs a store");
  return new TaskService(options);
}

/** The projects module and queue code can call this to check a task's fields. */
export function assertTaskOwner(owner: unknown): asserts owner is TaskOwner {
  assertOwner(owner);
}
