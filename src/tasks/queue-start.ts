/**
 * Starting a queued task (ADR 0002 D3, D8): whether every rule to start holds,
 * the first line that says why not, which task of a queue goes first, and the
 * change that makes a queued task a working one. `tasks.ts` uses that change
 * too, for a pending task whose checks run again. Nothing else makes a queued
 * task work.
 */

import type { Store } from "../store/index.ts";
import { TaskStartRefusedError, TaskStateError } from "./errors.ts";
import { beginStepLink, preparedReadOnly, startsWithoutPlace, usedWorkTree } from "./links.ts";
import { personLinkAt, waitForPerson } from "./person-link.ts";
import { saveTask, taskMap } from "./persistence.ts";
import { assertName, isStartDue, startDueAt } from "./rules.ts";
import type { TaskView } from "./task-index.ts";
import type { StartDecision, StartOptions, Task, TaskOwner } from "./types.ts";
import { changeTask, listTasks, requireTask } from "./task-record.ts";
import {
  closedReason,
  isRepeatTemplate,
  mergeInProgress,
  mergesOnStart,
  repeatTemplateReason,
  unfinishedAfter,
  unwaivedClosedAfter,
} from "./task-waits.ts";
import { compareQueueTasks, queueOrderKey } from "./queue-places.ts";
import type { RunningChecks } from "./running-checks.ts";
import type { QueuePlaces } from "./queue-places.ts";

export class QueueStart {
  private frontCounter = 0;

  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
    private readonly places: QueuePlaces,
    private readonly running: RunningChecks,
  ) {}

  moveToFront(id: string): Task {
    const task = requireTask(this.store, id);
    if (task.state === "done" || task.state === "closed") {
      throw new TaskStateError(`task "${id}" is ${task.state} and cannot move to the front`);
    }
    const maxFront = listTasks(this.store).reduce(
      (max, item) => Math.max(max, item.queueFront ?? 0),
      0,
    );
    this.frontCounter = Math.max(this.frontCounter, maxFront) + 1;
    const now = this.clock();
    const moved = changeTask(task, now, { queueFront: this.frontCounter });
    return saveTask(this.store, moved, "tasks:front");
  }

  canStart(id: string, options: StartOptions = {}): StartDecision {
    const task = requireTask(this.store, id);
    const map = taskMap(this.store);
    const now = options.now ?? this.clock();
    return this.startDecision(task, map, now);
  }

  startDecision(
    task: Task,
    map: TaskView,
    now: number,
  ): StartDecision {
    if (task.state !== "queued") {
      return {
        ok: false,
        reason: `task is ${task.state}`,
        blockedBy: "state",
      };
    }
    const unserved = this.places.unservedReason(task);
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
      if (mergeInProgress(task, map)) {
        return { ok: false, reason: "waiting to merge", blockedBy: "merge" };
      }
      return { ok: true };
    }
    if (startsWithoutPlace(task) || this.places.startsAtUnplacedCheck(task)) return { ok: true };
    const placement = this.places.placementDecision(task, map);
    if (!placement.ok) {
      return {
        ok: false,
        reason: placement.reason,
        blockedBy: placement.blockedBy,
      };
    }
    return { ok: true };
  }

  startTransition(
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
    this.places.leaveWorking(task.id);
    const unplaced = step === "check" && this.places.checksTakePlaces(task);
    const acquired = merging || unplaced || startsWithoutPlace(task) ? undefined : this.places.acquireAgent(task);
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
    const task = requireTask(this.store, id);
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
    return this.startNow(task, now, options);
  }

  // The one write that makes a queued task work; `runMerge` in `tasks.ts` asks for it for a merge in one batch with others.
  startNow(task: Task, now: number, options: StartOptions = {}): Task {
    return saveTask(this.store, this.startTransition(task, now, options, undefined), "tasks:start");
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
    const queued = listTasks(this.store, { queue, state: "queued" })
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
      const current = requireTask(this.store, task.id);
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

  startQueued(
    now?: number,
    scope: { readonly owner?: TaskOwner | undefined; readonly prepare?: boolean | undefined } = {},
  ): readonly Task[] {
    // A check that waits for its place again is ahead of the queued tasks.
    this.running.lookForPlaces();
    const started: Task[] = [];
    const groups = new Set<string>();
    const filter = scope.owner === undefined ? {} : { owner: scope.owner };
    for (const task of listTasks(this.store, { ...filter, state: "queued" })) {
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
}
