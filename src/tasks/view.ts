/**
 * The read-only shapes a task's chain and links take in `read_task` and the
 * HTTP task detail. Pure functions over a task record; no I/O.
 */

import { commandText } from "./project-settings.ts";
import { linkWithOutput } from "./exec-link.ts";
import type { TaskLink } from "./links.ts";
import { openPersonLink } from "./person-link.ts";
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
            commandText(command),
          ),
        }),
    changes: link.changes,
    reviews: link.reviews,
    ...(link.commit === undefined ? {} : { commit: link.commit }),
  }));
}

/**
 * A task's links as a reader sees them, or undefined when it has no chain.
 * `findingsOf` gives a review task's findings, to show them on its link, and
 * `outputOf` the end of what an exec link wrote. `asked` is what the open person
 * link asks approval of.
 */
export function taskLinksView(
  task: Task,
  findingsOf?: (reviewTaskId: string) => readonly TaskFinding[] | undefined,
  outputOf?: (link: TaskLink) => string | undefined,
  asked?: object,
): readonly Record<string, unknown>[] | undefined {
  if (task.owner.type !== "project" || task.review !== undefined) return undefined;
  const shown = outputOf === undefined ? undefined : linkWithOutput(task);
  const asking = openPersonLink(task);
  return (task.links ?? []).map((link) => {
    const findings = link.reviewTaskId === undefined ? undefined : findingsOf?.(link.reviewTaskId);
    const logTail = link === shown ? outputOf?.(link) : undefined;
    return {
      number: link.number,
      kind: link.kind,
      state: link.state,
      startedAt: link.startedAt,
      ...(link.endedAt === undefined ? {} : { endedAt: link.endedAt }),
      ...(link.commit === undefined ? {} : { commit: link.commit }),
      ...(link.reviewTaskId === undefined ? {} : { reviewTaskId: link.reviewTaskId }),
      ...(link.taskId === undefined ? {} : { taskId: link.taskId }),
      ...(link.reenteredAt === undefined ? {} : { reenteredAt: [...link.reenteredAt] }),
      ...(link.returnedBy === undefined ? {} : { returnedBy: link.returnedBy }),
      ...(findings === undefined ? {} : { findings }),
      ...(logTail === undefined ? {} : { log_tail: logTail }),
      ...(asked === undefined || link !== asking ? {} : { asks: asked }),
    };
  });
}
