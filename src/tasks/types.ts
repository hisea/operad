/** The public shapes of the tasks module: a task as ADR 0002 D3 to D7. */

import type { TaskView } from "./task-index.ts";
import type { AgentState, AgentsSettings, SessionClaim } from "../agents/index.ts";
import type { ObjectWrite, Store } from "../store/index.ts";
import type { ChainLink } from "./chain.ts";
import type { TaskLink } from "./links.ts";
import type { ProjectSettings } from "./project-settings.ts";

/** The five user-visible task states of ADR 0002 D3. */
export const TASK_STATES = ["queued", "working", "pending", "done", "closed"] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** The fixed steps a working task can be in (ADR 0002 D5). */
export const TASK_STEPS = ["prepare", "work", "check", "merge", "review"] as const;
export type TaskStep = (typeof TASK_STEPS)[number];

export type TaskOwnerKind = "project" | "bot";

/** What a task belongs to: a project or a bot (ADR 0002 D7). */
export interface TaskOwner {
  readonly type: TaskOwnerKind;
  readonly id: string;
}

/** A trigger is neither: nobody stands behind it, so nobody accepts as it. */
export type OpenerKind = "chat" | "session" | "trigger";

/** The chat, session or trigger that opened a task, its opener (ADR 0002 D4). */
export interface TaskOpener {
  readonly type: OpenerKind;
  readonly id: string;
}

/** When a task starts: one time, or a rule that repeats (ADR 0002 D7). */
export type TaskStart =
  | { readonly kind: "at"; readonly at: number }
  | {
      readonly kind: "repeat";
      readonly everyMs: number;
      readonly from?: number | undefined;
    }
  | {
      /** Which days of the week, what time and which time zone (D7). */
      readonly kind: "calendar";
      readonly days: readonly number[];
      readonly time: string;
      readonly zone?: string | undefined;
    };

/** How a task becomes done: by itself once checks pass, or by acceptance. */
export type TaskDoneRule = "checks" | "accept";

/** The rules an opener writes as fields of a task (ADR 0002 D5). */
export interface TaskRules {
  /** The tasks this task comes after; they must be done before it starts. */
  readonly after: readonly string[];
  /** One start time, or a repeating start rule (D7). */
  readonly start?: TaskStart | undefined;
  /** The queue the task is in (D8). */
  readonly queue: string;
  /** The check commands, run on what is to be merged (D5). */
  readonly checks: readonly string[];
  /** Whether checks passing completes the task or a person/opener accepts it. */
  readonly doneBy: TaskDoneRule;
  /** Whether its opener may accept it as done, authorised beforehand (D4). */
  readonly openerAuthorised: boolean;
}

/** What a caller writes when opening a task. */
export interface TaskRuleInput {
  readonly after?: readonly string[] | undefined;
  readonly start?: TaskStart | undefined;
  readonly queue?: string | undefined;
  readonly checks?: readonly string[] | undefined;
  readonly doneBy?: TaskDoneRule | undefined;
  readonly openerAuthorised?: boolean | undefined;
}

/** Why a task was sent back to work: its check failed or its review found major problems. */
export interface TaskSentBack {
  readonly at: number;
  readonly by: "check" | "review";
}

/** The size of a task's change against main when it was stored at its merge. */
export interface TaskChange {
  readonly files: number;
  readonly added: number;
  readonly removed: number;
}

/** Who sent a task message: a person, a session over MCP, or the server. */
export type TaskMessageSender =
  | { readonly type: "person" }
  | { readonly type: "session"; readonly id: string }
  | { readonly type: "server" };

/** A message of the task's chat; the first one is what to do (ADR 0002 D3). */
export interface TaskMessage {
  readonly text: string;
  readonly time: number;
  /** The session that sent it; absent on messages stored before senders were kept. */
  readonly sender?: TaskMessageSender | undefined;
  /** Server-written text sent after this message to the agent. */
  readonly added?: string | undefined;
  /** Internal: a repeat note the server said, not an instruction from a person. */
  readonly note?: boolean | undefined;
  /** Internal: the running session already took it. */
  readonly delivered?: boolean | undefined;
  /** Internal: stored, and the running session has not yet said whether it takes it. */
  readonly offered?: boolean | undefined;
}

