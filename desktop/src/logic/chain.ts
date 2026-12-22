/**
 * A task's chain as the desktop shows it: one row for the whole chain in the
 * lists, with a bar of one segment for each link and a line for the link it
 * stands at; each link in an opened row; and, in the opened task, which link is
 * shown and what shows it. All of it is read from the task as the server sends
 * it. A task with no `progress` (opened before chains, a bot's, or of an older
 * server) has none of this and is shown as before. Pure; the views draw it.
 */
import type { LinkProgress, Review, TaskDetail, TaskFile, TaskLink, TaskSummary } from "../api/operad-api";
import { ago, agoChangeDelay, durationChangeDelay, formatDuration, type Bar } from "./steps";
import { taskReasonText } from "./serverlines";
import { namedStateIcon, type StateIcon } from "./stateicon";
import { STATE_WORDS, STEP_WORDS, WORDS } from "./words";

type ChainState = Pick<TaskSummary, "progress">;
type StandingChain = Pick<TaskSummary, "state" | "step" | "progress">;

/**
 * An id the server gives to the task that runs a link: the chain's own id with the link's number.
 * Only the server makes task ids, and it gives this shape to links alone: no tool or route takes an id.
 */
const LINK_TASK_ID = /^(\d{6}-[2-9a-z]{4})-\d+$/;

/** The task whose chain a task runs a link of, by the two ids alone. */
export function chainIdOf(id: string, tasks: readonly Pick<TaskSummary, "id" | "progress">[] = []): string | undefined {
  const made = LINK_TASK_ID.exec(id)?.[1];
  if (made !== undefined) return made;
  const parent = /^(.+)-\d+$/.exec(id)?.[1];
  return tasks.find((task) => task.id === parent && task.progress !== undefined)?.id;
}

/** The tasks that are rows: a task that runs a link of a chain is shown in the chain's row and has none of its own. */
export function chainRows(tasks: readonly TaskSummary[]): readonly TaskSummary[] {
  return tasks.filter((task) => chainIdOf(task.id, tasks) === undefined);
}

/** The link a chain stands at, or undefined when it waits for a place, is at its end, merges, ended or has no chain. */
export function currentLink(task: StandingChain): LinkProgress | undefined {
  // A link the person ended the chain at keeps its failure; the chain does not stand at it any more.
  if (task.state === "done" || task.state === "closed" || task.step === "merge") return undefined;
  return task.progress?.find((link) => link.state === "running" || link.state === "waiting" || link.state === "failed");
}

/** Whether a chain stopped at a link that failed: its returns are used up, or nothing could return. */
export function chainFailed(task: Pick<TaskSummary, "state" | "progress">): boolean {
  return task.state === "pending" && currentLink(task)?.state === "failed";
}

const LINK_BAR: Readonly<Record<LinkProgress["state"], Bar>> = {
  passed: "done",
  running: "now",
  waiting: "now",
  failed: "bad",
  stopped: "todo",
  later: "todo",
};

/**
 * The bar of a chain: one segment for each of its links that runs something, in
 * order. While one that runs nothing is passed through, the segment before it is now.
 */
export function chainBars(progress: readonly LinkProgress[]): readonly Bar[] {
  const bars: Bar[] = [];
  for (const link of progress) {
    if (link.runsNothing !== true) bars.push(LINK_BAR[link.state]);
    else if (link.state === "running" && bars.length > 0) bars[bars.length - 1] = "now";
  }
  return bars;
}

/** Whether a task's reason is the server's line for a full queue. */
function waitsForPlace(task: Pick<TaskSummary, "reason" | "reasonLine">): boolean {
  if (task.reasonLine?.code === "queue-full") return true;
  return task.reason !== undefined && /^queue ".*" is full$/.test(task.reason);
}

/** Whether a task's reason is the server's line that it waits for acceptance. */
function waitsForAcceptance(task: Pick<TaskSummary, "reason" | "reasonLine">): boolean {
  return task.reasonLine?.code === "waiting-for-acceptance" || task.reason === "waiting for acceptance";
}

