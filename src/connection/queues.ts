/**
 * The answer of GET /v1/queues and the queue_status tool: each project's
 * queues in its settings' order, the open tasks in each where they take a
 * place now, the agents' running task sessions and the worker nodes' states.
 * Places are asked of the scheduler, never counted again from the tasks.
 */

import { checkQueueEntries } from "../projects/check-queue.ts";
import { groupChecks } from "../projects/check-groups.ts";
import { mergeRunPlan } from "../projects/merge.ts";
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
import { taskReasonLineFor } from "./lines.ts";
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
): readonly Placement[] {
  const placements: Placement[] = [];
  if (task.state !== "working" || task.step !== "check") return placements;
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
  return unfinishedAfter(task, map).filter((id) => map.has(id));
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
      : { reason: task.reason, reasonLine: taskReasonLineFor(task) }),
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
  const owner = { type: "project" as const, id: project.id };
  const activeOwn = tasks.activeTaskPlaces(owner);
  const activeChecks = checkQueueEntries(path);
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
  for (const place of activeOwn) {
    const task = map.get(place.taskId);
    if (task === undefined || task.state === "done" || task.state === "closed") continue;
    add(place.queue, task, { queue: place.queue, holds: true });
  }
  for (const entry of activeChecks) {
    if (settings.queues[entry.queue] === undefined) continue;
    const ids = entry.taskIds ?? (entry.taskId === undefined ? [] : [entry.taskId]);
    for (const id of ids) {
      const task = map.get(id);
      if (task === undefined || task.state === "done" || task.state === "closed") continue;
      add(entry.queue, task, {
        queue: entry.queue,
        holds: true,
        ...(entry.commands === undefined ? {} : { commands: entry.commands }),
      });
    }
  }
  const mergeTasks = [...map.values()].filter(
    (task) => task.state === "working" && task.step === "merge",
  );
  const mergeWaiting: Placement[] = [];
  if (mergeTasks.length > 0) {
    const plan = mergeRunPlan(mergeTasks, settings, { projectPath: path, store });
    if (plan.runsCommands) {
      for (const group of groupChecks(plan.checkCommands, settings)) {
        if (group.queue === undefined || settings.queues[group.queue] === undefined) continue;
        mergeWaiting.push({
          queue: group.queue,
          holds: false,
          commands: group.commands.map(commandText),
        });
      }
    }
  }
  for (const task of map.values()) {
    if (task.state === "done" || task.state === "closed") continue;
    const heldQueues = new Set<string>();
    for (const [queue, inQueue] of placements) {
      if (inQueue.get(task.id)?.placement.holds === true) heldQueues.add(queue);
    }
    if (task.state === "working" && task.step === "merge") {
      if (heldQueues.size > 0) continue;
      if (mergeWaiting.length > 0) {
        for (const placement of mergeWaiting) add(placement.queue, task, { ...placement, holds: false });
      } else {
        add(task.rules.queue, task, { queue: task.rules.queue, holds: false });
      }
      continue;
    }
    const waiting = checkPlacements(task, settings).filter((item) => !heldQueues.has(item.queue));
    if (waiting.length > 0) {
      for (const placement of waiting) add(placement.queue, task, { ...placement, holds: false });
    } else if (heldQueues.size === 0) {
      add(task.rules.queue, task, { queue: task.rules.queue, holds: false });
    }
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
        activeOwn.filter((place) => place.queue === name).length +
        activeChecks.filter((entry) => entry.queue === name).length,
      ...(queue.workerNode === undefined ? {} : { workerNode: queue.workerNode }),
      tasks: entries,
    });
  }
  return { project: project.id, queues };
}

/** The queues answer shared by the HTTP read and the queue_status tool. */
export function queueStatus(options: QueueStatusOptions): Json {
  const owners = options.served.map((project) => ({ type: "project" as const, id: project.id }));
  const projectTasks = new Set<Tasks>();
  for (const project of options.served) projectTasks.add(project.projects.tasks);
  const projects = options.served.map((project) =>
    projectQueues(project, project.projects.tasks, new Map(project.projects.tasks.list({
      owner: { type: "project", id: project.id },
    }).map((task) => [task.id, task])), options.store),
  );
  const counts: Record<string, number> = {};
  for (const tasks of projectTasks) {
    for (const [agent, used] of Object.entries(tasks.agentSessionCounts(owners))) {
      counts[agent] = (counts[agent] ?? 0) + used;
    }
  }
  const names = options.agentNames.length > 0 ? options.agentNames : Object.keys(counts).sort();
  const agents = names.map((name) => ({
    name,
    used: counts[name] ?? 0,
  }));
  const wantedNodes = new Set<string>();
  for (const project of options.served) {
    for (const queue of Object.values(project.projects.settings().queues)) {
      if (queue.workerNode !== undefined) wantedNodes.add(queue.workerNode);
    }
  }
  const nodes = workerNodesOf(options.store, options.workerNodes)
    .filter((state) => wantedNodes.has(state.node))
    .map(workerNodeJson);
  return { projects, agents, nodes };
}