export type AcceptedBy = "person" | "opener" | "itself" | "server";

/** What an agent said about its task; a silent one tells nobody. */
export interface TaskReport {
  readonly text: string;
  readonly time: number;
  readonly silent: boolean;
}

/** The task a review reads, and the commit it was opened on (ADR 0002 D6). */
export interface TaskReview {
  readonly of: string;
  readonly commit: string;
}

export type TaskFindingSeverity = "critical" | "major" | "minor" | "nit";

/** One finding a review reports in its findings block. */
export interface TaskFinding {
  readonly severity: TaskFindingSeverity;
  readonly file: string;
  readonly line: number;
  readonly summary: string;
  readonly fix: string;
}

/** Where a task's chain stands. */
export interface ChainRun {
  /** The chain link that runs now or runs next; the chain's length once every link ran. */
  readonly position: number;
  /** How many automatic returns the chain counted since the last reply. */
  readonly rounds: number;
  /** The first of the task's messages the link at `position` is still to be given. */
  readonly news: number;
}

/** One move of a chain: the task after it, from the task, the time and the limit of returns. */
export type ChainMove = (task: Task, now: number, limit: number) => Task;

/** A task with its rules, state, current step and revisions. */
export interface Task {
  readonly id: string;
  readonly title?: string | undefined;
  /** The brief file added to its first message, relative to the project. */
  readonly brief?: string | undefined;
  /** The opener's text of the first message, when a brief was added after it. */
  readonly openerText?: string | undefined;
  readonly review?: TaskReview | undefined;
  /** A read-only task working in another task's tree. */
  readonly treeOf?: string | undefined;
  /** Findings parsed from this review's result, once it ended. */
  readonly findings?: readonly TaskFinding[] | undefined;
  /** Internal: the server opened this review itself. */
  readonly reviewAutomatic?: boolean | undefined;
  /** Internal: the server already read this review's result. */
  readonly reviewHandled?: boolean | undefined;
  /** Internal: an opener or person reply stopped this review's automatic round. */
  readonly reviewCancelled?: boolean | undefined;
  /** Internal: the series of automatic review rounds; a reply starts a new one. */
  readonly reviewSeries?: number | undefined;
  /** Internal: the opener dismissed this task's minor and nit findings. */
  readonly followUpsDismissed?: boolean | undefined;
  /** Internal: creation order, used to pick the latest review. */
  readonly createdOrder?: number | undefined;
  readonly reports?: readonly TaskReport[] | undefined;
  readonly owner: TaskOwner;
  readonly opener: TaskOpener;
  readonly rules: TaskRules;
  readonly state: TaskState;
  /** Why a queued or pending task waits, in one line (D3). */
  readonly reason?: string | undefined;
  /** The current step while the task is working (D5). */
  readonly step?: TaskStep | undefined;
  readonly messages: readonly TaskMessage[];
  /** The current instruction revision; work increments it. */
  readonly head: number;
  /** The revision whose checks passed, or -1. */
  readonly checked: number;
  /** The revision that reached main, or -1. */
  readonly merged: number;
  /** How many check runs failed in a row. */
  readonly fails: number;
  /** The last failed check's reason, when one failed. */
  readonly lastFailure?: string | undefined;
  /** How many check runs ever failed. */
  readonly failures?: number | undefined;
  /** The latest revision whose checks failed. */
  readonly failedRevision?: number | undefined;
  /** A reply came that no finished round has worked on yet. */
  readonly unworked?: boolean | undefined;
  /** The revision a person accepted although its checks failed (ADR 0002 D5). */
  readonly unchecked?: number | undefined;
  /** The closed earlier task ids a person said to go on without. */
  readonly waived: readonly string[];
  /** True once the task was accepted (by a person, opener, or itself). */
  readonly accepted: boolean;
  readonly acceptedBy?: AcceptedBy | undefined;
  /** Whether the work changed code; undefined means it did (project tasks). */
  readonly changed?: boolean | undefined;
  /** The result line of a task that ended without a merge. */
  readonly result?: string | undefined;
  /** The size of the change against main, kept when the task merged. */
  readonly change?: TaskChange | undefined;
  /** When automatic returns sent the task back to work, and by which check. */
  readonly sentBack?: readonly TaskSentBack[] | undefined;
  /** The revision a merge in progress will write, when the step is merge. */
  readonly mergingRevision?: number | undefined;
  /** The current prepare run number; start and a reply during prepare advance it. */
  readonly prepareRun: number;
  /** Internal: a reply cancelled the prepare run, so only a result naming the new run applies. */
  readonly prepareCancelled?: boolean | undefined;
  /** Internal: a prepare conflict means the next work round runs prepare first. */
  readonly prepareAgain?: boolean | undefined;
  /**
   * The chain fixed when a project task was opened. Absent on a bot task, a
   * review task, and a task opened before chains were stored.
   */
  readonly chain?: readonly ChainLink[] | undefined;
  /**
   * Internal: where the chain stands, on a task whose chain came from `kinds` or
   * `then`. Absent on every other task, which keeps the fixed steps' own rules.
   */
  readonly chainRun?: ChainRun | undefined;
  /** The links this task has run, in the order they were opened. */
  readonly links?: readonly TaskLink[] | undefined;
  /** The model named when the task was opened, when it named one. */
  readonly model?: string | undefined;
  /** The model the task's agent runs or last ran with, when one was resolved. */
  readonly agentModel?: string | undefined;
  /** Internal: the task is at a check whose commands have places of their own, so it holds none. */
  readonly checkUnplaced?: boolean | undefined;
  /** The agent chosen from its queue while it holds a place. */
  readonly agent?: string | undefined;
  /** The agent that last took the task; it stays when the place is given up. */
  readonly lastAgent?: string | undefined;
  /** True while a person paused a repeating task: no run opens until it goes on. */
  readonly paused?: boolean | undefined;
  /** True once a person confirmed a repeating task, so its times may run. */
  readonly confirmed?: boolean | undefined;
  /** True while a task is only proposed and waits for the person to accept it before it starts. */
  readonly proposed?: boolean | undefined;
  /** Internal: the task stays in the inbox and is not sent to outside channels. */
  readonly localOnly?: true | undefined;
  /** The last time a repeating task processed, in the injected clock's milliseconds. */
  readonly repeatAfter?: number | undefined;
  /** The repeating task that opened this run, when it is a repeat run. */
  readonly seriesId?: string | undefined;
  /** Internal: the due time this run was opened for; null for a run now, absent in a record older than this field. */
  readonly repeatTime?: number | null | undefined;
  /** Internal: the latest run opened by a repeating task. */
  readonly lastRunId?: string | undefined;
  /** The latest time skipped because the previous run had not ended, in one line. */
  readonly lastSkip?: string | undefined;
  /** Internal: a queue front marker; higher runs before lower, newest first. */
  readonly queueFront?: number | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** When the task entered its present state and step, for the queues answer. */
  readonly stepAt?: number | undefined;
}