/** How long a link ran, or has run until now, in milliseconds; undefined when it did not begin or its times do not add up. */
function ranFor(link: LinkProgress, now: number): number | undefined {
  if (link.startedAt === undefined) return undefined;
  const until = link.state === "running" ? now : link.endedAt;
  return until === undefined || until < link.startedAt ? undefined : until - link.startedAt;
}

function linkTime(link: LinkProgress, now: number): string | undefined {
  const ms = ranFor(link, now);
  return ms === undefined ? undefined : formatDuration(ms);
}

/** The time in a chain's row as the board writes it: whole minutes for an agent's link, with seconds for the others. */
function rowTime(link: LinkProgress, now: number): string | undefined {
  const ms = ranFor(link, now);
  return ms !== undefined && link.doer === "agent" && ms >= 60_000 ? ago(ms, 0) : linkTime(link, now);
}

function durationDelay(startedAt: number, now: number): number {
  return now < startedAt ? startedAt - now : durationChangeDelay(now - startedAt);
}

function agoDelay(startedAt: number, now: number): number {
  return now < startedAt ? startedAt - now : agoChangeDelay(now - startedAt);
}

/** How long until the running time in a task's row changes; undefined when no time there is ticking. */
export function chainLineChangeIn(task: TaskSummary, now: number): number | undefined {
  if (task.progress === undefined || task.state !== "working" || task.step === "prepare" || task.step === "merge" || waitsForPlace(task)) return undefined;
  const link = currentLink(task);
  if (link?.state !== "running" || link.startedAt === undefined) return undefined;
  if (link.doer === "agent") {
    const elapsed = now - link.startedAt;
    if (elapsed < 60_000) return Math.min(durationDelay(link.startedAt, now), Math.max(1, 60_000 - elapsed));
    return agoDelay(link.startedAt, now);
  }
  return durationDelay(link.startedAt, now);
}

/** How long until any running link's time in the opened row changes; undefined when none is ticking. */
export function chainRowLinksChangeIn(task: TaskSummary, now: number): number | undefined {
  let best: number | undefined;
  for (const link of task.progress ?? []) {
    if (link.state !== "running" || link.startedAt === undefined || waitsForPlace(task)) continue;
    const delay = durationDelay(link.startedAt, now);
    if (best === undefined || delay < best) best = delay;
  }
  return best;
}

/** What is said of a link that ran more than once: the number of returns to it, or of its failures. */
function againText(link: LinkProgress): string | undefined {
  if (link.sentBack > 1) return WORDS.sentBack(link.sentBack);
  if (link.runs === 2) return WORDS.secondTime;
  return link.runs > 2 && link.failures > 1 ? WORDS.failedTimes(link.failures) : undefined;
}

/**
 * The name a person sees for a step's kind: the four built-in kinds by their ids (a project's own step with one of
 * these ids is the built-in one), every other kind as the project named it.
 */
export function kindName(kind: string): string {
  if (kind === "code") return WORDS.kindCode;
  if (kind === "check") return WORDS.kindCheck;
  if (kind === "review") return WORDS.kindReview;
  if (kind === "merge") return WORDS.kindMerge;
  return kind;
}

const said = (parts: readonly (string | undefined)[]): string =>
  WORDS.joined(parts.filter((part): part is string => part !== undefined && part !== ""));

/**
 * The line of a chain's row: the kind of the link that runs with its time, or
 * what the chain waits for. Undefined for a task with no chain, and for one that
 * is done or closed.
 */
export function chainLine(task: TaskSummary, now: number): string | undefined {
  if (task.progress === undefined || task.state === "done" || task.state === "closed") return undefined;
  if (task.state === "queued") return waitsForPlace(task) ? WORDS.waitingForPlace : taskReasonText(task);
  const link = currentLink(task);
  if (task.state === "pending") {
    if (link?.state === "failed") return link.failures > 1 ? WORDS.failedTimes(link.failures) : (taskReasonText(task) ?? WORDS.failed);
    // The end of a chain waits for the person as a person link does; any other reason says what stopped it.
    if (link?.state === "waiting" && link.doer === "person") return WORDS.waitingForApproval(kindName(link.kind));
    const reason = taskReasonText(task);
    if (reason === undefined || waitsForAcceptance(task)) return WORDS.waitingForYou;
    if (task.reason === "waiting for you to accept the task" && task.reasonLine === undefined) {
      return WORDS.waitingForAcceptance;
    }
    return reason;
  }
  if (waitsForPlace(task)) return WORDS.waitingForPlace;
  if (task.step === "prepare" || task.step === "merge" || link === undefined) {
    return task.step === undefined ? undefined : STEP_WORDS[task.step];
  }
  const time = rowTime(link, now);
  return said([time === undefined ? kindName(link.kind) : `${kindName(link.kind)} · ${time}`, againText(link)]);
}

