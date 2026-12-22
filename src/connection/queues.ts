/**
 * The answer of GET /v1/queues and the queue_status tool: each project's
 * queues in its settings' order, the open tasks in each where they take a
 * place now, the agents' running task sessions and the worker nodes' states.
 * Places are asked of the scheduler, never counted again from the tasks.
 */

import { checkQueueEntries, checkQueueUsed } from "../projects/check-queue.ts";
import { groupChecks } from "../projects/check-groups.ts";
import { mergeCheckCommands } from "../projects/merge.ts";
import type { Store } from "../store/index.ts";
import { workTreeLink } from "../tasks/exec-link.ts";
import {
  taskCheckDefinitions,
  type ResolvedProjectSettings,
} from "../tasks/project-settings.ts";
import { compareQueueTasks } from "../tasks/queue-places.ts";
import { unfinishedAfter } from "../tasks/task-waits.ts";
import type { Task, Tasks } from "../tasks/types.ts";
import type { NodeState } from "./node-link.ts";
import { taskReasonLine } from "./lines.ts";
import type { ServedProject } from "./tools.ts";
import { workerNodeJson, workerNodesOf } from "./worker-nodes.ts";

type Json = Record<string, unknown>;

export interface QueueStatusOptions {
  readonly served: readonly ServedProject[];
  readonly tasks?: Tasks | undefined;
  readonly store: Store;
  readonly agentNames: readonly string[];
  readonly workerNodes?: (() => readonly NodeState[]) | undefined;
}

interface Placement {
  readonly queue: string;
  readonly holds: boolean;
  readonly commands?: readonly string[] | undefined;
}

function commandText(command: { readonly run: string } | string): string {
  return typeof command === "string" ? command : command.run;
}

function checkPlacements(
  task: Task,
  settings: ResolvedProjectSettings,
  projectPath: string,
  store: Store,
): readonly Placement[] {
  const placements: Placement[] = [];
  if (task.state !== "working" || task.step !== "check") {
    if (task.state === "working" && task.step === "merge") {
      const commands = mergeCheckCommands([task], settings, { projectPath, store });
      if (commands.length === 0 && settings.prepare.length === 0) return placements;
      for (const group of groupChecks(commands, settings)) {
        if (group.queue === undefined || settings.queues[group.queue] === undefined) continue;
        placements.push({
          queue: group.queue,
          holds: false,
          commands: group.commands.map(commandText),
        });
      }
    }
    return placements;
  }
  const exec = workTreeLink(task);
  if (exec !== undefined) {
    const queue = exec.link.queue;
    if (queue !== undefined && settings.queues[queue] !== undefined) {
      placements.push({
        queue,
        holds: false,
        commands: (exec.link.commands ?? []).map(commandText),
      });
    }
    return placements;
  }
  const definitions = taskCheckDefinitions(task, settings);
  for (const group of groupChecks(definitions, settings)) {
    if (group.queue === undefined || settings.queues[group.queue] === undefined) continue;
    placements.push({
      queue: group.queue,
      holds: false,
      commands: group.commands.map(commandText),
    });
  }
  return placements;
}

function waitsFor(task: Task, map: ReadonlyMap<string, Task>): readonly string[] {
  if (task.state !== "queued" && task.state !== "pending") return [];
  return unfinishedAfter(task, map);
}

function taskEntry(
  task: Task,
  tasks: Tasks,
  map: ReadonlyMap<string, Task>,
  placement: Placement,
): Json {
  const waits = waitsFor(task, map);
  const commands = placement.commands ?? [];
  const model = tasks.modelOf(task);
  return {
    id: task.id,
    ...(task.title === undefined ? {} : { title: task.title }),
    state: task.state,
    ...(task.step === undefined ? {} : { step: task.step }),
    ...(model === undefined ? {} : { model }),
    queue: task.rules.queue,
    since: task.stepAt ?? task.updatedAt,
    ...(task.reason === undefined
      ? {}
      : { reason: task.reason, reasonLine: taskReasonLine(task.reason) }),
    waitsFor: [...waits],
    ...(commands.length === 0 ? {} : { checks: [...commands] }),
  };
}

