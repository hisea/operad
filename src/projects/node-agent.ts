/**
 * An agent link on a worker node (ADR 0002 D8): which node a queue names, and
 * the task's work ready there. The wait is the check's: a node that does not
 * answer holds the task, which says so, and nothing falls back to the
 * server's machine.
 */

import type { AgentNode } from "../agents/adapter.ts";
import { readNodeSessionId } from "../agents/session-place.ts";
import { systemClock, type Clock } from "../platform/process-group.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import { lookAgain } from "./node-check.ts";
import { nodeTaskKey, nodeTasksKey, noWorkerNodes, type WorkerNodeHost } from "./node-session.ts";
import { unknownWorkerNodeReason, workerNodeCouldNotTake, workerNodeDoesNotAnswer } from "./worker-nodes.ts";

/** The only agent a worker node runs. */
export const NODE_AGENT = "pi";

export interface QueueNode {
  readonly queue: string;
  readonly name: string;
}

/** The worker node the agents of a queue run on, or undefined when that is the server's machine. */
export function agentQueueNode(settings: ProjectSettings, queue: string | undefined): QueueNode | undefined {
  const named = queue ?? settings.defaultQueue;
  const name = settings.queues[named]?.workerNode;
  return name === undefined ? undefined : { queue: named, name };
}

/** The one line when a queue of a worker node gave the task another agent. */
export function nodeRunsOnlyPi(at: QueueNode): string {
  return `queue "${at.queue}" names worker node "${at.name}", which runs only the agent ${NODE_AGENT}`;
}

export interface TaskOnNode {
  readonly at: QueueNode;
  readonly projectPath: string;
  readonly taskId: string;
  readonly commit: string;
  /** The stored id of the session that is to go on, if one is. */
  readonly session: string | undefined;
  /** The tasks whose folders stay on the node, read as the work is brought. */
  readonly kept: () => readonly string[];
  readonly nodes: WorkerNodeHost | undefined;
  readonly clock?: Clock | undefined;
  readonly signal: AbortSignal;
  /** What the task waits for, while it waits. */
  readonly onWait: (reason: string) => void;
}

export type TaskOnNodeReady =
  | {
      readonly kind: "ready";
      readonly node: AgentNode;
      /** The node no longer has the session that was to go on. */
      readonly sessionLost: boolean;
    }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly reason: string };

/** Waits until the node is connected, then has it take the commit into the task's own folder. */
export async function openTaskOnNode(target: TaskOnNode): Promise<TaskOnNodeReady> {
  const host = target.nodes ?? noWorkerNodes;
  const clock = target.clock ?? systemClock;
  const { name, queue } = target.at;
  const projectKey = nodeTasksKey(target.projectPath);
  for (;;) {
    if (target.signal.aborted) return { kind: "cancelled" };
    const node = host.agents?.(name);
    if (!host.known().includes(name)) {
      target.onWait(unknownWorkerNodeReason(queue, name));
    } else if (node === undefined || !node.ready()) {
      target.onWait(workerNodeDoesNotAnswer(name));
    } else {
      node.keep(projectKey, target.kept().map(nodeTaskKey));
      const brought = await node.bring({
        projectKey,
        task: nodeTaskKey(target.taskId),
        repository: target.projectPath,
        commit: target.commit,
        ...(target.session === undefined ? {} : { session: readNodeSessionId(target.session)?.id }),
        signal: target.signal,
      });
      if (brought.ok) {
        const { tree, sessionLost } = brought;
        return { kind: "ready", node: { name, run: (request) => node.run({ ...request, tree }) }, sessionLost };
      }
      if (target.signal.aborted) return { kind: "cancelled" };
      if (brought.kind === "failed") return { kind: "failed", reason: workerNodeCouldNotTake(name) };
      target.onWait(workerNodeDoesNotAnswer(name));
    }
    if (!(await lookAgain(clock, target.signal, host))) return { kind: "cancelled" };
  }
}

/** Tells every worker node the settings name which tasks' folders stay, so those of ended tasks go. */
export function keepOnNodes(
  nodes: WorkerNodeHost | undefined,
  settings: ProjectSettings,
  projectPath: string,
  kept: () => readonly string[],
): void {
  const names = new Set(Object.values(settings.queues).flatMap((queue) => (queue.workerNode === undefined ? [] : [queue.workerNode])));
  if (nodes?.agents === undefined || names.size === 0) return;
  const tasks = kept().map(nodeTaskKey);
  for (const name of names) nodes.agents(name).keep(nodeTasksKey(projectPath), tasks);
}
