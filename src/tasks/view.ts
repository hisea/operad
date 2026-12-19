/**
 * The read-only shapes a task's chain and links take in `read_task` and the
 * HTTP task detail. Pure functions over a task record; no I/O.
 */

import type { Task, TaskFinding } from "./types.ts";

/** A task's chain as a reader sees it, or undefined when it has none. */
export function taskChainView(task: Task): readonly Record<string, unknown>[] | undefined {
  if (task.chain === undefined) return undefined;
  return task.chain.map((link) => ({
    kind: link.kind,
    doer: link.doer,
    ...(link.queue === undefined ? {} : { queue: link.queue }),
    ...(link.brief === undefined ? {} : { brief: link.brief }),
    ...(link.commands === undefined
      ? {}
      : {
          commands: link.commands.map((command) =>
            typeof command === "string" ? command : command.run,
          ),
        }),
    changes: link.changes,
    reviews: link.reviews,
    ...(link.commit === undefined ? {} : { commit: link.commit }),
  }));
}

/**
 * A task's links as a reader sees them, or undefined when it has no chain.
 * `findingsOf` gives a review task's findings, to show them on its link.
 */
export function taskLinksView(
  task: Task,
  findingsOf?: (reviewTaskId: string) => readonly TaskFinding[] | undefined,
): readonly Record<string, unknown>[] | undefined {
  if (task.owner.type !== "project" || task.review !== undefined) return undefined;
  return (task.links ?? []).map((link) => {
    const findings = link.reviewTaskId === undefined ? undefined : findingsOf?.(link.reviewTaskId);
    return {
      number: link.number,
      kind: link.kind,
      state: link.state,
      startedAt: link.startedAt,
      ...(link.endedAt === undefined ? {} : { endedAt: link.endedAt }),
      ...(link.commit === undefined ? {} : { commit: link.commit }),
      ...(link.reviewTaskId === undefined ? {} : { reviewTaskId: link.reviewTaskId }),
      ...(link.reenteredAt === undefined ? {} : { reenteredAt: [...link.reenteredAt] }),
      ...(findings === undefined ? {} : { findings }),
    };
  });
}
