import { expiredFamily } from "../../src/tasks/retention.ts";
import { TaskIndex } from "../../src/tasks/task-index.ts";
import type { Task } from "../../src/tasks/types.ts";

/** The runs a removal pass takes now, asked of every stored task at once. */
export function expiredRuns(
  all: readonly Task[],
  keptDays: (run: Task) => number,
  now: number,
): readonly (readonly Task[])[] {
  const index = new TaskIndex(all);
  return all.flatMap((run) => {
    const family = expiredFamily(index, run.id, keptDays, now);
    return family === undefined ? [] : [family];
  });
}
