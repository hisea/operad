/**
 * What the desktop's views draw from a task, apart from how: the step bars
 * (of prepare, work, check, merge, or a chain's links), the short time since a
 * change, the Tasks table's columns, and its groups by state.
 */
import type { CheckResult, TaskDetail, TaskState, TaskSummary } from "../api/operad-api";
import { chainBars } from "./chain";
import { WORDS } from "./words";

export type Bar = "done" | "now" | "todo" | "bad";

const ORDER = ["prepare", "work", "check", "merge"] as const;
const BAR_STEP: Readonly<Record<NonNullable<TaskSummary["step"]>, (typeof ORDER)[number]>> = {
  prepare: "prepare",
  work: "work",
  check: "check",
  merge: "merge",
  review: "merge",
};

/**
 * Whether a pending task's latest check failed (from `check.passed`, never from
 * words in `reason`). A chain says which link it stopped at: its commands.
 */
export function checksFailed(task: TaskSummary, check?: CheckResult): boolean {
  if (task.progress !== undefined) {
    return task.state === "pending" && task.progress.some((link) => link.state === "failed" && link.doer === "exec");
  }
  return task.state === "pending" && check?.passed === false;
}

/**
 * The check result shown as a task's present state: omits an earlier failed
 * check while the task is working again (it is already reworking or re-checking),
 * and a check of earlier work of a chain, which may wait at a link before its next check.
 */
export function visibleCheck(task: Pick<TaskSummary, "state" | "progress">, check?: CheckResult): CheckResult | undefined {
  if (check === undefined) return undefined;
  if (task.progress !== undefined && !check.current) return undefined;
  if (task.state === "working" && check.passed === false) return undefined;
  return check;
}

/**
 * A chain's bar has one segment for each of its links. A task with no chain has
 * one for each of the steps the server says it has (the four, from a server that
 * does not say): a working task's steps before its step are done and its own is
 * now; a pending one has done all but the merge, its check broken when its check
 * result says `passed === false`; a done one all; a queued or closed one none.
 * A review has only its one bar.
 */
export function stepBars(task: TaskSummary, check?: CheckResult): readonly Bar[] {
  if (task.progress !== undefined) return chainBars(task.progress);
  if (task.reviewOf !== undefined) {
    if (task.state === "done") return ["done"];
    if (task.state === "queued" || task.state === "closed") return ["todo"];
    if (checksFailed(task, check)) return ["bad"];
    return ["now"];
  }
  const steps = task.steps ?? ORDER;
  if (task.state === "done") return steps.map(() => "done");
  if (task.state === "pending") {
    const failed = checksFailed(task, check);
    return steps.map((step) => (step === "merge" ? "todo" : step === "check" && failed ? "bad" : "done"));
  }
  if (task.state !== "working") return steps.map(() => "todo");
  // A step it has no bar for (a check with no commands) shows at the next one, or at the last.
  const current = ORDER.indexOf(BAR_STEP[task.step ?? "prepare"]);
  const next = steps.findIndex((step) => ORDER.indexOf(step) >= current);
  const at = next < 0 ? steps.length - 1 : next;
  return steps.map((_, index) => (index < at ? "done" : index === at ? "now" : "todo"));
}

/**
 * Whether the current step bar pulses: a task that is working and not waiting
 * for the person (an open question). Queued, pending, failed, done and closed
 * tasks do not move.
 */
export function barPulses(task: Pick<TaskSummary, "state" | "step">, options: { readonly asking?: boolean } = {}): boolean {
  return task.state === "working" && options.asking !== true;
}

/**
 * Which optional columns of the Tasks table fit beside a title of at least
 * 240px, steps (104), actions (84) and 16px gaps. Drops model first, then id.
 */
export function tasksTableColumns(availableWidth: number): { readonly showModel: boolean; readonly showId: boolean } {
  // 240 (title min) + 104 (steps) + 108 (id) + 156 (agent and model) + 84 (actions) + 4 * 16 (gaps) = 756
  const showModel = availableWidth >= 756;
  // 240 (title min) + 104 (steps) + 108 (id) + 84 (actions) + 3 * 16 (gaps) = 584
  const showId = availableWidth >= 584;
  return { showModel, showId };
}