/** The state of an opened chain beside its bar: the kind of the link that runs, else what it waits for. */
export function chainStateNote(task: TaskSummary): string | undefined {
  const link = currentLink(task);
  if (task.state !== "working" || link === undefined || waitsForPlace(task)) return chainLine(task, 0);
  return task.step === "prepare" ? STEP_WORDS.prepare : kindName(link.kind);
}

/** One link of a chain in its opened row. */
export interface ChainRowLink {
  readonly kind: string;
  readonly icon: StateIcon;
  readonly text: string;
  /** A link that failed for good: its text is drawn as a failure. */
  readonly failed: boolean;
  /** A link the chain has not reached: drawn faint. */
  readonly later: boolean;
}

function linkIcon(task: TaskSummary, link: LinkProgress): StateIcon {
  switch (link.state) {
    case "passed":
      return namedStateIcon("state-done");
    case "failed":
      return namedStateIcon("state-failed");
    case "waiting":
      return namedStateIcon("state-pending");
    case "stopped":
    case "later":
      return namedStateIcon("state-later");
    case "running":
      if (task.step === "merge" || link.kind === "merge") return namedStateIcon("state-merging");
      if (link.doer === "exec") return namedStateIcon("state-checking");
      return namedStateIcon(task.step === "review" ? "state-reviewing" : "state-working");
  }
}

function rowLinkText(task: TaskSummary, link: LinkProgress, now: number): string {
  switch (link.state) {
    case "later":
      return "";
    case "waiting":
      return link.doer === "person" ? WORDS.waitingForApproval(kindName(link.kind)) : (taskReasonText(task) ?? "");
    case "failed":
      return task.state === "pending" ? (taskReasonText(task) ?? WORDS.failed) : WORDS.failed;
    case "stopped":
      return WORDS.endedLine(undefined);
    case "passed":
      return link.doer === "person" ? WORDS.approvedByYou : said([linkTime(link, now), againText(link)]);
    case "running":
      return waitsForPlace(task) ? WORDS.waitingForPlace : said([linkTime(link, now), againText(link)]);
  }
}

/** Every link of a chain, for its opened row. */
export function chainRowLinks(task: TaskSummary, now: number): readonly ChainRowLink[] {
  return (task.progress ?? []).map((link) => ({
    kind: link.kind,
    icon: linkIcon(task, link),
    text: rowLinkText(task, link, now),
    failed: link.state === "failed",
    later: link.state === "later",
  }));
}

/** Whether a waiting chain came to its commands, so they can be run again; a task with no chain always may. */
export function mayCheckAgain(task: ChainState): boolean {
  return task.progress === undefined || task.progress.some((link) => link.doer === "exec" && link.state !== "later");
}

// --- the opened task ------------------------------------------------------

type ChainDetail = Pick<TaskDetail, "chain" | "links" | "asks"> & { readonly step?: TaskDetail["step"] };

/** What shows a link: the task's own chat, another task's chat, the output of commands, an approval or findings. */
export type LinkView = "own" | "agent" | "exec" | "person" | "review";

/** What shows a link, from the chain fixed when the task opened. */
export function linkView(detail: ChainDetail, link: TaskLink): LinkView {
  const chain = detail.chain ?? [];
  const at = chain.findIndex((item) => item.kind === link.kind);
  const kind = chain[at];
  if (kind === undefined) return "own";
  if (kind.reviews) return "review";
  if (kind.doer === "exec") return "exec";
  if (kind.doer === "person") return "person";
  // The task's own agent runs the first agent link that changes files; each other one is a task of its own.
  const own = chain.findIndex((item) => item.doer === "agent" && item.changes && !item.reviews);
  return at === own && link.taskId === undefined ? "own" : "agent";
}