/** A step of a task with no chain, of those its bars show. */
export type TaskBarStep = "prepare" | "work" | "check" | "merge";

/** A task and the changes a caller makes to its fields. */
export interface TaskRuleChanges {
  readonly after?: readonly string[] | undefined;
  readonly start?: TaskStart | null | undefined;
  readonly queue?: string | undefined;
  readonly checks?: readonly string[] | undefined;
  readonly doneBy?: TaskDoneRule | undefined;
  readonly openerAuthorised?: boolean | undefined;
}

/** What a caller may say about a reply to a task. */
export interface ReplyOptions {
  readonly delivered?: boolean | undefined;
  /** The message is about to be given to the running session: `settleOffer` follows. */
  readonly offered?: boolean | undefined;
  /** Who sent the reply: a session over MCP, or omitted for the person. */
  readonly sender?: TaskMessageSender | undefined;
  /** Internal: an automatic review sends the task back to work with this reply. */
  readonly sentBackBy?: "check" | "review" | undefined;
}

/** What to open a new task with. */
export interface OpenTaskInput {
  readonly id?: string | undefined;
  readonly owner: TaskOwner;
  readonly opener: TaskOpener;
  /** Its first message: what to do. */
  readonly message: string;
  /** Who sent the first message: a session over MCP, or omitted for the person. */
  readonly sender?: TaskMessageSender | undefined;
  readonly title?: string | undefined;
  /** The brief file added to its first message, relative to the project. */
  readonly brief?: string | undefined;
  /** The opener's text before the brief, when a brief was added. */
  readonly openerText?: string | undefined;
  readonly review?: TaskReview | undefined;
  readonly treeOf?: string | undefined;
  /** Internal: the server opens this review itself. */
  readonly reviewAutomatic?: boolean | undefined;
  /** Internal: the reviewed task's review series when the server opened this review. */
  readonly reviewSeries?: number | undefined;
  /** A model its queue allows; omit to use the queue's default for whichever agent takes it. */
  readonly model?: string | undefined;
  /** The first kind. Omit for the project's default. */
  readonly kind?: string | undefined;
  /** The kinds after the first one, for this task alone. Omit for the kinds' own `then`. */
  readonly then?: readonly string[] | undefined;
  readonly rules: TaskRuleInput;
}

