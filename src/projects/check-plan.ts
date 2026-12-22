/**
 * What a run of a task's checks ran, kept with its record, so a merge can tell
 * whether the settings still ask for just that. Pure functions over settings.
 */

import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../platform/support.ts";
import type { JsonObject } from "../store/index.ts";
import type { Task } from "../tasks/types.ts";
import { taskCheckDefinitions } from "../tasks/project-settings.ts";
import type { CheckCommand, ResolvedProjectSettings } from "./settings.ts";

export interface CheckPlan {
  /** The prepare and check commands that ran, with their limits. */
  readonly ran: JsonObject;
  /**
   * The project's check commands when the task was first checked. A task keeps
   * the checks it opened with; one the project added since is in neither.
   */
  readonly known: readonly string[];
}

/** An entry by its command and its queue: the same command in another queue is another check. */
function keyOf(command: CheckCommand): string {
  if (typeof command === "string" || command.queue === undefined) {
    return typeof command === "string" ? command : command.run;
  }
  return `${command.run}\u0000${command.queue}`;
}

function ranBy(task: Task, settings: ResolvedProjectSettings): JsonObject {
  const ran = {
    prepare: settings.prepare,
    checks: taskCheckDefinitions(task, settings),
    timeoutSecs: settings.commandTimeoutSecs,
    stallSecs: settings.stallSecs,
    rerun: settings.check.rerun,
  };
  // As the store gives it back, without what is not set.
  return JSON.parse(JSON.stringify(ran)) as JsonObject;
}

/** What a check of a task runs now. `last` is what its check before this one kept. */
export function checkPlanOf(
  task: Task,
  settings: ResolvedProjectSettings,
  last: CheckPlan | undefined,
): CheckPlan {
  return { ran: ranBy(task, settings), known: last?.known ?? settings.checks.map(keyOf) };
}

/** The project's check commands that were added after a task was first checked. */
export function checksAddedSince(
  plan: CheckPlan | undefined,
  task: Task,
  settings: ResolvedProjectSettings,
): readonly CheckCommand[] {
  if (plan === undefined) return [];
  const known = new Set([...plan.known, ...taskCheckDefinitions(task, settings).map(keyOf)]);
  return settings.checks.filter((command) => !known.has(keyOf(command)));
}

/** Whether a check ran all that the settings ask for now; an older record does not say what it ran. */
export function ranWhatIsAsked(
  plan: CheckPlan | undefined,
  task: Task,
  settings: ResolvedProjectSettings,
): boolean {
  return (
    plan !== undefined &&
    isDeepStrictEqual(plan.ran, ranBy(task, settings)) &&
    checksAddedSince(plan, task, settings).length === 0
  );
}

/** Reads a stored plan back, or undefined when there is none. */
export function readCheckPlan(value: unknown): CheckPlan | undefined {
  if (!isRecord(value) || !isRecord(value["ran"]) || !Array.isArray(value["known"])) return undefined;
  return {
    ran: value["ran"] as JsonObject,
    known: value["known"].filter((item): item is string => typeof item === "string"),
  };
}
