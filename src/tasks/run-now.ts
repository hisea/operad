/**
 * How a repeating task opens one run (ADR 0002 D7): at its time, or when a
 * person says "run now". Both open a new task from the same rules; plain
 * functions over task records, `TaskService` only calls them.
 */

import { chainInput } from "./chain-run.ts";
import { TaskStateError } from "./errors.ts";
import type { OpenTaskInput, Task, TaskMessage } from "./types.ts";

/** What a person reads when run now is refused because the last run has not ended. */
export const LAST_RUN_WORKING = "The last run is still working.";

function ended(task: Task): boolean {
  return task.state === "done" || task.state === "closed";
}

/** The run a repeating task opened last, from all the tasks by id. */
export function lastRunOf(template: Task, map: ReadonlyMap<string, Task>): Task | undefined {
  if (template.lastRunId !== undefined) {
    const named = map.get(template.lastRunId);
    if (named !== undefined) return named;
  }
  const runs = [...map.values()].filter((task) => task.seriesId === template.id);
  runs.sort((left, right) => {
    if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return runs.at(-1);
}

/** Whether the last run has not ended, so a new run is not opened. */
export function lastRunWorking(template: Task, map: ReadonlyMap<string, Task>): boolean {
  const previous = lastRunOf(template, map);
  return previous !== undefined && !ended(previous);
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
export function checkRunNow(template: Task, map: ReadonlyMap<string, Task>): void {
  if (template.confirmed !== true) {
    throw new TaskStateError(`task "${template.id}" is waiting for confirmation`);
  }
  if (lastRunWorking(template, map)) throw new TaskStateError(LAST_RUN_WORKING);
}
