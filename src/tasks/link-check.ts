/**
 * Checks a task record's links against its state and step: at most one open
 * link, its kind matches the step or the person link a pending chain waits at,
 * numbering increases, and a return went to the link the chain rules name. Used
 * by tests and by doctor for open tasks.
 */

import { isProjectCheck } from "./chain-run.ts";
import { onlyPersonEnds, personLinkAt } from "./person-link.ts";
import { failureReturnTarget, personReplyReturnTarget } from "./rules.ts";
import {
  expectedLinkKind,
  hasTaskLinks,
  linkChainOf,
  ownLinkPosition,
  taskLinks,
  type TaskLink,
} from "./links.ts";
import type { ChainRun, Task } from "./types.ts";

const STATES = new Set([
  "open",
  "passed",
  "failed",
  "returned",
  "stoppedByPerson",
  "stoppedByRestart",
]);

function returnProblem(task: Task, linkNumber: number): string | undefined {
  const links = taskLinks(task);
  const link = links.find((item) => item.number === linkNumber);
  if (link === undefined) return `link ${linkNumber} is returned but does not exist`;
  const cause = link.returnedBy;
  if (cause !== "failure" && cause !== "person") {
    return `link ${link.id} returned without a cause`;
  }
  const chain = linkChainOf(task);
  const position = chain.findIndex((item) => item.kind === link.kind);
  if (position < 0) return `link ${link.id} has a kind not in its chain`;
  const targetPosition =
    cause === "failure"
      ? failureReturnTarget(chain, position)
      : personReplyReturnTarget(chain, position);
  if (targetPosition === undefined) {
    return `link ${link.id} returned but the chain names no target`;
  }
  const targetKind = chain[targetPosition]?.kind;
  if (targetKind === undefined) return `link ${link.id} returned to a missing kind`;
  let targetNumber: number | undefined;
  for (const item of links) {
    if (item.kind === targetKind && item.number < link.number) {
      if (targetNumber === undefined || item.number > targetNumber) targetNumber = item.number;
    }
  }
  if (targetNumber === undefined) {
    return `link ${link.id} returned to kind "${targetKind}", but no such link ran before it`;
  }
  if (link.returnedTo !== targetNumber) {
    return `link ${link.id} returned to ${link.returnedTo ?? "nothing"} instead of link ${targetNumber}`;
  }
  return undefined;
}

