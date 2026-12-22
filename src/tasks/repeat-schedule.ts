/**
 * The schedule (ADR 0002 D7): when a repeating task is due, opening one run of
 * it, the times that are passed over, run now, pause, resume and a new rule.
 * Opens nothing by itself: `tick` calls it.
 *
 * The one writer of a template's `confirmed`, `repeatAfter`, `lastRunId`,
 * `lastSkip` and `paused`; `confirmed` is also written when a task is opened
 * and when a proposed one is accepted. A run and its template are one write.
 */

import { messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { TaskRuleError, TaskStateError } from "./errors.ts";
import { saveTask, saveTasks, taskMap } from "./persistence.ts";
import { isRepeatingStart, latestStartTime } from "./rules.ts";
import { checkRunNow, runOpening, lastRunWorking, unrecordedRun } from "./run-now.ts";
import type {
  RepeatSkip,
  Task,
  TaskMessage,
  TaskRuleChanges,
  TaskStart,
  TickResult,
} from "./types.ts";
import { changeTask, isEnded, listTasks, requireTask } from "./task-record.ts";
import {
  isRepeatTemplate,
  nextTemplateTime,
  queuedReason,
  repeatTemplateReason,
} from "./task-waits.ts";
import { compareQueueTasks, type QueuePlaces } from "./queue-places.ts";
import type { TaskOpening } from "./task-opening.ts";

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

export class RepeatSchedule {
  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
    private readonly places: QueuePlaces,
    private readonly opening: TaskOpening,
  ) {}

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
    const opening = this.opening.openingTask(input, now, seeded, { seriesId: template.id, waived: template.waived });
    const changed = changeTask(template, now, { ...recorded, lastRunId: opening.id });
    const [run, saved] = saveTasks(this.store, [opening, changed], cause);
    if (run === undefined || saved === undefined) throw new TaskRuleError(`task "${opening.id}" was not stored`);
    return { run, template: saved };
  }

  confirm(id: string): Task {
    const task = requireTask(this.store, id);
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
        reason: this.places.queuedReasonFor(next, taskMap(this.store), now),
      });
    }
    return saveTask(this.store, next, "tasks:confirmed");
  }

  /** A scheduled task that goes on: a repeating one, or one that waits for its single time. */
  private requireScheduled(id: string): Task {
    const task = requireTask(this.store, id);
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

  /** `updateRules` is the module's own, which checks the new rule and stores it. */
  reschedule(
    id: string,
    start: TaskStart,
    updateRules: (id: string, changes: TaskRuleChanges) => Task,
  ): Task {
    const current = this.requireScheduled(id);
    const once = current.rules.start?.kind === "at";
    if (once ? start.kind !== "at" : !isRepeatingStart(start)) {
      throw new TaskRuleError(
        once
          ? "a task that starts once takes a new time, not a repeating rule"
          : "a scheduled task needs a repeating start rule",
      );
    }
    updateRules(id, { start });
    const now = this.clock();
    // The new rule counts from now: a time of day that has already passed today is not made up.
    const task = changeTask(requireTask(this.store, id), now, once ? {} : { repeatAfter: now });
    return saveTask(
      this.store,
      changeTask(task, now, { reason: this.scheduledReason(task, now) }),
      "tasks:rescheduled",
    );
  }

  fireRepeats(now?: number): TickResult {
    const at = now ?? this.clock();
    const opened: Task[] = [];
    const skipped: RepeatSkip[] = [];
    const lines: string[] = [];
    const templates = listTasks(this.store)
      .filter((task) => isRepeatTemplate(task) && task.state === "queued")
      .slice()
      .sort(compareQueueTasks);
    for (const initial of templates) {
      let template = requireTask(this.store, initial.id);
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
}
