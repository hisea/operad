/**
 * What the desktop's views draw from a task, apart from how: the four step
 * bars (prepare, work, check, merge), the short time since a change, and the
 * Tasks table's groups by state.
 */
import type { TaskState, TaskSummary } from "../api/operad-api";

export type Bar = "done" | "now" | "todo" | "bad";

const ORDER = ["prepare", "work", "check", "merge"] as const;
const BAR_STEP: Readonly<Record<NonNullable<TaskSummary["step"]>, (typeof ORDER)[number]>> = {
  prepare: "prepare",
  work: "work",
  check: "check",
  merge: "merge",
  review: "merge",
};

/** Whether a pending task waits because its checks failed (the server's reason says so). */
export function checksFailed(task: TaskSummary): boolean {
  const reason = task.reason?.toLowerCase() ?? "";
  return task.state === "pending" && reason.includes("check") && reason.includes("fail");
}

/**
 * The four bars: a working task's steps before its step are done and its own
 * is now; a pending one has done all but the merge, its check broken when its
 * checks failed; a done one all four; a queued or closed one none.
 */
export function stepBars(task: TaskSummary): readonly Bar[] {
  if (task.state === "done") return ["done", "done", "done", "done"];
  if (task.state === "pending") return checksFailed(task) ? ["done", "done", "bad", "todo"] : ["done", "done", "done", "todo"];
  if (task.state !== "working") return ["todo", "todo", "todo", "todo"];
  const at = Math.max(0, ORDER.indexOf(BAR_STEP[task.step ?? "prepare"]));
  return ORDER.map((_, index) => (index < at ? "done" : index === at ? "now" : "todo"));
}

/** The time since `then`, short: 2m, 1h, 3d (under a minute is 0m). */
export function ago(now: number, then: number): string {
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** The Tasks table's order of groups. */
export const GROUP_ORDER: readonly TaskState[] = ["pending", "working", "queued", "done", "closed"];

/** Tasks grouped by state in the table's order, newest first in each; empty groups left out. */
export function groupByState(tasks: readonly TaskSummary[]): { readonly state: TaskState; readonly tasks: readonly TaskSummary[] }[] {
  return GROUP_ORDER.map((state) => ({
    state,
    tasks: tasks.filter((task) => task.state === state).sort((a, b) => b.updatedAt - a.updatedAt),
  })).filter((group) => group.tasks.length > 0);
}
