/**
 * The tasks module on the store: a task's fields, rules, five states and
 * fixed steps (ADR 0002 D3 to D7). Queues and starting (D8) and the projects
 * module call these operations; the checks and merge ports are faked in tests
 * and supplied by projects later.
 */

import { isRecord } from "../platform/support.ts";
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
import { saveTask, readTask, readTasks, taskMap } from "./persistence.ts";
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
  isStartDue,
  normalizeAfter,
  startDueAt,
} from "./rules.ts";
import type {
  OpenTaskInput,
  StartDecision,
  StartOptions,
  Task,
  TaskAcceptActor,
  TaskCheckRunner,
  TaskDoneRule,
  TaskFilter,
  TaskMerger,
  TaskOwner,
  TaskRuleChanges,
  TaskRuleInput,
  TaskRules,
  TaskStart,
  Tasks,
  TasksOptions,
  WorkResult,
} from "./types.ts";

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

function normalizeRules(input: TaskRuleInput, label = "rules"): NormalizedRules {
  if (!isRecord(input)) throw new TaskRuleError(`${label} must be an object`);
  const queue = requireText(input.queue, `${label}.queue`);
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

function lastMessage(task: Task): string {
  const last = task.messages[task.messages.length - 1];
  return last?.text ?? "";
}

function needsMerge(task: Task): boolean {
  return task.owner.type === "project" && task.changed !== false;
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

function queuedReason(
  task: Task,
  map: ReadonlyMap<string, Task>,
  now: number,
): string {
  const waiting = unfinishedAfter(task, map);
  if (waiting.length > 0) return `waiting for tasks: ${waiting.join(", ")}`;
  if (!isStartDue(task, now)) return `starts at ${startDueAt(task) ?? now}`;
  return `waiting for a place in queue "${task.rules.queue}"`;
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
  return { ...task, ...changes, updatedAt: now };
}

class TaskService implements Tasks {
  private readonly store: Store;
  private readonly clock: () => number;
  private readonly generateId: () => string;
  private readonly maxCheckFailures: number;
  private readonly checks: TaskCheckRunner | undefined;
  private readonly merge: TaskMerger | undefined;
  private readonly queueCapacities: Readonly<Record<string, number>>;
  private readonly active = new Map<string, AbortController>();

  constructor(options: TasksOptions) {
    this.store = options.store;
    this.clock = options.clock ?? Date.now;
    this.generateId =
      options.newId ??
      (() => `task-${crypto.randomUUID()}`);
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
  }

  open(input: OpenTaskInput): Task {
    if (!isRecord(input)) throw new TaskRuleError("open needs a task input object");
    assertOwner(input.owner);
    assertOpener(input.opener);
    const message = requireText(input.message, "message");
    const rules = normalizeRules(input.rules);
    const now = this.clock();
    const map = taskMap(this.store);
    let id: string;
    if (input.id !== undefined) {
      assertName(input.id, "task id");
      if (map.has(input.id)) {
        throw new TaskRuleError(`task "${input.id}" already exists`);
      }
      id = input.id;
    } else {
      id = this.generateId();
      if (map.has(id)) {
        do {
          id = this.generateId();
        } while (map.has(id));
      }
    }
    assertAfterExists(rules.after, (dep) => map.has(dep));
    const task: Task = {
      id,
      owner: input.owner,
      opener: input.opener,
      rules,
      state: "queued",
      messages: [{ text: message, time: now }],
      head: 0,
      checked: -1,
      merged: -1,
      fails: 0,
      waived: [],
      accepted: false,
      prepareRun: 0,
      createdAt: now,
      updatedAt: now,
    };
    const initial = this.refreshDependencyState(task, map, now);
    return saveTask(this.store, initial, "tasks:open");
  }

  get(id: string): Task | undefined {
    return readTask(this.store, id);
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
    if (queue !== task.rules.queue && task.state === "working") {
      const places = this.placesFor(queue);
      if (places !== undefined && this.usedPlaces(queue, map) >= places) {
        throw new TaskStartRefusedError(`queue "${queue}" is full`, "queue");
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
      this.abortActive(id);
      const invalidated = changeTask(changed, now, {
        checked: -1,
        fails: 0,
        lastFailure: undefined,
        accepted: false,
        acceptedBy: undefined,
        mergingRevision: undefined,
      });
      if (changed.state === "pending") {
        const closed = unwaivedClosedAfter(changed, map);
        const waiting = unfinishedAfter(changed, map);
        if (closed.length > 0) {
          changed = changeTask(invalidated, now, {
            state: "pending",
            step: undefined,
            reason: closedReason(changed, closed),
          });
        } else if (waiting.length > 0) {
          changed = changeTask(invalidated, now, {
            state: "queued",
            step: changed.head > 0 ? "check" : undefined,
            reason: `waiting for tasks: ${waiting.join(", ")}`,
          });
        } else if (changed.head === 0) {
          changed = changeTask(invalidated, now, {
            state: "queued",
            step: undefined,
            reason: queuedReason(changed, map, now),
          });
        } else {
          const queued = changeTask(invalidated, now, {
            state: "queued",
            step: "check",
            reason: "checks changed, run again",
          });
          const decision = this.startDecision(queued, map, now);
          if (decision.ok) {
            changed = this.startTransition(
              queued,
              now,
              {},
              "checks changed, run again",
            );
          } else if (decision.blockedBy === "closed") {
            changed = changeTask(invalidated, now, {
              state: "pending",
              step: undefined,
              reason: decision.reason,
            });
          } else if (decision.blockedBy === "queue") {
            changed = queued;
          } else {
            changed = changeTask(queued, now, { reason: decision.reason });
          }
        }
      } else if (
        changed.state === "working" &&
        (changed.step === "check" || changed.step === "merge")
      ) {
        changed = changeTask(invalidated, now, { step: "check", reason: undefined });
      } else if (changed.state === "queued") {
        const waitingAtCheck =
          changed.head > 0 && (changed.accepted || changed.step === "check");
        changed = changeTask(invalidated, now, {
          step: waitingAtCheck ? "check" : undefined,
        });
      } else {
        changed = invalidated;
      }
    }
    return saveTask(this.store, changed, "tasks:rules");
  }

  setAfter(id: string, after: readonly string[]): Task {
    return this.updateRules(id, { after });
  }

  reply(id: string, text: string): Task {
    const task = this.requireTask(id);
    const message = requireText(text, "reply");
    const now = this.clock();
    const withMessage = changeTask(task, now, {
      messages: [...task.messages, { text: message, time: now }],
      fails: 0,
      lastFailure: undefined,
      result: undefined,
      accepted: false,
      acceptedBy: undefined,
    });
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
        rules: {
          after: [task.id],
          queue: task.rules.queue,
          checks: task.rules.checks,
          doneBy: task.rules.doneBy,
          openerAuthorised: task.rules.openerAuthorised,
        },
      });
    }
    this.abortActive(id);
    if (task.state === "working") {
      const preparing = task.step === "prepare" || task.prepareAgain === true;
      const next = changeTask(withMessage, now, {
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
      return saveTask(this.store, next, "tasks:reply");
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
        mergingRevision: undefined,
      });
      const next = this.refreshDependencyState(waivedTask, map, now);
      return saveTask(this.store, next, "tasks:reply");
    }
    // A pending task holds no place (D8): it goes back to its queue and waits
    // for a place before it works on the new message.
    const queued = changeTask(withMessage, now, {
      state: "queued",
      step: undefined,
      reason: undefined,
      mergingRevision: undefined,
    });
    const next = this.refreshDependencyState(queued, map, now);
    return saveTask(this.store, next, "tasks:reply");
  }

  close(id: string): Task {
    const task = this.requireTask(id);
    if (task.state === "done" || task.state === "closed") {
      throw new TaskStateError(`task "${id}" is already ${task.state}`);
    }
    this.abortActive(id);
    const now = this.clock();
    const closed = changeTask(task, now, {
      state: "closed",
      reason: undefined,
      step: undefined,
      mergingRevision: undefined,
    });
    const saved = saveTask(this.store, closed, "tasks:closed");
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
      const next = changeTask(candidate, now, {
        state: "pending",
        reason: closedReason(candidate, closedIds),
        step: undefined,
        mergingRevision: undefined,
      });
      saveTask(this.store, next, "tasks:dependency-closed");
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
    const places = this.placesFor(task.rules.queue);
    if (places !== undefined && this.usedPlaces(task.rules.queue, map) >= places) {
      return {
        ok: false,
        reason: `queue "${task.rules.queue}" is full`,
        blockedBy: "queue",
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
    const merging = task.accepted && task.checked === task.head && needsMerge(task);
    const step = merging
      ? "merge"
      : task.step === "check" && !merging
        ? "check"
        : options.prepare === true
          ? "prepare"
          : "work";
    const preparing = step === "prepare";
    return changeTask(task, now, {
      state: "working",
      step,
      reason,
      mergingRevision: merging ? task.head : undefined,
      ...(preparing
        ? { prepareRun: task.prepareRun + 1, prepareCancelled: undefined }
        : { prepareCancelled: undefined }),
    });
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
    assertName(queue, "queue");
    const queued = this.list({ queue, state: "queued" }).slice().sort((left, right) => {
      if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
    for (const task of queued) {
      const decision = this.canStart(task.id, {
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      if (decision.ok) {
        return this.start(task.id, {
          ...(options.now === undefined ? {} : { now: options.now }),
          ...(options.prepare === undefined ? {} : { prepare: options.prepare }),
        });
      }
      if (decision.blockedBy === "queue") return undefined;
    }
    return undefined;
  }

  queuePlacesUsed(queue: string): number {
    assertName(queue, "queue");
    return this.list({ queue }).filter((task) => task.state === "working").length;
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
    return saveTask(this.store, next, "tasks:prepared");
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
      mergingRevision: undefined,
      prepareCancelled: undefined,
      prepareAgain: undefined,
    });
    return saveTask(this.store, next, "tasks:prepare-nothing");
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
      messages: [...task.messages, { text, time: now }],
    });
    return saveTask(this.store, next, "tasks:prepare-conflict");
  }

  restartPrepare(id: string): Task {
    const task = this.requireTask(id);
    if (task.state !== "working") {
      throw new TaskStateError(`task "${id}" is ${task.state}, not working`);
    }
    const now = this.clock();
    const next = changeTask(task, now, {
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
    const next = changeTask(task, now, {
      head: task.head + 1,
      step: "check",
      reason: undefined,
      mergingRevision: undefined,
      changed: accumulatedChanged(task.changed, result.changed),
      result: result.result,
    });
    return saveTask(this.store, next, "tasks:work-finished");
  }

  checkPassed(id: string, revision?: number): Task {
    const task = this.requireWorkingStep(id, "check");
    if (revision !== undefined && revision !== task.head) {
      throw new TaskStateError(
        `check result is for revision ${revision}, but the task is at ${task.head}`,
      );
    }
    return this.applyCheckPassed(task);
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
    const task = this.requireWorkingStep(id, "check");
    const runner = this.checks;
    if (runner === undefined) {
      throw new TaskStateError("no check runner is configured for the tasks module");
    }
    const revision = task.head;
    const controller = new AbortController();
    this.abortActive(id);
    this.active.set(id, controller);
    let result;
    try {
      result = await Promise.resolve(runner.run(task, controller.signal));
    } catch (error) {
      if (controller.signal.aborted) return this.requireTask(id);
      throw error;
    } finally {
      if (this.active.get(id) === controller) this.active.delete(id);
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
    if (result.passed) return this.applyCheckPassed(current);
    return this.applyCheckFailed(current, result.reason ?? "checks failed");
  }

  accept(id: string, by: TaskAcceptActor): Task {
    if (by !== "person" && by !== "opener") {
      throw new TaskRuleError('an acceptance must come from "person" or "opener"');
    }
    const task = this.requireTask(id);
    if (task.state !== "pending") {
      throw new TaskStateError(`task "${id}" is ${task.state}, not pending`);
    }
    if (task.head === 0 || task.checked !== task.head) {
      throw new TaskStateError(`task "${id}" has not passed its checks on the latest work`);
    }
    if (by === "opener" && !task.rules.openerAuthorised) {
      throw new TaskAuthorisationError(
        `the opener is not authorised to accept task "${id}" as done`,
      );
    }
    this.assertDependenciesDone(task);
    const now = this.clock();
    const accepted = changeTask(task, now, {
      accepted: true,
      acceptedBy: by,
      reason: undefined,
    });
    if (!needsMerge(accepted)) {
      const next = changeTask(accepted, now, {
        state: "done",
        step: undefined,
        result: accepted.result ?? lastMessage(accepted),
        mergingRevision: undefined,
      });
      return saveTask(this.store, next, "tasks:accepted");
    }
    const places = this.placesFor(accepted.rules.queue);
    if (places !== undefined && this.usedPlaces(accepted.rules.queue) >= places) {
      const map = taskMap(this.store);
      const queued = changeTask(accepted, now, {
        state: "queued",
        step: undefined,
        reason: queuedReason(accepted, map, now),
        mergingRevision: undefined,
      });
      return saveTask(this.store, queued, "tasks:accepted-waiting");
    }
    const next = changeTask(accepted, now, {
      state: "working",
      step: "merge",
      mergingRevision: accepted.head,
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
    if (task.checked !== task.head) {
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
      state: "done",
      step: undefined,
      reason: undefined,
      mergingRevision: undefined,
    });
    return saveTask(this.store, next, "tasks:merged");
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
    const again = task.prepareAgain === true;
    const next = changeTask(task, now, {
      state: "working",
      step: again ? "prepare" : "work",
      reason: undefined,
      mergingRevision: undefined,
      ...(again ? { prepareRun: task.prepareRun + 1, prepareCancelled: undefined } : {}),
      messages: [...task.messages, { text, time: now }],
    });
    return saveTask(this.store, next, "tasks:merge-conflict");
  }

  async runMerge(id: string): Promise<Task> {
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
    try {
      result = await Promise.resolve(merger.merge(task, controller.signal, commit));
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
    return this.mergeConflicted(id, result.conflict, revision);
  }

  private applyCheckPassed(task: Task): Task {
    const now = this.clock();
    const passed = changeTask(task, now, {
      checked: task.head,
      fails: 0,
      lastFailure: undefined,
    });
    if (passed.rules.doneBy === "checks") {
      if (!needsMerge(passed)) {
        const next = changeTask(passed, now, {
          state: "done",
          step: undefined,
          reason: undefined,
          result: passed.result ?? lastMessage(passed),
          mergingRevision: undefined,
        });
        return saveTask(this.store, next, "tasks:check-passed");
      }
      const next = changeTask(passed, now, {
        state: "working",
        step: "merge",
        reason: undefined,
        accepted: true,
        acceptedBy: "itself",
        mergingRevision: passed.head,
      });
      return saveTask(this.store, next, "tasks:check-passed");
    }
    const next = changeTask(passed, now, {
      state: "pending",
      step: undefined,
      reason: "waiting for acceptance",
      mergingRevision: undefined,
    });
    return saveTask(this.store, next, "tasks:check-passed");
  }

  private applyCheckFailed(task: Task, reason: string): Task {
    const failure = requireText(reason, "check failure reason");
    const now = this.clock();
    const fails = task.fails + 1;
    const base = changeTask(task, now, {
      fails,
      lastFailure: failure,
    });
    if (fails >= this.maxCheckFailures) {
      const next = changeTask(base, now, {
        state: "pending",
        step: undefined,
        reason: `check failed ${fails} times: ${failure}`,
        mergingRevision: undefined,
      });
      return saveTask(this.store, next, "tasks:check-failed");
    }
    const again = task.prepareAgain === true;
    const next = changeTask(base, now, {
      state: "working",
      step: again ? "prepare" : "work",
      reason: undefined,
      mergingRevision: undefined,
      ...(again ? { prepareRun: task.prepareRun + 1, prepareCancelled: undefined } : {}),
    });
    return saveTask(this.store, next, "tasks:check-failed");
  }

  private refreshDependencyState(
    task: Task,
    map: ReadonlyMap<string, Task>,
    now: number,
    afterChanged = false,
  ): Task {
    if (task.state === "queued") {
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
        return changeTask(task, now, {
          state: "queued",
          step: undefined,
          reason: queuedReason(task, map, now),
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

  private placesFor(queue: string): number | undefined {
    const places = this.queueCapacities[queue];
    if (places === undefined) return undefined;
    if (!Number.isInteger(places) || places < 1) {
      throw new TaskRuleError(`queue "${queue}" places must be a positive integer`);
    }
    return places;
  }

  private usedPlaces(queue: string, map?: ReadonlyMap<string, Task>): number {
    const tasks =
      map === undefined
        ? this.list({ queue })
        : [...map.values()].filter((task) => task.rules.queue === queue);
    return tasks.filter((task) => task.state === "working").length;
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