function projectQueues(
  project: ServedProject,
  tasks: Tasks,
  map: ReadonlyMap<string, Task>,
  store: Store,
): Json {
  const settings = project.projects.settings();
  const path = project.projects.projectPath;
  const active = checkQueueEntries(path);
  const activeByQueue = new Map<string, readonly (typeof active)[number][]>();
  for (const entry of active) {
    activeByQueue.set(entry.queue, [...(activeByQueue.get(entry.queue) ?? []), entry]);
  }
  const usedChecks = checkQueueUsed(path);
  const placements = new Map<string, Map<string, { readonly task: Task; readonly placement: Placement }>>();
  const add = (queue: string, task: Task, placement: Placement): void => {
    if (settings.queues[queue] === undefined) return;
    const inQueue = placements.get(queue) ?? new Map<string, { readonly task: Task; readonly placement: Placement }>();
    const before = inQueue.get(task.id);
    const mergedCommands = [...new Set([...(before?.placement.commands ?? []), ...(placement.commands ?? [])])];
    inQueue.set(task.id, {
      task,
      placement: {
        queue,
        holds: before?.placement.holds === true || placement.holds,
        ...(mergedCommands.length === 0 ? {} : { commands: mergedCommands }),
      },
    });
    placements.set(queue, inQueue);
  };
  for (const task of map.values()) {
    if (task.state === "done" || task.state === "closed") continue;
    const own = task.rules.queue;
    const ownHolds = tasks.taskHoldsPlace(task.id);
    const checks = checkPlacements(task, settings, path, store);
    let added = false;
    for (const placement of checks) {
      const held =
        activeByQueue.get(placement.queue)?.some((entry) => entry.taskId === task.id) === true;
      add(placement.queue, task, { ...placement, holds: held });
      added = true;
    }
    if (ownHolds) {
      add(own, task, { queue: own, holds: true });
      added = true;
    }
    if (!added) add(own, task, { queue: own, holds: false });
  }
  const queues: Json[] = [];
  for (const [name, queue] of Object.entries(settings.queues)) {
    const entries = [...(placements.get(name)?.values() ?? [])]
      .sort((left, right) => {
        if (left.placement.holds !== right.placement.holds) return left.placement.holds ? -1 : 1;
        return compareQueueTasks(left.task, right.task);
      })
      .map(({ task, placement }) => taskEntry(task, tasks, map, placement));
    queues.push({
      name,
      places: queue.places,
      used:
        tasks.queuePlacesUsedFor({ type: "project", id: project.id }, name) +
        (usedChecks[name] ?? 0),
      ...(queue.workerNode === undefined ? {} : { workerNode: queue.workerNode }),
      tasks: entries,
    });
  }
  return { project: project.id, queues };
}

/** The queues answer shared by the HTTP read and the queue_status tool. */
export function queueStatus(options: QueueStatusOptions): Json {
  const projectTasks = new Map<string, Tasks>();
  for (const project of options.served) projectTasks.set(project.id, project.projects.tasks);
  const projects = options.served.map((project) =>
    projectQueues(project, project.projects.tasks, new Map(project.projects.tasks.list({
      owner: { type: "project", id: project.id },
    }).map((task) => [task.id, task])), options.store),
  );
  const counts: Record<string, number> = {};
  const allTasks = new Set<Tasks>([...projectTasks.values(), ...(options.tasks === undefined ? [] : [options.tasks])]);
  for (const tasks of allTasks) {
    for (const [agent, used] of Object.entries(tasks.agentSessionCounts())) {
      counts[agent] = (counts[agent] ?? 0) + used;
    }
  }
  const names = options.agentNames.length > 0 ? options.agentNames : Object.keys(counts).sort();
  const agents = names.map((name) => ({
    name,
    used: counts[name] ?? 0,
  }));
  const nodes = workerNodesOf(options.store, options.workerNodes).map(workerNodeJson);
  return { projects, agents, nodes };
}