/** Server-only metadata for opening a task; never read from caller input. */
export interface OpenTaskOptions {
  /** Internal: a person asked for this repeating task in a chat, so its times may run at once. */
  readonly confirmed?: true | undefined;
  /** Internal: the task stays in the inbox and is not sent to outside channels. */
  readonly localOnly?: true | undefined;
  /** Internal: other objects stored in the same write as the task: both are stored, or neither. */
  readonly also?: readonly ObjectWrite[] | undefined;
}

/** Filters for listing tasks. */
export interface TaskFilter {
  readonly owner?: TaskOwner | undefined;
  readonly opener?: TaskOpener | undefined;
  readonly state?: TaskState | undefined;
  readonly queue?: string | undefined;
  /** Tasks that come after this task id. */
  readonly after?: string | undefined;
}

/** How starting a task is decided (D8). */
export type StartDecision =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly blockedBy: "state" | "after" | "closed" | "start" | "queue" | "agent" | "merge" | "project";
    };

export interface StartOptions {
  /** The time to decide start times against; defaults to the injected clock. */
  readonly now?: number | undefined;
  /** Start at prepare instead of work, for a project with prepare commands. */
  readonly prepare?: boolean | undefined;
}

export interface WorkResult {
  /** False for a task that changed nothing, such as a review or a question. */
  readonly changed?: boolean | undefined;
  /** The last line of the work, used as the result of a task with no merge. */
  readonly result?: string | undefined;
  /** The commit the work ended on, when it is known. */
  readonly commit?: string | undefined;
}

export interface CheckRunResult {
  readonly passed: boolean;
  /** False when passing checks found that the task changed nothing. */
  readonly changed?: boolean | undefined;
  /** Why the checks failed, when they did. */
  readonly reason?: string | undefined;
  /** The tracked files an exec link's commands changed, which is its failure. */
  readonly changedFiles?: readonly string[] | undefined;
  /** True when the failure waits for a person and does not count as the task's. */
  readonly waitForPerson?: boolean | undefined;
  /** The commit the check ran on, when it is known. */
  readonly commit?: string | undefined;
}

