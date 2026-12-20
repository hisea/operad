/**
 * The steps of a task on the phone (boards `TaskChain`, `TaskChainCheck`, `TaskChainReview`, `TaskChainMany`): the tabs under the
 * bar and what each shows. The grouping, the counts, what failed and what a restart cut off are the functions of ./chain.ts, the
 * desktop's own; this file only chooses and measures. Pure; the phone's views draw it.
 */
import type { TaskDetail, TaskLink, TaskSummary } from "../api/operad-api";
import {
  linkPills,
  linkRecord,
  linkRunTime,
  linkView,
  presentLink,
  recordIcon,
  runStarts,
  runResult,
  runRows,
  runsOfStep,
  shownLink,
  type LinkView,
  type RunRow,
} from "./chain";
import { formatMessageTime } from "./chatpage";
import type { StateIcon } from "./stateicon";

type Detail = Pick<TaskDetail, "chain" | "links"> & { readonly step?: TaskDetail["step"] };

/** One tab of the row under the bar: a step, not a run. */
export interface StepTab {
  /** The step's kind, which is also its name. */
  readonly id: string;
  /** How many times it ran, when more than once. */
  readonly count?: number;
  /** A run that works now, or the latest run failed; a run cut off by a restart is neither. */
  readonly mark?: "now" | "failed";
  /** A step not begun: dimmed, and a press does nothing. */
  readonly later: boolean;
}

/** The tabs of a task with a chain, in the order of its progress; none for a task with no chain or before its detail is read. */
export function stepTabs(task: Pick<TaskSummary, "state" | "progress">, detail: Detail | undefined): readonly StepTab[] {
  if (task.progress === undefined || detail?.links === undefined) return [];
  return linkPills(task, detail).map((pill) => ({
    id: pill.kind,
    ...(pill.count === undefined ? {} : { count: pill.count }),
    ...(pill.dot === undefined ? {} : { mark: pill.dot }),
    later: pill.number === undefined,
  }));
}

/** What the person chose: a step, and a run of it when it is not the latest (a record's number and the time that run began). Nothing chosen follows the present step. */
export interface Chosen {
  readonly kind?: string;
  readonly run?: number;
  readonly at?: number;
}

/** When a run began: the time of its last entry. */
export function enteredAt(link: TaskLink): number {
  return link.reenteredAt?.at(-1) ?? link.startedAt;
}

/**
 * One run of a record that was gone back into: the record as it stood in that round. The server tells nothing of how an earlier round
 * ended, so it is neutral (no result, no findings, no approval) and ends where the next round began.
 */
function roundOf(link: TaskLink, round: number): TaskLink {
  const starts = runStarts(link);
  const { findings: _findings, asks: _asks, endedAt: _endedAt, reenteredAt: _reenteredAt, ...rest } = link;
  const next = starts[round + 1];
  return {
    ...rest,
    state: "stopped",
    startedAt: starts[0] ?? link.startedAt,
    ...(round === 0 ? {} : { reenteredAt: starts.slice(1, round + 1) }),
    ...(next === undefined ? {} : { endedAt: next }),
  };
}

/** The run shown: the chosen run of the chosen step (in the round chosen), else its latest, else the present step's (as the desktop's `presentLink`). */
export function shownStep(detail: Detail, chosen: Chosen): TaskLink | undefined {
  if (chosen.kind === undefined) return presentLink(detail);
  const runs = runsOfStep(detail, chosen.kind);
  const wanted = runs.find((run) => run.number === chosen.run) ?? runs.at(-1);
  if (wanted === undefined) return presentLink(detail);
  const starts = runStarts(wanted);
  const round = chosen.at === undefined ? -1 : starts.indexOf(chosen.at);
  const link = shownLink(detail, wanted.number);
  return round < 0 || round === starts.length - 1 || link === undefined ? link : roundOf(link, round);
}

/** A tap on a tab: the same object when it changes nothing (the tab shown, or one not begun). */
export function chooseStep(chosen: Chosen, tab: StepTab, shownKind: string | undefined): Chosen {
  if (tab.later || tab.id === shownKind) return chosen;
  return { kind: tab.id };
}

/** A tap on an earlier run (its record's number and the time its round began): it is shown in the same place; the latest run is followed again. */
export function chooseRun(detail: Detail, shown: TaskLink, number: number, at: number): Chosen {
  const latest = runsOfStep(detail, shown.kind).at(-1);
  return latest !== undefined && latest.number === number && enteredAt(latest) === at ? { kind: shown.kind } : { kind: shown.kind, run: number, at };
}

/** What shows the step; the chain's own agent step is the chat. */
export function stepContent(detail: Detail, link: TaskLink | undefined): LinkView {
  return link === undefined ? "own" : linkView(detail, link);
}

/** Whether the message field stands at the foot: it belongs to the chat. */
export function fieldShown(content: LinkView): boolean {
  return content === "own";
}

/** The width at which a name is cut, at the default text size. */
export const NAME_WIDTH = 132;

/** The width at which a name is cut at a text size: it grows with the text, so the same letters stay. */
export function nameLimit(scale: number): number {
  return Math.round(NAME_WIDTH * Math.max(1, scale));
}

/** Whether a name was cut: its drawn width has come to the limit of its text size. */
export function nameCut(drawnWidth: number, scale = 1): boolean {
  return drawnWidth >= nameLimit(scale) - 0.5;
}

/** How many lines of the end of a log the box shows. */
export const LOG_LINES = 12;

/** The end of a log: its last lines, without the empty ones at the end. */
export function logEnd(output: string, lines = LOG_LINES): string {
  return output.trimEnd().split("\n").slice(-lines).join("\n");
}

/** The line over a step's content: the icon, the result, how long it took and when it began. */
export interface StepLine {
  readonly icon: StateIcon;
  /** What it came to; while it runs, the state's word. */
  readonly text: string;
  /** Red only when the run failed, never for what a review found. */
  readonly failed: boolean;
  readonly took?: string;
  readonly at: string;
}

/** The line of a run. */
export function stepLine(detail: Detail, link: TaskLink, now: number): StepLine {
  const result = runResult(detail, link);
  const took = linkRunTime(detail, link, link.state === "open" ? now : 0);
  // A person's step says what the desktop says of it ("waiting for you", "approved by you"): the record's words, not a run's result.
  const person = linkView(detail, link) === "person";
  return {
    icon: recordIcon(detail, link),
    text: person ? linkRecord(detail, link, now).state : (result.text ?? linkRecord(detail, link, now).state),
    failed: result.failed,
    ...(took === undefined ? {} : { took }),
    at: formatMessageTime(enteredAt(link)),
  };
}

/** The earlier runs of the shown step, newest first: every run but the shown one. */
export function otherRuns(detail: Detail, shown: TaskLink, now: number): readonly RunRow[] {
  return runRows(detail, shown.kind, now).filter((row) => !(row.number === shown.number && row.startedAt === enteredAt(shown)));
}