/**
 * The link shown until another is chosen: the one that runs or waits for the
 * person, the one the chain failed at, and otherwise the last one an agent
 * worked in, whose chat holds the result. Undefined before the first link.
 */
export function presentLink(detail: ChainDetail): TaskLink | undefined {
  const links = detail.links ?? [];
  const open = links.findLast((link) => link.state === "open");
  if (open !== undefined) return open;
  const last = links.at(-1);
  if (last?.state === "failed") return last;
  const worked = links.findLast((link) => {
    const view = linkView(detail, link);
    return view === "own" || view === "agent";
  });
  return worked ?? last;
}

/** The link an opened chain shows: the chosen one, else the present one. */
export function shownLink(detail: ChainDetail, chosen: number | undefined): TaskLink | undefined {
  return detail.links?.find((link) => link.number === chosen) ?? presentLink(detail);
}

/** One entry of the list of steps over an opened chain: a step, not a run. */
export interface LinkPill {
  readonly kind: string;
  /** The number of the step's latest run, which a press shows; absent for a step the chain has not reached. */
  readonly number?: number;
  /** How many times the step ran, when more than once. */
  readonly count?: number;
  /** The mark of the step's latest run. */
  readonly dot?: "now" | "failed";
}

function pillDot(link: TaskLink): LinkPill["dot"] {
  if (link.state === "open") return "now";
  if (link.state === "failed") return "failed";
  return link.state === "returned" && link.returnedBy === "failure" ? "failed" : undefined;
}

/** The runs of one step in the order they ran, as the server numbers them. */
export function runsOfStep(detail: Pick<ChainDetail, "links">, kind: string): readonly TaskLink[] {
  return (detail.links ?? []).filter((link) => link.kind === kind);
}

/**
 * The steps of a chain, once each, in the order they first ran, each with its runs (newest first), then the steps still to come.
 * A step that stands under another name is another step; a step that ran again, sent back or failed, is the same one.
 * The list the pills draw, on the desktop and on the phone.
 */
export function linkPills(task: Pick<TaskSummary, "state" | "progress">, detail: ChainDetail): readonly LinkPill[] {
  const ranKinds = new Set((detail.links ?? []).map((link) => link.kind));
  const pillOf = (kind: string): LinkPill => {
    const latest = runsOfStep(detail, kind).at(-1);
    if (latest === undefined) return { kind };
    const dot = pillDot(latest);
    const count = stepRunCount(detail, kind, task.progress);
    return { kind, number: latest.number, ...(count > 1 ? { count } : {}), ...(dot === undefined ? {} : { dot }) };
  };
  // Every step of the progress has a pill, in the progress's order, whatever its state; one with no record yet has no number (it cannot be chosen).
  const kinds = (task.progress ?? []).map((link) => link.kind);
  const listed = new Set(kinds);
  return [...kinds, ...[...ranKinds].filter((kind) => !listed.has(kind))].filter((kind, at, all) => all.indexOf(kind) === at).map(pillOf);
}

/** How far the edge of the strip fades where pills are hidden, in points. */
export const STRIP_FADE = 28;

/** The fade over an edge of the strip: there when the pills are wider than the strip, else none. */
export function stripFade(pillsWidth: number, stripWidth: number): number {
  return stripWidth > 0 && pillsWidth > stripWidth ? STRIP_FADE : 0;
}

/** How many runs a step's list shows before the line that says how many there are in all. */
export const RUNS_SHOWN = 5;

/** One row of the runs of a step: a run is a link record, and each time the server went back into it is another run of it. */
export interface RunRow {
  /** The number of the link record this run is in. */
  readonly number: number;
  /** Which run of the record this is, from 0; the last one of a record carries its result. */
  readonly round: number;
  /** How many runs the record holds. */
  readonly rounds: number;
  /** A key that is the record's number when it ran once, else the number and the run. */
  readonly key: string;
  readonly icon: StateIcon;
  /** What the run came to: passed, failed, no findings, or the number of findings; none while it runs or for a run that was sent back. */
  readonly result?: string;
  readonly failed: boolean;
  /** How many findings it came to, for a review that ended. */
  readonly findings?: number;
  /** How long it ran, until `now` while it runs. */
  readonly took?: string;
  readonly startedAt: number;
}