/** The time since `then`, short: 2m, 1h, 3d (under a minute is 0m). */
export function ago(now: number, then: number): string {
  const minutes = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 60) return WORDS.spanText({ minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return WORDS.spanText({ hours });
  return WORDS.spanText({ days: Math.floor(hours / 24) });
}

/** The Tasks table's order of groups. */
export const GROUP_ORDER: readonly TaskState[] = ["pending", "working", "queued", "done", "closed"];

/** The Tasks page's filter options, in order (ADR 0002 D2). */
export type TasksFilter = "active" | "done" | "closed";
export const TASKS_FILTERS: readonly TasksFilter[] = ["active", "done", "closed"];

/** Tasks shown by a Tasks page filter: Active shows Pending, Working and Queued; Done and Closed show their own state. */
export function filterTasks(tasks: readonly TaskSummary[], filter: TasksFilter): readonly TaskSummary[] {
  if (filter === "active") {
    return tasks.filter((task) => task.state === "pending" || task.state === "working" || task.state === "queued");
  }
  return tasks.filter((task) => task.state === filter);
}

/** Tasks grouped by state in the table's order, newest first in each; empty groups left out. */
export function groupByState(tasks: readonly TaskSummary[]): { readonly state: TaskState; readonly tasks: readonly TaskSummary[] }[] {
  return GROUP_ORDER.map((state) => ({
    state,
    tasks: tasks.filter((task) => task.state === state).sort((a, b) => b.updatedAt - a.updatedAt),
  })).filter((group) => group.tasks.length > 0);
}

/** A length of time, short: 48s, 3m 48s, 1h 2m. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return WORDS.durationText({ seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return WORDS.durationText({ minutes, seconds: seconds % 60 });
  return WORDS.durationText({ hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/** How long until `formatDuration` of an elapsed time changes, in milliseconds: every second with seconds shown, then every minute. */
export function durationChangeDelay(elapsed: number): number {
  const ms = Math.max(0, elapsed);
  const seconds = Math.round(ms / 1000);
  const target = seconds < 3600 ? seconds + 1 : (Math.floor(seconds / 60) + 1) * 60;
  return Math.max(1, Math.ceil((target - 0.5) * 1000 - ms));
}

/** How long until `ago` of an elapsed time changes, in milliseconds: its whole minutes change at each minute. */
export function agoChangeDelay(elapsed: number): number {
  const ms = Math.max(0, elapsed);
  const minutes = Math.floor(ms / 60_000);
  return Math.max(1, Math.ceil((minutes + 1) * 60_000 - ms));
}

/**
 * How long the task's latest finished check took, from the detail's links: the last link
 * of the check kind (the chain's command link, or "check") that has ended. Undefined for a
 * task whose detail has no links (opened before they existed), one with no finished check,
 * or times that do not add up: never guessed.
 */
export function checkDuration(detail: Pick<TaskDetail, "links" | "chain"> | undefined): string | undefined {
  const links = detail?.links;
  if (links === undefined) return undefined;
  const kind = detail?.chain?.find((link) => link.doer === "exec")?.kind ?? "check";
  const link = links.findLast((item) => item.kind === kind && item.endedAt !== undefined);
  if (link === undefined || link.endedAt === undefined || link.endedAt < link.startedAt) return undefined;
  return formatDuration(link.endedAt - link.startedAt);
}

/** Whether the dot of the working line pulses; the line is gone while words arrive. */
export function workingDotPulses(
  source: { readonly task?: Pick<TaskSummary, "state" | "step">; readonly turnStartedAt?: number; readonly output: string; readonly asking: boolean } | undefined,
): boolean {
  if (source === undefined || source.output !== "") return false;
  return source.task === undefined ? source.turnStartedAt !== undefined : source.task.state === "working" && barPulses(source.task, { asking: source.asking });
}

/** A time span the way the app says it: `45m`, `2h 5m`, `3d 4h`. */
export function span(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return WORDS.spanText({ minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return WORDS.spanText(minutes % 60 === 0 ? { hours } : { hours, minutes: minutes % 60 });
  const days = Math.floor(hours / 24);
  return WORDS.spanText(hours % 24 === 0 ? { days } : { days, hours: hours % 24 });
}
