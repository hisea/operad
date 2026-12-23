/**
 * The answer of GET /v1/queues and the queue_status tool: each project's
 * queues in its settings' order, the open tasks in each where they take a
 * place now, the agents' running task sessions and the worker nodes' states.
 * Places are asked of the scheduler, never counted again from the tasks.
 */

import { checkQueueEntries } from "../projects/check-queue.ts";
import { mergeRunPlan } from "../projects/merge.ts";
import type { Store } from "../store/index.ts";
import type { ResolvedProjectSettings } from "../tasks/project-settings.ts";
import { compareQueueTasks } from "../tasks/queue-places.ts";
import { unfinishedAfter } from "../tasks/task-waits.ts";
import type { Task, Tasks } from "../tasks/types.ts";
import type { NodeState } from "./node-link.ts";
import { taskReasonLineFor } from "./lines.ts";
import {
  commandPlaces,
  taskPlaces,
  type ActivePlace,
  type NeededPlace,
  type TaskPlace,
} from "./task-places.ts";
import type { ServedProject } from "./tools.ts";
import { workerNodeJson, workerNodesOf } from "./worker-nodes.ts";

type Json = Record<string, unknown>;

export interface QueueStatusOptions {
  readonly served: readonly ServedProject[];
  readonly store: Store;
  readonly agentNames: readonly string[];
  readonly workerNodes?: (() => readonly NodeState[]) | undefined;
}

function waitsFor(task: Task, visible: ReadonlyMap<string, Task>): readonly string[] {
  if (task.state !== "queued" && task.state !== "pending") return [];
  return unfinishedAfter(task, visible).filter((id) => visible.has(id));
}

function taskEntry(
  task: Task,
  tasks: Tasks,
  visible: ReadonlyMap<string, Task>,
  placement: TaskPlace,
): Json {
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
    waitsFor: [...waitsFor(task, visible)],
    held: placement.held,
    ...(commands.length === 0 ? {} : { checks: [...commands] }),
  };
}

function mergePlaces(
  mergeTasks: readonly Task[],
  settings: ResolvedProjectSettings,
  path: string,
  store: Store,
): readonly NeededPlace[] {
  if (mergeTasks.length === 0) return [];
  const plan = mergeRunPlan(mergeTasks, settings, { projectPath: path, store });
  return plan.runsCommands ? commandPlaces(plan.checkCommands, settings) : [];
}

function projectQueues(
  project: ServedProject,
  tasks: Tasks,
  map: ReadonlyMap<string, Task>,
  visible: ReadonlyMap<string, Task>,
  store: Store,
): Json {
  const settings = project.projects.settings();
  const path = project.projects.projectPath;
  const active: ActivePlace[] = [
    ...tasks.activeTaskPlaces({ type: "project", id: project.id }).map((place) => ({
      queue: place.queue,
      taskIds: [place.taskId],
    })),
    ...checkQueueEntries(path).map((entry) => ({
      queue: entry.queue,
      taskIds: entry.taskIds ?? (entry.taskId === undefined ? [] : [entry.taskId]),
    })),
  ];
  const mergeTasks = [...map.values()].filter(
    (task) => task.state === "working" && task.step === "merge",
  );
  const batchPlaces = mergePlaces(mergeTasks, settings, path, store);
  const placements = new Map<string, Map<string, { readonly task: Task; readonly placement: TaskPlace }>>();
  const add = (queue: string, task: Task, placement: TaskPlace): void => {
    if (settings.queues[queue] === undefined) return;
    const inQueue = placements.get(queue) ?? new Map<string, { readonly task: Task; readonly placement: TaskPlace }>();
    const before = inQueue.get(task.id);
    const mergedCommands = [...new Set([...(before?.placement.commands ?? []), ...(placement.commands ?? [])])];
    inQueue.set(task.id, {
      task,
      placement: {
        queue,
        held: before?.placement.held === true || placement.held,
        ...(mergedCommands.length === 0 ? {} : { commands: mergedCommands }),
      },
    });
    placements.set(queue, inQueue);
  };
  for (const task of map.values()) {
    for (const placement of taskPlaces(task, settings, batchPlaces, active, map)) {
      add(placement.queue, task, placement);
    }
  }
  const queues: Json[] = [];
  for (const [name, queue] of Object.entries(settings.queues)) {
    const entries = [...(placements.get(name)?.values() ?? [])]
      .sort((left, right) => {
        if (left.placement.held !== right.placement.held) return left.placement.held ? -1 : 1;
        return compareQueueTasks(left.task, right.task);
      })
      .map(({ task, placement }) => taskEntry(task, tasks, visible, placement));
    queues.push({
      name,
      places: queue.places,
      used: active.filter((place) => place.queue === name).length,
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
  const visible = new Map<string, Task>();
  const maps = new Map<string, Map<string, Task>>();
  for (const project of options.served) {
    projectTasks.add(project.projects.tasks);
    const map = new Map(
      project.projects.tasks.list({ owner: { type: "project", id: project.id } }).map((task) => [task.id, task]),
    );
    maps.set(project.id, map);
    for (const [id, task] of map) visible.set(id, task);
  }
  const projects = options.served.map((project) =>
    projectQueues(
      project,
      project.projects.tasks,
      maps.get(project.id) ?? new Map(),
      visible,
      options.store,
    ),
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
