/**
 * The places a task's present step needs, and whether each is held now. The
 * queues answer has no other way to put a task in a queue: every task gives
 * the entries of this function, once under each entry's queue.
 */

import { groupChecks } from "../projects/check-groups.ts";
import { workTreeLink } from "../tasks/exec-link.ts";
import {
  taskCheckDefinitions,
  type CheckCommand,
  type ResolvedProjectSettings,
} from "../tasks/project-settings.ts";
import { holdsPlace } from "../tasks/queue-places.ts";
import { taskLinks } from "../tasks/links.ts";
import type { Task } from "../tasks/types.ts";

/** One queue a task's step needs, with the commands that run there when any. */
export interface NeededPlace {
  readonly queue: string;
  readonly commands?: readonly string[] | undefined;
}

/** One active place of a queue, naming every task it holds. */
export interface ActivePlace {
  readonly queue: string;
  readonly taskIds: readonly string[];
}

/** One of a task's places, held when an active place of that queue names it. */
export interface TaskPlace extends NeededPlace {
  readonly held: boolean;
}

function commandText(command: CheckCommand): string {
  return typeof command === "string" ? command : command.run;
}

/** One needed place for each queue a list of commands runs in, grouped as the runner groups them. */
export function commandPlaces(
  commands: readonly CheckCommand[],
  settings: ResolvedProjectSettings,
): readonly NeededPlace[] {
  const places: NeededPlace[] = [];
  for (const group of groupChecks(commands, settings)) {
    if (group.queue === undefined || settings.queues[group.queue] === undefined) continue;
    places.push({
      queue: group.queue,
      ...(group.commands.length === 0 ? {} : { commands: group.commands.map(commandText) }),
    });
  }
  return places;
}

function agentQueue(task: Task, settings: ResolvedProjectSettings): readonly NeededPlace[] {
  if (settings.queues[task.rules.queue] === undefined) return [];
  return [{ queue: task.rules.queue }];
}

interface PlaceNeed extends NeededPlace {
  readonly holderId: string;
}

/** The review task the task's open review link names, when the task is at its review step. */
function reviewTaskIdOf(task: Task): string | undefined {
  if (task.state !== "working" || task.step !== "review") return undefined;
  const open = taskLinks(task).findLast((link) => link.state === "open");
  return open?.reviewTaskId ?? open?.id;
}

/** Whether this task is the review a reviewed task at the review step lists in its place. */
function isListedReviewOf(task: Task, byId: ReadonlyMap<string, Task>): boolean {
  const of = task.review?.of;
  if (of === undefined) return false;
  const reviewed = byId.get(of);
  return reviewed !== undefined && reviewTaskIdOf(reviewed) === task.id;
}

function withHolder(places: readonly NeededPlace[], holderId: string): readonly PlaceNeed[] {
  return places.map((place) => ({ ...place, holderId }));
}

function neededPlaces(
  task: Task,
  settings: ResolvedProjectSettings,
  mergePlaces: readonly NeededPlace[],
  byId: ReadonlyMap<string, Task>,
): readonly PlaceNeed[] {
  if (task.state === "done" || task.state === "closed" || task.state === "pending") return [];
  if (isListedReviewOf(task, byId)) return [];
  if (task.state === "queued") return withHolder(agentQueue(task, settings), task.id);
  if (task.step === "merge") return withHolder(mergePlaces, task.id);
  if (task.step === "review") {
    const reviewId = reviewTaskIdOf(task);
    const review = reviewId === undefined ? undefined : byId.get(reviewId);
    return review === undefined || settings.queues[review.rules.queue] === undefined
      ? []
      : [{ queue: review.rules.queue, holderId: review.id }];
  }
  if (task.step === "check") {
    const exec = workTreeLink(task);
    if (exec !== undefined) {
      const queue = exec.link.queue;
      if (queue === undefined || settings.queues[queue] === undefined) return [];
      const commands = (exec.link.commands ?? []).map(commandText);
      return [{ queue, ...(commands.length === 0 ? {} : { commands }), holderId: task.id }];
    }
    const places: NeededPlace[] = [];
    if (holdsPlace(task)) places.push(...agentQueue(task, settings));
    places.push(...commandPlaces(taskCheckDefinitions(task, settings), settings));
    return withHolder(places, task.id);
  }
  return holdsPlace(task) ? withHolder(agentQueue(task, settings), task.id) : [];
}

function mergePlacesByQueue(
  needs: readonly PlaceNeed[],
  active: readonly ActivePlace[],
): readonly TaskPlace[] {
  const byQueue = new Map<string, { queue: string; commands: string[]; holderIds: string[] }>();
  for (const need of needs) {
    const found = byQueue.get(need.queue);
    if (found === undefined) {
      byQueue.set(need.queue, {
        queue: need.queue,
        commands: [...(need.commands ?? [])],
        holderIds: [need.holderId],
      });
    } else {
      for (const command of need.commands ?? []) if (!found.commands.includes(command)) found.commands.push(command);
      if (!found.holderIds.includes(need.holderId)) found.holderIds.push(need.holderId);
    }
  }
  return [...byQueue.values()].map((need) => ({
    queue: need.queue,
    ...(need.commands.length === 0 ? {} : { commands: need.commands }),
    held: active.some(
      (place) => place.queue === need.queue && need.holderIds.some((id) => place.taskIds.includes(id)),
    ),
  }));
}

/** Every place of a task's present step, each held when an active place of its queue names the task. */
export function taskPlaces(
  task: Task,
  settings: ResolvedProjectSettings,
  mergePlaces: readonly NeededPlace[],
  active: readonly ActivePlace[],
  byId: ReadonlyMap<string, Task> = new Map(),
): readonly TaskPlace[] {
  return mergePlacesByQueue(neededPlaces(task, settings, mergePlaces, byId), active);
}