/** The starts of the runs one link record holds: its first, and each time the server went back into it. */
export function runStarts(link: TaskLink): readonly number[] {
  return [link.startedAt, ...(link.reenteredAt ?? [])];
}

/** A run the server ended because it started again (`stoppedByRestart`): it does not count and has no result. */
export function isCutOff(link: TaskLink): boolean {
  return link.state === "stoppedByRestart";
}

/**
 * How many times a step ran: the runs of each of its records, a record that was gone back into counting each time. A run cut off by a
 * restart of the server does not count. The server's own number (`progress.runs`) stands when it says one.
 */
export function stepRunCount(detail: Pick<ChainDetail, "links">, kind: string, progress?: readonly Pick<LinkProgress, "kind" | "runs">[]): number {
  const said = progress?.find((item) => item.kind === kind)?.runs;
  if (said !== undefined) return said;
  return runsOfStep(detail, kind).reduce((total, link) => total + (isCutOff(link) ? 0 : runStarts(link).length), 0);
}

/** The result of a run as its row says it. */
export function runResult(detail: ChainDetail, link: TaskLink): { readonly text?: string; readonly failed: boolean } {
  const failed = pillDot(link) === "failed";
  if (link.findings !== undefined) {
    return { text: link.findings.length === 0 ? WORDS.noFindings : WORDS.findingsCount(link.findings.length), failed };
  }
  if (link.state === "passed") return { text: WORDS.passed, failed: false };
  if (failed) return { text: WORDS.failed, failed: true };
  return { failed: false };
}

/** The runs of a step as rows, newest first. */
export function runRows(detail: ChainDetail, kind: string, now: number): readonly RunRow[] {
  const rows: RunRow[] = [];
  for (const link of runsOfStep(detail, kind)) {
    const starts = runStarts(link);
    const result = runResult(detail, link);
    const cut = isCutOff(link);
    starts.forEach((startedAt, round) => {
      const last = round === starts.length - 1;
      const until = last ? (link.state === "open" ? now : link.endedAt) : starts[round + 1];
      rows.push({
        number: link.number,
        round,
        rounds: starts.length,
        key: starts.length === 1 ? String(link.number) : `${link.number}:${round + 1}`,
        // The server tells nothing of how an earlier run of a record ended: a neutral mark, no result, never "done".
        icon: last && !cut ? recordState(detail, link).icon : namedStateIcon("state-queued"),
        ...(!last || cut || result.text === undefined ? {} : { result: result.text }),
        failed: last && !cut && result.failed,
        ...(!last || cut || link.findings === undefined ? {} : { findings: link.findings.length }),
        ...(until === undefined || until < startedAt ? {} : { took: formatDuration(until - startedAt) }),
        startedAt,
      });
    });
  }
  return rows.reverse();
}

/** The commands of a link, as one line. */
export function linkCommand(detail: ChainDetail, link: TaskLink): string | undefined {
  const commands = detail.chain?.find((item) => item.kind === link.kind)?.commands ?? [];
  return commands.length === 0 ? undefined : commands.join(" && ");
}

/** How long a link's last run took, or has run until now. */
export function linkRunTime(detail: ChainDetail, link: TaskLink, now: number): string | undefined {
  const doer = detail.chain?.find((item) => item.kind === link.kind)?.doer ?? "agent";
  const startedAt = link.reenteredAt?.at(-1) ?? link.startedAt;
  const until = link.state === "open" ? now : link.endedAt;
  // What waits for the person has no time worth reading.
  if (doer === "person" || until === undefined || until < startedAt) return undefined;
  return formatDuration(until - startedAt);
}

