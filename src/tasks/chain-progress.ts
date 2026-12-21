/**
 * How far a task's chain is, one entry for each link of the chain in its order:
 * what a list of tasks shows of it. Pure functions over a task record; no I/O.
 */

import { isProjectCheck } from "./chain-run.ts";
import { hasTaskLinks, linkChainOf, linkFailed, nextLinkToRun, taskLinks, type TaskLink } from "./links.ts";
import { openPersonLink } from "./person-link.ts";
import type { Task } from "./types.ts";

/**
 * Where a link of a chain stands: `later` is one that has not begun, or that
 * waits for a place, and `stopped` one that ran and ended without passing or
 * failing: the person or a restart ended it, or the person sent it back.
 */
export type LinkProgressState = "passed" | "running" | "waiting" | "failed" | "stopped" | "later";

/** One link of a chain with how it stands and how often it ran. */
export interface LinkProgress {
  readonly kind: string;
  readonly doer: string;
  readonly state: LinkProgressState;
  /** How many times it ran, the running one included; a restart of the server does not count. */
  readonly runs: number;
  /** How many of its runs failed. */
  readonly failures: number;
  /** How many times the chain came back to it and it was entered again; a run after its own failure is none. */
  readonly sentBack: number;
  /** True for the project's check when its link has no commands: it has no bar. */
  readonly runsNothing?: true | undefined;
  /** When its last run began and ended. */
  readonly startedAt?: number | undefined;
  readonly endedAt?: number | undefined;
}

/** The place in the chain a task stands at; the chain's length at its end. */
function positionOf(task: Task): number {
  const chain = linkChainOf(task);
  if (task.chainRun !== undefined) return task.chainRun.position;
  const last = taskLinks(task).at(-1);
  const at = (kind: string | undefined): number => chain.findIndex((link) => link.kind === kind);
  if (last?.state === "open" || (task.state === "pending" && last?.state === "failed")) {
    return at(last.kind);
  }
  if (task.state === "queued" || (task.state === "working" && task.step !== "merge")) {
    return Math.max(0, at(nextLinkToRun(task)?.link.kind));
  }
  return chain.length;
}

/** How the last run of a link ended, for a link the chain has behind it or left. */
function outcomeOf(last: TaskLink | undefined): LinkProgressState {
  if (last === undefined) return "later";
  if (last.state === "passed") return "passed";
  return linkFailed(last) ? "failed" : "stopped";
}

function stateAt(task: Task, index: number, position: number, last: TaskLink | undefined): LinkProgressState {
  // Done may end a chain before its last link, or at one that failed: each link keeps how it ended.
  if (task.state === "done" || task.state === "closed" || task.step === "merge") return outcomeOf(last);
  if (index < position) return outcomeOf(last);
  if (index > position || task.state === "queued") return "later";
  if (task.state === "working") return "running";
  if (openPersonLink(task) !== undefined) return "waiting";
  return last?.state === "failed" ? "failed" : "waiting";
}

/** A chain's links and how each stands, or undefined for a task with no chain. */
export function chainProgress(task: Task): readonly LinkProgress[] | undefined {
  if (!hasTaskLinks(task)) return undefined;
  const position = positionOf(task);
  return linkChainOf(task).map((link, index) => {
    const records = taskLinks(task).filter((item) => item.kind === link.kind);
    const last = records.at(-1);
    const counted = records.filter((item) => item.state !== "stoppedByRestart");
    const startedAt = last?.reenteredAt?.at(-1) ?? last?.startedAt;
    const state = stateAt(task, index, position, last);
    // A check that failed is shown even so: a review that changed files fails there.
    const runsNothing = isProjectCheck(link) && (link.commands?.length ?? 0) === 0 && state !== "failed";
    return {
      kind: link.kind,
      doer: link.doer,
      state,
      ...(runsNothing ? { runsNothing } : {}),
      runs: counted.reduce((sum, item) => sum + 1 + (item.reenteredAt?.length ?? 0), 0),
      failures: counted.reduce((sum, item) => sum + (item.earlierFailures ?? 0) + (linkFailed(item) ? 1 : 0), 0),
      // Entered again after its own failure, it was not sent back.
      sentBack: counted.reduce((sum, item) => sum + (item.reenteredAt?.length ?? 0) - (item.earlierFailures ?? 0), 0),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(last?.endedAt === undefined ? {} : { endedAt: last.endedAt }),
    };
  });
}
