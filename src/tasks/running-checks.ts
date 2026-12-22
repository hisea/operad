/**
 * The checks and merges that run now (ADR 0002 D3, D8): one command run at most
 * for each task, how it is stopped, what it says while it waits, and the queue
 * place a check gives up or takes again. The one owner of the runs' stop signals.
 *
 * It writes the waiting reason of a task at its check or merge step, and the
 * changes a check's place makes: a task that has to wait for a place goes back
 * to its queue from here. How a run's result changes the task is `tasks.ts`.
 */

import type { Store } from "../store/index.ts";
import { endOpenLink, startsWithoutPlace } from "./links.ts";
import { saveTask, readTask, taskMap } from "./persistence.ts";
import { fullQueueReason } from "./rules.ts";
import type { Task, CheckWaitHooks } from "./types.ts";
import { changeTask } from "./task-record.ts";
import { compareQueueTasks, holdsPlace, type QueuePlaces } from "./queue-places.ts";

export class RunningChecks {
  private readonly active = new Map<string, AbortController>();
  /** Looks for a free queue place, for each check that waits to take one again. */
  private readonly placeWaits = new Set<() => void>();
  /** The check runs that have taken a place for a command of theirs. */
  private readonly begunChecks = new WeakSet<AbortController>();

  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
    private readonly places: QueuePlaces,
  ) {}

  /** The stop signal of a run that begins now; an earlier run of the task is stopped. */
  begin(id: string): AbortController {
    const controller = new AbortController();
    this.abortActive(id);
    this.active.set(id, controller);
    return controller;
  }

  /** A run ended by itself; one that was stopped is gone already. */
  end(id: string, controller: AbortController): void {
    if (this.active.get(id) === controller) {
      this.active.delete(id);
      this.places.placedAgain.delete(id);
    }
  }

  /** What a check run tells its task while it waits for a place and when it starts. */
  checkHooks(task: Task, controller: AbortController): CheckWaitHooks {
    const id = task.id;
    return {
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
  }

  mergeHooks(id: string, controller: AbortController): CheckWaitHooks {
    return {
      onWait: (reason) => this.setWaitReason(id, controller, "merge", reason),
      onStart: () => this.clearWaitReason(id, controller, "merge"),
    };
  }

  /** Lets each check that waits for its place again look whether one is free. */
  lookForPlaces(): void {
    for (const look of [...this.placeWaits]) look();
  }

  /**
   * A check still waiting for places its commands no longer have leaves the line,
   * and its task takes its queue place again. A check that runs keeps what it
   * started with.
   */
  decideWaitingChecks(): void {
    const waiting: Task[] = [];
    for (const [id, controller] of this.active) {
      const task = readTask(this.store, id);
      if (task?.state !== "working" || task.step !== "check" || task.checkUnplaced !== true) continue;
      if (!this.begunChecks.has(controller)) waiting.push(task);
    }
    for (const task of waiting.sort(compareQueueTasks)) {
      if (this.places.settingsFor(task) === undefined || this.places.checksTakePlaces(task)) continue;
      this.abortActive(task.id);
      this.decideCheckPlace(task);
    }
  }

  /** Decides again, for a check about to start, whether its task holds a place of its queue. */
  decideCheckPlace(task: Task): Task {
    if (startsWithoutPlace(task) || this.places.settingsFor(task) === undefined) return task;
    const unplaced = this.places.checksTakePlaces(task);
    if (unplaced === (task.checkUnplaced === true)) return task;
    if (unplaced) {
      const saved = saveTask(this.store, this.places.enterCheck(task), "tasks:check-unplaced");
      this.places.leaveWorking(task.id);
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
    const decision = this.places.placementDecision(queued, taskMap(this.store));
    if (!decision.ok) {
      const waiting = changeTask(endOpenLink(queued, now, "stoppedByPerson"), now, { reason: decision.reason });
      const saved = saveTask(this.store, waiting, "tasks:check-placed");
      this.places.leaveWorking(task.id);
      return saved;
    }
    const acquired = this.places.acquireAgent(task);
    const placed = changeTask(task, now, {
      checkUnplaced: undefined,
      reason: undefined,
      agent: acquired?.agent,
      ...(acquired?.model === undefined ? {} : { agentModel: acquired.model }),
    });
    return saveTask(this.store, placed, "tasks:check-placed");
  }

  stopActive(): void {
    for (const id of [...this.active.keys()]) this.abortActive(id);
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

  private releaseForQuiet(id: string, controller: AbortController): void {
    if (this.active.get(id) !== controller) return;
    this.places.placedAgain.delete(id);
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
        const places = this.places.placesFor(task.rules.queue, task);
        if (places !== undefined && this.places.usedPlaces(task.rules.queue, undefined, task) >= places) {
          this.setWaitReason(id, controller, "check", fullQueueReason(task.rules.queue));
          return;
        }
        this.places.placedAgain.add(id);
        this.clearWaitReason(id, controller, "check");
        finish(true);
      };
      if (controller.signal.aborted) return cancel();
      controller.signal.addEventListener("abort", cancel, { once: true });
      this.placeWaits.add(look);
      look();
    });
  }

  mergeStillActive(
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

  abortActive(id: string): void {
    const controller = this.active.get(id);
    if (controller === undefined) return;
    controller.abort();
    this.active.delete(id);
    this.places.placedAgain.delete(id);
  }
}