/** How long until the shown link's running time changes; undefined when it is not a running time shown for the person. */
export function linkRunTimeChangeIn(detail: ChainDetail, link: TaskLink, now: number): number | undefined {
  if (link.state !== "open") return undefined;
  const doer = detail.chain?.find((item) => item.kind === link.kind)?.doer ?? "agent";
  if (doer === "person") return undefined;
  return durationDelay(link.reenteredAt?.at(-1) ?? link.startedAt, now);
}

/** A link's review as the Review row takes it; undefined for one that stopped before it said what it found. */
export function reviewOfLink(link: TaskLink): Review | undefined {
  if (link.reviewTaskId === undefined) return undefined;
  if (link.state !== "open" && link.state !== "passed" && link.findings === undefined) return undefined;
  return {
    id: link.reviewTaskId,
    state: link.state === "open" ? "working" : "done",
    commit: link.commit ?? "",
    ...(link.findings === undefined ? {} : { findings: link.findings }),
  };
}

/** What is known of a link that has nothing else to show: how it stands, since when, and its commit. */
export interface LinkRecord {
  readonly icon: StateIcon;
  readonly state: string;
  readonly when: string;
  readonly commit?: string;
}

/** How a link's record says it stands; a link sent back by the person says how many times that was. */
function recordState(detail: ChainDetail, link: TaskLink): Pick<LinkRecord, "icon" | "state"> {
  const doer = detail.chain?.find((item) => item.kind === link.kind)?.doer ?? "agent";
  if (link.state === "open") {
    if (doer === "person") return { icon: namedStateIcon("state-pending"), state: WORDS.waitingForApproval(kindName(link.kind)) };
    if (detail.step === "merge" || link.kind === "merge") return { icon: namedStateIcon("state-merging"), state: STATE_WORDS.working };
    return { icon: namedStateIcon(doer === "exec" ? "state-checking" : "state-working"), state: STATE_WORDS.working };
  }
  if (link.state === "passed") {
    return { icon: namedStateIcon("state-done"), state: doer === "person" ? WORDS.approvedByYou : WORDS.passed };
  }
  if (link.state === "failed" || (link.state === "returned" && link.returnedBy === "failure")) {
    return { icon: namedStateIcon("state-failed"), state: WORDS.failed };
  }
  const icon = namedStateIcon("state-later");
  if (link.state !== "returned") return { icon, state: WORDS.endedLine(undefined) };
  const times = (detail.links ?? []).filter(
    (item) => item.kind === link.kind && item.number <= link.number && item.state === "returned" && item.returnedBy !== "failure",
  ).length;
  return { icon, state: WORDS.sentBack(times) };
}

/** The icon of a link's state. */
export function recordIcon(detail: ChainDetail, link: TaskLink): StateIcon {
  return recordState(detail, link).icon;
}

/** The record of a link, shown where it has no chat, output, approval or findings. */
export function linkRecord(detail: ChainDetail, link: TaskLink, now: number): LinkRecord {
  return {
    ...recordState(detail, link),
    when: WORDS.agoLine(ago(now, link.endedAt ?? link.reenteredAt?.at(-1) ?? link.startedAt)),
    ...(link.commit === undefined ? {} : { commit: link.commit.slice(0, 8) }),
  };
}

/** Whether an approval names anything to look at. */
export function asksSomething(asks: TaskLink["asks"]): asks is NonNullable<TaskLink["asks"]> {
  return asks !== undefined && ((asks.result ?? "") !== "" || asks.files.length > 0 || asks.commit !== undefined);
}

/** The task's approval: its own when it waits, else that of its open person link. */
export function askedApproval(detail: ChainDetail | undefined): TaskLink["asks"] {
  return detail?.asks ?? detail?.links?.find((link) => link.state === "open")?.asks;
}

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/** The media type of a file shown as an image, from its name; undefined for any other file. */
export function imageType(path: string): string | undefined {
  const ending = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  return ending !== undefined && Object.hasOwn(IMAGE_TYPES, ending) ? IMAGE_TYPES[ending] : undefined;
}

/** A read image as the source of a picture, or undefined for a file that is not one. */
export function imageSource(file: TaskFile): string | undefined {
  const type = imageType(file.path);
  return type === undefined || file.data === "" ? undefined : `data:${type};base64,${file.data}`;
}