/** How a check run tells its task that it waits for a place and then starts. */
export interface CheckWaitHooks {
  /** The reason the task waits, in the same line a full queue already says. */
  readonly onWait?: (reason: string) => void;
  /** The place is taken and the command is about to start. */
  readonly onStart?: () => void;
  /** One queue's entries have their place, while others may still wait for theirs. */
  readonly onBegun?: () => void;
  /** The check now waits for a quiet machine, so its task holds no queue place (ADR 0002 D3). */
  readonly onQuietWait?: () => void;
  /** The machine is quiet: resolves true once the task has a queue place again, false when the check was cancelled. */
  readonly placeAgain?: () => Promise<boolean>;
}

/** Runs a task's checks; the projects module supplies the real one later. */
export interface TaskCheckRunner {
  run(
    task: Task,
    signal?: AbortSignal,
    wait?: CheckWaitHooks,
  ): Promise<CheckRunResult> | CheckRunResult;
}

export type MergeRunResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly conflict: string;
      /** The branch has this commit, and the person approved another: they are asked again. */
      readonly notApproved?: string | undefined;
      /** True when the check of the merged branch failed, not a conflict of the merge. */
      readonly checkFailed?: true | undefined;
    };

/**
 * Merges a task; the projects module supplies the real one later.
 *
 * The merger calls `commit` at the instant it writes main. Before `commit` a
 * reply or close cancels the merge; after it the task is done and a reply
 * opens a follow-up task.
 */
export interface TaskMerger {
  merge(
    task: Task,
    signal: AbortSignal,
    commit: (change?: TaskChange) => void,
    wait?: CheckWaitHooks,
  ): Promise<MergeRunResult> | MergeRunResult;
}

export type TaskAcceptActor = "person" | "opener" | "server";

export interface AcceptOptions {
  /**
   * A person confirmed, on a client, that a task whose checks failed merges
   * without passing them. No agent may (ADR 0002 D5).
   */
  readonly pastFailedChecks?: boolean | undefined;
  /**
   * A person confirmed, on a client, accepting a task past a critical or major
   * review finding. No agent may (ADR 0002 D6).
   */
  readonly pastReviewFindings?: boolean | undefined;
  /** The commit of the task's branch at the acceptance: what the person approves at a person link. */
  readonly commit?: string | undefined;
}

/** A project's queues, or one project's settings in a map keyed by project id. */
export type ProjectSettingsSource =
  | ProjectSettings
  | Readonly<Record<string, ProjectSettings>>;

/** One repeating time skipped because the previous run had not ended. */
export interface RepeatSkip {
  readonly taskId: string;
  readonly time: number;
  readonly line: string;
  /** How many repeating times one skip note counts. */
  readonly count?: number | undefined;
}

/** What one pass of the scheduler did. */
export interface TickResult {
  /** Runs opened from repeating tasks. */
  readonly opened: readonly Task[];
  /** Queued tasks that took a place and started. */
  readonly started: readonly Task[];
  /** Repeating times skipped because the previous run had not ended. */
  readonly skipped: readonly RepeatSkip[];
  /** Every one-line note the pass said, such as skipped times. */
  readonly lines: readonly string[];
}

export interface TasksOptions {
  readonly store: Store;
  readonly clock?: (() => number) | undefined;
  readonly newId?: (() => string) | undefined;
  /** After this many failed check runs a task becomes pending. Defaults to 2. */
  readonly maxCheckFailures?: number | undefined;
  /** Checks and merges can be faked in tests, or supplied by projects later. */
  readonly checks?: TaskCheckRunner | undefined;
  readonly merge?: TaskMerger | undefined;
  /** Queue capacities until D8 settings own them; every place check reads this. */
  readonly queuePlaces?: Readonly<Record<string, number>> | undefined;
  /** The project's queues, for one project or a map keyed by project id. */
  readonly projectSettings?: ProjectSettingsSource | undefined;
  /** The ids of the projects served now; without it no project counts as not served. */
  readonly servedProjects?: readonly string[] | undefined;
  /** The home's agent settings. */
  readonly agents?: AgentsSettings | undefined;
  /** Whether this computer has an agent's program; a queue passes over one it lacks. Unset: all are here. */
  readonly installed?: ((agent: string) => boolean) | undefined;
  /** An agent's state now, asked only for the agents a home has by default. Unset: none is passed over for it. */
  readonly agentState?: ((agent: string) => AgentState) | undefined;
}