/** Undefined when the task's links agree with its state and step; otherwise why not. */
export function linkProblem(task: Task): string | undefined {
  const links = taskLinks(task);
  let previous = 0;
  for (const link of links) {
    if (!Number.isInteger(link.number) || link.number <= previous) {
      return `link numbers are not strictly increasing at ${link.id}`;
    }
    previous = link.number;
    if (link.id !== `${task.id}-${link.number}`) {
      return `link id ${link.id} is not ${task.id}-${link.number}`;
    }
    if (!STATES.has(link.state)) return `link ${link.id} has state ${link.state}`;
    if (!Number.isFinite(link.startedAt)) return `link ${link.id} has no start time`;
    if (link.state === "open") {
      if (link.endedAt !== undefined) return `open link ${link.id} has an end time`;
    } else {
      if (link.endedAt === undefined) return `ended link ${link.id} has no end time`;
      if (link.endedAt < link.startedAt) return `link ${link.id} ended before it started`;
    }
    for (const time of link.reenteredAt ?? []) {
      if (time < link.startedAt) return `link ${link.id} was entered again before it started`;
    }
    if (link.state === "returned") {
      const problem = returnProblem(task, link.number);
      if (problem !== undefined) return problem;
    }
  }
  const open = links.filter((link) => link.state === "open");
  if (open.length > 1) return `task ${task.id} has ${open.length} open links`;
  const state = task.state;
  const step = task.step;
  const activeStep =
    state === "working" && (step === "work" || step === "check" || step === "review");
  const waitsForPerson = state === "pending" && personLinkAt(task) !== undefined;
  if (!activeStep && !waitsForPerson && open.length > 0) {
    return `task ${task.id} has an open link at ${state}${step === undefined ? "" : ` ${step}`}`;
  }
  if (!hasTaskLinks(task)) {
    if (links.length > 0) return `task ${task.id} has no chain but has links`;
    return undefined;
  }
  if (activeStep) {
    if (open.length === 0) return `task ${task.id} is working at ${step} with no open link`;
    const link = open[0];
    if (link === undefined) return `task ${task.id} has no open link`;
    const kind = expectedLinkKind(task, step);
    const chainLink = linkChainOf(task).find((item) => item.kind === link.kind);
    const chain = linkChainOf(task);
    const separate = step === "work" && chainLink?.doer === "agent" && !chainLink.changes && !chainLink.reviews &&
      chain.findIndex((item) => item.kind === link.kind) < chain.findIndex((item) => item.kind === kind) ||
      step === "work" && task.chainRun !== undefined && chainLink?.doer === "agent" && !chainLink.reviews &&
      chain.indexOf(chainLink) !== ownLinkPosition(chain);
    if (link.kind !== kind && !separate) {
      return `open link ${link.id} has kind "${link.kind}", but step ${step} needs "${kind}"`;
    }
    if (separate && (task.agent !== undefined || task.agentModel !== undefined)) {
      return `task ${task.id} has an agent while link ${link.id} runs separately`;
    }
    if (!separate && link.taskId !== undefined) return `link ${link.id} names another task`;
    // A chain begins its review link before the review's task is opened, and reads no commit until then.
    const opening = task.chainRun !== undefined && link.reviewTaskId === undefined && link.commit === undefined;
    if (step === "review" && !opening && (link.reviewTaskId === undefined || link.reviewTaskId.length === 0)) {
      return `review link ${link.id} does not name its review task`;
    }
  }
  const chain = linkChainOf(task);
  for (const link of links) {
    const position = chain.findIndex((item) => item.kind === link.kind);
    for (const earlier of chain.slice(0, Math.max(position, 0))) {
      const prior = links.find((item) => item.number < link.number && item.kind === earlier.kind &&
        (item.state === "passed" || (item.reenteredAt?.length ?? 0) > 0));
      if (prior === undefined) return `link ${link.id} opened before "${earlier.kind}" passed`;
    }
  }
  return task.chainRun === undefined ? undefined : chainRunProblem(task, task.chainRun);
}

/**
 * Why a chain's exec links are none: the server runs each, every run is a new
 * link, and only the project's check says that a revision passed its checks. A
 * merged revision had the check of its merge.
 */
function execLinksProblem(task: Task): string | undefined {
  const chain = linkChainOf(task);
  const links = taskLinks(task);
  const execs = new Set(chain.filter((link) => link.doer === "exec").map((link) => link.kind));
  for (const link of links) {
    if (!execs.has(link.kind)) continue;
    if (link.taskId !== undefined) return `exec link ${link.id} names a task, but the server runs it`;
    if (link.reenteredAt !== undefined) return `exec link ${link.id} was entered again`;
  }
  const check = chain.find(isProjectCheck);
  if (check === undefined || task.head === 0 || task.checked !== task.head || task.merged === task.head) {
    return undefined;
  }
  return links.some((link) => link.kind === check.kind && link.state === "passed")
    ? undefined
    : `task ${task.id} has passed checks on revision ${task.head} with no passed check link`;
}

/** When a link last began: its start, or the last time it was entered again. */
function lastBegun(link: TaskLink): number {
  return link.reenteredAt?.at(-1) ?? link.startedAt;
}

