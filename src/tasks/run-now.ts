/**
 * How a repeating task opens one run (ADR 0002 D7): at its time, or when a
 * person says "run now". Both open a new task from the same rules; plain
 * functions over task records, `TaskService` only calls them.
 */

import { chainInput } from "./chain-run.ts";
import { TaskStateError } from "./errors.ts";
import { compareOpened } from "./links.ts";
import { latestStartTime, nextRepeatTime } from "./rules.ts";
import type { TaskView } from "./task-index.ts";
import type { OpenTaskInput, Task, TaskMessage } from "./types.ts";

/** What a person reads when run now is refused because the last run has not ended. */
export const LAST_RUN_WORKING = "The last run is still working.";

function ended(task: Task): boolean {
  return task.state === "done" || task.state === "closed";
}

/** The run a template names, when that one is not among the runs that carry its id. */
function namedRun(template: Task, tasks: TaskView): Task | undefined {
  const named = template.lastRunId === undefined ? undefined : tasks.get(template.lastRunId);
  return named?.seriesId === template.id ? undefined : named;
}

function runsOf(template: Task, tasks: TaskView): readonly Task[] {
  const named = namedRun(template, tasks);
  return named === undefined ? tasks.runsOf(template.id) : [...tasks.runsOf(template.id), named];
}

/**
 * The run a repeating task opened last: the newest
 * of its runs and the one it names. A server that stopped between saving a run
 * and naming it left the name on an older one.
 */
export function lastRunOf(template: Task, map: TaskView): Task | undefined {
  return [map.latestRun(template.id), namedRun(template, map)]
    .filter((run) => run !== undefined)
    .sort(compareOpened)
    .at(-1);
}

/**
 * What a repeating task has not recorded of a run it opened: the run is its
 * last one but not the one it names, and the times that had come due when the
 * run was made are that run's. A time that came due later is not.
 *
 * When the clock was set back after the run was made, the template records only
 * the times up to `at`, so the schedule goes on from now; the time the run was
 * opened for is not run again when it comes (`ranFor`).
 */
export function unrecordedRun(
  template: Task,
  map: TaskView,
  at: number,
): { readonly repeatAfter?: number; readonly lastRunId: string } | undefined {
  const last = lastRunOf(template, map);
  if (last === undefined || last.id === template.lastRunId) return undefined;
  if (latestStartTime(template, last.createdAt) === undefined) return undefined;
  const due = latestStartTime(template, Math.min(last.createdAt, at));
  return { ...(due === undefined ? {} : { repeatAfter: due.time }), lastRunId: last.id };
}

/**
 * Whether a run was already opened for this due time, which comes again once
 * the clock was set back. An older record does not say what it was opened for:
 * it counts for the last due time before it was made.
 */
export function ranFor(template: Task, map: TaskView, due: number): boolean {
  const next = nextRepeatTime(template, due) ?? Infinity;
  return runsOf(template, map).some((run) =>
    run.repeatTime === undefined ? run.createdAt >= due && run.createdAt < next : run.repeatTime === due,
  );
}

/** Whether any run, the last or an older one, has not ended, so a new run is not opened. */
export function runWorking(template: Task, map: TaskView): boolean {
  const named = namedRun(template, map);
  return map.hasWorkingRun(template.id) || (named !== undefined && !ended(named));
}

/** The task a run opens as: the template's own words and rules, with its messages seeded at `at`. */
export function runOpening(
  template: Task,
  at: number,
): { readonly input: OpenTaskInput; readonly seeded: readonly TaskMessage[] } {
  const instructions = template.messages.filter((item) => item.note !== true);
  const first = template.messages[0];
  const seeded: readonly TaskMessage[] =
    instructions.length > 0
      ? instructions
      : [
          {
            text: first?.text ?? "",
            time: at,
            ...(first?.sender === undefined ? {} : { sender: first.sender }),
          },
        ];
  const input: OpenTaskInput = {
    owner: template.owner,
    opener: template.opener,
    message: seeded[0]?.text ?? "",
    ...(template.title === undefined ? {} : { title: template.title }),
    ...(template.brief === undefined ? {} : { brief: template.brief }),
    ...(template.openerText === undefined ? {} : { openerText: template.openerText }),
    ...(template.model === undefined ? {} : { model: template.model }),
    ...chainInput(template),
    rules: {
      after: template.rules.after,
      queue: template.rules.queue,
      checks: template.rules.checks,
      doneBy: template.rules.doneBy,
      openerAuthorised: template.rules.openerAuthorised,
    },
  };
  return { input, seeded };
}

/**
 * Whether a person may run a repeating task now, or why not. A paused task may
 * be run now, and stays paused; one a person has not confirmed may not.
 */
export function checkRunNow(template: Task, map: TaskView): void {
  if (template.confirmed !== true) {
    throw new TaskStateError(`task "${template.id}" is waiting for confirmation`);
  }
  if (runWorking(template, map)) throw new TaskStateError(LAST_RUN_WORKING);
}