/** The tasks module on one store. */
export interface Tasks {
  open(input: OpenTaskInput, options?: OpenTaskOptions): Task;
  /** Opens a task that waits in the inbox for the person to accept it before it starts. */
  propose(input: OpenTaskInput, options?: OpenTaskOptions): Task;
  get(id: string): Task | undefined;
  list(filter?: TaskFilter): readonly Task[];
  /** All tasks by id and by what relates them, read-only. */
  view(): TaskView;
  /** The model a task runs, ran or will run, when one is named or resolved. */
  modelOf(task: Task): string | undefined;
  /** The agent that has a task, had it last, or is first in line for it; none for a task whose queue names none. */
  agentOf(task: Task): string | undefined;
  /** The steps a task with no chain goes through, in order. */
  barSteps(task: Task): readonly TaskBarStep[];
  /** The claim a task holds on its session, to hand to AgentSessions. */
  sessionClaim(id: string): SessionClaim | undefined;
  updateRules(id: string, changes: TaskRuleChanges): Task;
  /** Puts a task before the other queued tasks of its queue. */
  moveToFront(id: string): Task;
  /** Stops a repeating task from opening runs, or a task that starts once from starting; a run that is going goes on. */
  pause(id: string): Task;
  /** Lets a paused task go on; a repeating one makes up no missed time, and one that starts once starts at the next start when its time has passed. */
  resume(id: string): Task;
  /** Opens a run of a repeating task now, from the same rules as a run at its time; the next time it is due does not move, and a paused task stays paused. Refused while the last run has not ended. */
  runNow(id: string): Task;
  /** Gives a repeating task a new start rule, or a task that starts once a new time. */
  reschedule(id: string, start: TaskStart): Task;
  /** Confirms a repeating task once, so its times may run. */
  confirm(id: string): Task;
  /** Uses new project queue settings for later starts and opens. */
  setProjectSettings(projectId: string | undefined, settings: ProjectSettings): void;
  /** A project left the home: clear its settings and leave its queued tasks waiting. */
  unserveProject(projectId: string): void;
  /** Uses new home agent settings for later starts. */
  setAgentsSettings(settings: AgentsSettings): void;
  /**
   * Adds a message to the task. `delivered` says the running session already
   * took it, so a task at its work step goes on in that session.
   */
  reply(id: string, text: string, options?: ReplyOptions): Task;
  /**
   * Says whether the running session took the message `reply` stored as
   * offered, at this index of the task's messages. Not taken, it is a message the session does not have, as any other.
   */
  settleOffer(id: string, at: number, taken: boolean): void;
  /**
   * Changes a task's title in any state, without changing anything else.
   * Renaming a repeating task changes the title of the runs opened after it,
   * not of runs already opened.
   */
  rename(id: string, title: string): Task;
  /** Records a report on the task; it changes no state. */
  report(id: string, text: string, options?: { readonly silent?: boolean | undefined }): Task;
  /** Records server-written text sent to the agent after one of the task's messages. */
  recordAdded(id: string, index: number, text: string): Task;
  /** Runs the checks of the latest work again. */
  recheck(id: string): Task;
  close(id: string): Task;