/** Why a chain's stored place disagrees with its links, state and approvals. */
function chainRunProblem(task: Task, run: ChainRun): string | undefined {
  const chain = linkChainOf(task);
  const links = taskLinks(task);
  const { position, rounds, news } = run;
  if (!Number.isInteger(position) || position < 0 || position > chain.length) {
    return `task ${task.id} stands at ${position} of a chain of ${chain.length} links`;
  }
  if (!Number.isInteger(rounds) || rounds < 0) return `task ${task.id} counts ${rounds} returns`;
  if (!Number.isInteger(news) || news < 0 || news > task.messages.length) {
    return `task ${task.id} has no message ${news} to give`;
  }
  const open = links.find((link) => link.state === "open");
  if (open !== undefined && open.kind !== chain[position]?.kind) {
    return `open link ${open.id} is not where the chain stands, at "${chain[position]?.kind ?? "its end"}"`;
  }
  if (open !== undefined && task.accepted) return `task ${task.id} is accepted while link ${open.id} runs`;
  if (task.step === "check" && task.agent !== undefined) {
    return `task ${task.id} has an agent while its check runs`;
  }
  // A chain that changed nothing ends without its check and review.
  if (task.state === "done" && task.changed !== true) return undefined;
  if (task.state === "done" && task.merged !== task.head) return `task ${task.id} is done but not merged`;
  let begun = 0;
  for (const earlier of chain.slice(0, position)) {
    const last = links.findLast((link) => link.kind === earlier.kind);
    if (last?.state !== "passed") return `task ${task.id} went past "${earlier.kind}", which did not pass`;
    if (lastBegun(last) < begun) {
      return `task ${task.id} kept "${earlier.kind}" from before an earlier link ran again`;
    }
    begun = lastBegun(last);
  }
  if (open !== undefined && lastBegun(open) < begun) {
    return `open link ${open.id} began before the link it follows`;
  }
  return reviewLinkProblem(task) ?? execLinksProblem(task) ?? personLinksProblem(task);
}

/**
 * Why a chain's person links are none: one is open exactly while its chain is
 * pending at it, unless a closed earlier task or a proposal holds the chain. It
 * runs nothing, so it never fails, is never resumed, and is new each time. Only
 * the person accepts a chain that asks them.
 */
function personLinksProblem(task: Task): string | undefined {
  const persons = new Set(linkChainOf(task).filter((link) => link.doer === "person").map((link) => link.kind));
  const links = taskLinks(task);
  for (const link of links) {
    if (!persons.has(link.kind)) continue;
    if (link.taskId !== undefined) return `person link ${link.id} names a task, but a person does it`;
    if (link.reenteredAt !== undefined) return `person link ${link.id} was entered again`;
    if (link.state === "failed" || link.state === "stoppedByRestart") {
      return `person link ${link.id} is ${link.state}, but it runs nothing`;
    }
  }
  if (task.accepted && task.acceptedBy !== "person" && onlyPersonEnds(task)) {
    return `task ${task.id} was accepted by ${task.acceptedBy ?? "nobody"}, not by the person its chain asks`;
  }
  if (personLinkAt(task) === undefined) return undefined;
  if (task.state === "working") return `task ${task.id} works at a person link`;
  if (task.state !== "pending") return undefined;
  if (task.agent !== undefined) return `task ${task.id} has an agent while it waits for the person`;
  if (task.proposed === true || task.reason?.startsWith("after task ") === true) return undefined;
  return links.some((link) => link.state === "open")
    ? undefined
    : `task ${task.id} waits at a person link that is not open`;
}

/** Why a chain's review links disagree with the review tasks they name. */
function reviewLinkProblem(task: Task): string | undefined {
  const reviews = new Set(linkChainOf(task).filter((link) => link.reviews).map((link) => link.kind));
  for (const link of taskLinks(task)) {
    if (!reviews.has(link.kind)) {
      if (link.reviewTaskId !== undefined) return `link ${link.id} names a review but is none`;
      continue;
    }
    if (link.taskId !== undefined) return `review link ${link.id} names a task that is not its review`;
    if (link.state === "passed" && link.reviewTaskId === undefined) {
      return `review link ${link.id} passed without a review task`;
    }
    if (link.reviewTaskId !== undefined && link.commit === undefined) {
      return `review link ${link.id} does not say which commit it reads`;
    }
    if (link.reviewTaskId?.startsWith(`${task.id}-`) === true && link.reviewTaskId !== link.id) {
      return `review link ${link.id} names the review of another link, ${link.reviewTaskId}`;
    }
  }
  return undefined;
}
