/**
 * The worker nodes a project's queues name (ADR 0002 D8). A worker node is a
 * machine other than the server's whose daemon joined the server; a queue
 * names it by the name it joined with.
 */

import type { ProjectSettings } from "../tasks/project-settings.ts";

/** How long a check waits before it looks at a worker node again. */
export const WORKER_NODE_LOOK_AGAIN_MS = 5000;

/** The one line a task shows while its check waits because the worker node does not answer. */
export function workerNodeDoesNotAnswer(name: string): string {
  return `worker node "${name}" does not answer`;
}

/** The one line that refuses a queue naming a worker node the home does not know. */
export function unknownWorkerNodeReason(queue: string, name: string): string {
  return `queue "${queue}" names worker node "${name}", which the home does not know`;
}

/** The one line when a worker node could not take the content to check. */
export function workerNodeCouldNotTake(name: string): string {
  return `worker node "${name}" could not take the content`;
}

export interface NamedWorkerNode {
  readonly queue: string;
  readonly name: string;
}

/** Every queue that names a worker node, in the order the settings list them. */
export function namedWorkerNodes(settings: ProjectSettings): readonly NamedWorkerNode[] {
  const named: NamedWorkerNode[] = [];
  for (const [queue, value] of Object.entries(settings.queues)) {
    if (value.workerNode !== undefined) named.push({ queue, name: value.workerNode });
  }
  return named;
}

/**
 * The line that refuses the project settings when a queue names a worker node
 * that has not joined. Undefined when every named worker node joined.
 */
export function workerNodeRefusal(settings: ProjectSettings, known: readonly string[]): string | undefined {
  const joined = new Set(known);
  for (const entry of namedWorkerNodes(settings)) {
    if (!joined.has(entry.name)) return unknownWorkerNodeReason(entry.queue, entry.name);
  }
  return undefined;
}

/** The queues of one project that name this worker node. */
export function queuesUsingNode(settings: ProjectSettings, name: string): readonly string[] {
  return namedWorkerNodes(settings)
    .filter((entry) => entry.name === name)
    .map((entry) => entry.queue);
}