  /** Checks that every rule to start holds and says why when one does not. */
  canStart(id: string, options?: StartOptions): StartDecision;
  start(id: string, options?: StartOptions): Task;
  /** Starts the first queued task of a queue that can start, in queue order. */
  startNext(
    queue: string,
    options?: Pick<StartOptions, "now" | "prepare">,
  ): Task | undefined;
  /** How many places of a queue are held now (working and checking, not merging). */
  queuePlacesUsed(queue: string): number;
  /** The tasks of one owner that hold a place of their own queue now. */
  activeTaskPlaces(owner: TaskOwner): readonly { readonly queue: string; readonly taskId: string }[];
  /** How many sessions of each agent the tasks run now, on every machine, for the owners named. */
  agentSessionCounts(owners?: readonly TaskOwner[]): Readonly<Record<string, number>>;
  /** Opens due repeat runs and starts every task that can start now. */
  tick(now?: number): TickResult;
  /** Opens due repeat runs and reports skips, without starting queue places. */
  fireRepeats(now?: number): TickResult;
  /** Starts every queued task that can start now, without opening repeat runs. */
  startQueued(
    now?: number,
    scope?: { readonly owner?: TaskOwner | undefined; readonly prepare?: boolean | undefined },
  ): readonly Task[];

  finishPrepare(id: string, run?: number): Task;
  prepareNothingToDo(id: string, answer: string, run?: number): Task;
  /** A prepare command failed; the task waits for a person with the reason. */
  prepareFailed(id: string, reason: string, run?: number): Task;
  /** A prepare merge conflicted; the task goes to work with the conflict as a message. */
  prepareConflicted(id: string, conflict: string, run?: number): Task;
  /** Tells a preparing task's agent, once, that the changes its last round left were committed. */
  unfinishedCommitted(id: string, line: string): Task;
  /** Moves a working task back to prepare for its next round. */
  restartPrepare(id: string): Task;
  finishWork(id: string, result?: WorkResult): Task;
  checkPassed(id: string, revision?: number): Task;
  checkFailed(id: string, reason: string, revision?: number): Task;
  runChecks(id: string): Promise<Task>;
  accept(id: string, by: TaskAcceptActor, options?: AcceptOptions): Task;
  completeMerge(id: string, revision?: number, change?: TaskChange): Task;
  mergeConflicted(id: string, conflict: string, revision?: number, failedCheck?: boolean): Task;
  /** Says what the work step waits for, such as a worker node that does not answer; undefined once it goes on. */
  workWaits(id: string, reason: string | undefined): void;
  /** A step could not run; a working task waits for a person with the reason. */
  stepFailed(id: string, reason: string): Task;
  /** Aborts any running check or merge work, without recording it as failed. */
  stopActive(): void;
  /** Records the commit a review reads (ADR 0002 D6). */
  reviewRead(id: string, commit: string): Task;
  /** Stores a review's parsed findings, or marks an unparsable result handled. */
  reviewFinished(id: string, findings: readonly TaskFinding[] | undefined): Task;
  /** Moves a task waiting for acceptance into the review step while its review is open. */
  reviewStarted(id: string, reviewTaskId?: string): Task;
  /** Records the commit the task's own link begins on; `fresh` when the branch has no commits of its own. */
  ownLinkStarted(id: string, commit: string, fresh: boolean): Task;
  agentLinkStarted(id: string, taskId: string, commit: string): Task;
  agentLinkFinished(id: string, state: "passed" | "failed" | "stoppedByPerson", commit: string | undefined, reason?: string, work?: WorkResult): Task;
  /** Stores one move of a chain in one write; `move` is a function of `chain-run.ts`. */
  moveChain(id: string, cause: string, move: ChainMove): Task;
  closeLinkTasks(id: string, except?: string): void;
  /** Moves a reviewed task to pending with the one-line reason it waits with. */
  reviewWait(id: string, reason: string): Task;
  /** Dismisses the minor and nit findings of a task or its latest review. */
  dismissFindings(id: string): Task;
  runMerge(id: string): Promise<Task>;
}

/** The shape stored in the store's `task` objects. */
export interface StoredTaskData {
  readonly [key: string]: unknown;
}
