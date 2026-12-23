/**
 * The task tools of MCP (ADR 0002 D4): what a session with a token may do in
 * its projects. A session is never the person: it accepts a task only as its
 * authorised opener, and writes no authorisation itself.
 */

import type { SecretMask } from "../chats/secret-mask.ts";
import type { AgentAnswer, ModelCatalog } from "../agents/index.ts";
import type { ChatMessage, Chats, PendingQuestion } from "../chats/index.ts";
import { messageOf } from "../platform/support.ts";
import { BotError } from "../bots/index.ts";
import {
  acceptProjectTask,
  approvalAsked,
  diffSummary,
  latestCheck,
  latestReview,
  latestReviews,
  openReviewLink,
  reviewInstructionsText,
  reviewRangeText,
  runningReviewId,
  taskReviewRange,
  type Projects,
} from "../projects/index.ts";
import type { OwnSearch } from "../bots/index.ts";
import type { Store } from "../store/index.ts";
import { reviewAgain } from "../tasks/chain-run.ts";
import { TaskError } from "../tasks/errors.ts";
import { onlyPersonEnds } from "../tasks/person-link.ts";
import { offeredMessages, replyToTask } from "../tasks/reply.ts";
import { isWaitingReason } from "../tasks/waiting.ts";
import { isFullQueueReason } from "../tasks/rules.ts";
import { readStart } from "../tasks/schedule.ts";
import { isScheduled } from "../tasks/scheduled.ts";
import { TASK_STATES, type Task, type Tasks } from "../tasks/types.ts";
import { taskChainView, taskLinksView } from "../tasks/view.ts";
import type { InputSchema, PropertySchema } from "./arguments.ts";
import { queueStatus } from "./queues.ts";
import { showsReason } from "./shapes.ts";
import { TodayError, todayStatus } from "./today.ts";
export { showsReason } from "./shapes.ts";
import { grantSees, type SessionGrant } from "./tokens.ts";
import type { NodeState } from "./node-link.ts";
import type { DoctorAnswer } from "./doctor.ts";

/** One project this server serves, under the id its tasks and tokens name. */
export interface ServedProject {
  readonly id: string;
  readonly projects: Projects;
}

/** What a project's own chat's session id starts with (`PROJECT_CHAT_PREFIX` in resources.ts). */
const PROJECT_CHAT_SESSION = "project-";

/** True for a session of a bot's chat or a project's own chat, where the person is the one asking. */
export function inPersonsChat(grant: SessionGrant): boolean {
  return grant.bot !== undefined || grant.session.startsWith(PROJECT_CHAT_SESSION);
}

export interface ToolContext {
  readonly store: Store;
  readonly chats: Chats;
  readonly served: readonly ServedProject[];
  readonly grant: SessionGrant;
  /** The home's tasks, where a bot's own tasks are; absent when the server has none. */
  readonly tasks?: Tasks | undefined;
  readonly log: (message: string) => void;
  /** What a bot's search reads; absent when the server keeps no index. */
  readonly ownSearch?: OwnSearch | undefined;
  /** The one set of secret values: every text of the arguments of a call is masked with it where the call arrives. */
  readonly mask?: SecretMask | undefined;
  /** The home, where `projects.json` is; absent when the server has none, and a bot cannot add a project. */
  readonly home?: string | undefined;
  /** The agents this server can run, for the agent of a project a bot proposes. */
  readonly agentNames?: readonly string[] | undefined;
  /** What the agents say of their models, for the names shown in the project questions. */
  readonly models?: ModelCatalog | undefined;
  /** The agent the home's default agents take a queue with first, for the project questions to name. */
  readonly defaultAgent?: (() => string | undefined) | undefined;
  readonly clock?: (() => number) | undefined;
  /** Told when a bot wrote these files of its own memory directly, so the check after a round takes them as accepted. */
  readonly memoryWritten?: ((bot: string, paths: readonly string[]) => void) | undefined;
  /** The worker nodes with whether each is connected, for queue_status. */
  readonly workerNodes?: (() => readonly NodeState[]) | undefined;
  /** The server's doctor answer, shared with GET /v1/doctor. */
  readonly doctor?: (() => Promise<DoctorAnswer>) | undefined;
}

/** A call the server refuses, with the reason the agent reads. */
export class ToolRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolRefused";
  }
}

/** Runs a call into a module; an error of one of `kinds` is refused as `to` makes it from its message. */
export function refusedAs<T>(run: () => T, kinds: readonly (abstract new (...args: never[]) => Error)[], to: (message: string) => Error): T {
  try {
    return run();
  } catch (error) {
    if (kinds.some((kind) => error instanceof kind)) throw to(messageOf(error));
    throw error;
  }
}

/** A refused tool call for what a module refuses: the bots module's refusals unless others are named. */
export function refusing<T>(run: () => T, ...kinds: readonly (abstract new (...args: never[]) => Error)[]): T {
  return refusedAs(run, kinds.length === 0 ? [BotError] : kinds, (message) => new ToolRefused(message));
}

/** How much of a channel event is returned, and how many of a chat's messages read_task returns. */
const MESSAGE_CHARS = 4000;
const CHAT_MESSAGES = 30;

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: InputSchema;
  readonly run: (args: Record<string, unknown>, context: ToolContext) => Promise<unknown> | unknown;
}

export function text(value: unknown): string {
  if (typeof value !== "string") throw new ToolRefused("a text argument is missing");
  return value;
}

export function optionalText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function list(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
}

function optionalIndex(value: unknown, total: number): number | undefined {
  if (value === undefined) return undefined;
  if (total === 0) throw new ToolRefused("this chat has no messages");
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > total
  ) {
    throw new ToolRefused(`before must be a message index from 1 to ${total}`);
  }
  return value;
}

export type CutKind = "message" | "report" | "question" | "result";

/** A channel event stays short, and when it cuts says where the whole text is. */
export function clipEvent(
  value: string,
  taskId: string,
  kind: CutKind,
  messageIndex?: number,
): string {
  if (value.length <= MESSAGE_CHARS) return value;
  const where =
    kind === "message" && messageIndex !== undefined
      ? `the whole message is in read_task for task ${taskId} at message ${messageIndex} (before ${messageIndex + 1})`
      : `the whole ${kind} is in read_task for task ${taskId}`;
  return `${value.slice(0, MESSAGE_CHARS)}\n[${value.length - MESSAGE_CHARS} characters were cut; ${where}]`;
}

export function visible(context: ToolContext): readonly ServedProject[] {
  return context.served.filter((project) => grantSees(context.grant, project.id));
}

export function projectNamed(context: ToolContext, id: string): ServedProject {
  const found = visible(context).find((project) => project.id === id);
  if (found === undefined) throw new ToolRefused(`there is no project "${id}"`);
  return found;
}

/** A task of one of the token's projects; any other task does not exist for it. */
/** A task that belongs to the bot of this session, or undefined: never another bot's. */
export function ownBotTask(context: ToolContext, id: string): Task | undefined {
  const bot = context.grant.bot;
  if (bot === undefined || context.tasks === undefined) return undefined;
  const task = context.tasks.get(id);
  return task !== undefined && task.owner.type === "bot" && task.owner.id === bot ? task : undefined;
}

/**
 * The one rule for pausing, going on, changing and ending a scheduled task: a
 * bot manages only those it opened (its own tasks are checked by `ownBotTask`),
 * and a task it may not manage does not exist for it. A task that is not
 * scheduled, and a session that is not a bot, are not held to it here.
 */
export function mayManageScheduled(context: ToolContext, task: Task): void {
  if (context.grant.bot !== undefined && isScheduled(task) && !isOpener(context, task)) {
    throw new ToolRefused(`there is no task "${task.id}"`);
  }
}

/** A task with the tasks that hold it, and its project when it is a project's task, not a bot's. */
export interface FoundTask {
  readonly task: Task;
  readonly tasks: Tasks;
  readonly project?: ServedProject | undefined;
}

/** The task of this id that one of `projects` owns. */
export function projectTask(projects: readonly ServedProject[], id: string): (FoundTask & { readonly project: ServedProject }) | undefined {
  for (const project of projects) {
    const task = project.projects.tasks.get(id);
    if (task?.owner.type === "project" && task.owner.id === project.id) return { task, tasks: project.projects.tasks, project };
  }
  return undefined;
}

export function taskNamed(context: ToolContext, id: string): FoundTask & { readonly project: ServedProject } {
  const found = projectTask(visible(context), id);
  if (found === undefined) throw new ToolRefused(`there is no task "${id}"`);
  return found;
}

/** The session's own task when it is a bot's, else a task of its projects. */
export function sessionTask(context: ToolContext, id: string): FoundTask {
  const own = ownBotTask(context, id);
  return own !== undefined && context.tasks !== undefined ? { task: own, tasks: context.tasks } : taskNamed(context, id);
}

function tasksOf(project: ServedProject): readonly Task[] {
  return project.projects.tasks.list({ owner: { type: "project", id: project.id } });
}

export function isOpener(context: ToolContext, task: Task): boolean {
  return task.opener.type === "session" && task.opener.id === context.grant.session;
}

/** The session that made this tool call, as stored on the messages it sends. */
function sessionSender(context: ToolContext): { readonly type: "session"; readonly id: string } {
  return { type: "session", id: context.grant.session };
}

/** Where a task is now: its state, with the reason or the step a person sees. */
export function whereIs(task: Task): Record<string, string> {
  return {
    state: task.state,
    ...(showsReason(task) ? { reason: task.reason } : {}),
    ...(task.state === "working" && task.step !== undefined ? { step: task.step } : {}),
  };
}

function summaryOf(project: ServedProject, task: Task): Record<string, string> {
  const model = project.projects.tasks.modelOf(task);
  return {
    task: task.id,
    project: task.owner.id,
    ...(task.title === undefined ? {} : { title: task.title }),
    ...(model === undefined ? {} : { model }),
    queue: task.rules.queue,
    ...whereIs(task),
  };
}

/** Who a chat message reads as from, without counting a session as the person. */
function fromOf(task: Task, message: Pick<ChatMessage, "role" | "sender">): Record<string, string> {
  if (message.role === "agent") return { from: "agent" };
  if (message.role === "note") return { from: "note" };
  if (message.sender?.type === "session") {
    if (task.opener.type === "session" && task.opener.id === message.sender.id) {
      return { from: "opener" };
    }
    return { from: "session", session_id: message.sender.id };
  }
  if (message.sender?.type === "server") return { from: "server" };
  return { from: "person" };
}

/** Starts what can start now (ADR 0002 D8), so a receipt says what happened. */
export function startWaiting(
  context: { readonly log: (message: string) => void },
  project: ServedProject,
): void {
  try {
    project.projects.tasks.startQueued(undefined, {
      owner: { type: "project", id: project.id },
      prepare: project.projects.settings().prepare.length > 0,
    });
  } catch (error) {
    context.log(`starting queued tasks of ${project.id} failed: ${messageOf(error)}`);
  }
}

/** Starts what can start now where a task is: in its project, or among its bot's tasks. */
export function startDue(context: { readonly log: (message: string) => void }, found: FoundTask): void {
  if (found.project !== undefined) startWaiting(context, found.project);
  else found.tasks.startQueued(undefined, { owner: found.task.owner });
}

/** What a task to open names besides its title and text, read the same from a request and from `open_task`. */
export function openAsk(given: Readonly<Record<string, unknown>>) {
  const after = list(given.after);
  const checks = list(given.checks);
  const then = list(given.then);
  const queue = optionalText(given.queue);
  const model = optionalText(given.model);
  const kind = optionalText(given.kind);
  const done: "accept" | "checks" | undefined = given.done === "accept" || given.done === "checks" ? given.done : undefined;
  const start = given.start === undefined ? undefined : readStart(given.start);
  return {
    start,
    named: {
      ...(model === undefined ? {} : { model }),
      ...(kind === undefined ? {} : { kind }),
      ...(then === undefined ? {} : { then }),
      rules: {
        ...(after === undefined ? {} : { after }),
        ...(queue === undefined ? {} : { queue }),
        ...(checks === undefined ? {} : { checks }),
        ...(done === undefined ? {} : { doneBy: done }),
        ...(start === undefined ? {} : { start }),
      },
    },
  };
}

function findingsOf(tasks: Projects["tasks"], task: Task) {
  if (task.findings !== undefined) return task.findings;
  return latestReview(tasks, task)?.findings;
}

/** The latest review of a task, or a review task's own record, as both clients read it. */
export function reviewView(tasks: Projects["tasks"], task: Task): Record<string, unknown> | undefined {
  const review = latestReview(tasks, task);
  if (review?.review !== undefined) {
    return {
      id: review.id,
      state: review.state,
      commit: review.review.commit,
      ...(review.findings === undefined ? {} : { findings: review.findings }),
    };
  }
  if (task.review !== undefined) {
    return {
      id: task.id,
      state: task.state,
      commit: task.review.commit,
      ...(task.findings === undefined ? {} : { findings: task.findings }),
    };
  }
  return undefined;
}

export function receipt(project: ServedProject, id: string): Record<string, string> {
  const task = project.projects.tasks.get(id);
  if (task === undefined) throw new ToolRefused(`there is no task "${id}"`);
  return { task: task.id, ...whereIs(task) };
}

/** Where a found task, or the one that follows it, is now. */
export function receiptOf(found: FoundTask, id: string = found.task.id): Record<string, string> {
  if (found.project !== undefined) return receipt(found.project, id);
  const task = found.tasks.get(id) ?? found.task;
  return { task: task.id, ...whereIs(task) };
}

function listProjects(_args: Record<string, unknown>, context: ToolContext): unknown {
  return {
    projects: visible(context).map((project) => {
      const settings = project.projects.settings();
      return {
        project: project.id,
        ...(settings.name === undefined ? {} : { name: settings.name }),
        path: project.projects.projectPath,
        queues: Object.keys(settings.queues),
        default_queue: settings.defaultQueue,
        default_checks: settings.checks.map((check) => (typeof check === "string" ? check : check.run)),
        default_done: settings.doneBy,
        ...(settings.review === undefined ? {} : { review: settings.review }),
      };
    }),
  };
}

/** A task of the bot itself as list_tasks and read_task say it. */
function ownSummary(task: Task): Record<string, string> {
  return {
    task: task.id,
    bot: task.owner.id,
    ...(task.title === undefined ? {} : { title: task.title }),
    queue: task.rules.queue,
    ...whereIs(task),
  };
}

function listQueues(args: Record<string, unknown>, context: ToolContext): unknown {
  const only = optionalText(args.project);
  const served = only === undefined ? visible(context) : [projectNamed(context, only)];
  return queueStatus({
    served,
    store: context.store,
    agentNames: context.agentNames ?? [],
    ...(context.workerNodes === undefined ? {} : { workerNodes: context.workerNodes }),
  });
}

async function listToday(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const only = optionalText(args.project);
  const served = only === undefined ? visible(context) : [projectNamed(context, only)];
  const zone = optionalText(args.zone);
  try {
    return await todayStatus({
      served,
      store: context.store,
      chats: context.chats,
      now: (context.clock ?? Date.now)(),
      ...(zone === undefined ? {} : { zone }),
      ...(context.tasks === undefined ? {} : { tasks: context.tasks }),
      ...(context.models === undefined ? {} : { models: context.models }),
    });
  } catch (error) {
    if (error instanceof TodayError) throw new ToolRefused(error.message);
    throw error;
  }
}

function doctorAnswer(_args: Record<string, unknown>, context: ToolContext): Promise<DoctorAnswer> {
  if (context.doctor === undefined) throw new ToolRefused("this server cannot check itself");
  return context.doctor();
}

function listTasks(args: Record<string, unknown>, context: ToolContext): unknown {
  const only = optionalText(args.project);
  const state = optionalText(args.state);
  const projects = only === undefined ? visible(context) : [projectNamed(context, only)];
  const bot = context.grant.bot;
  // A bot's own tasks, when it asks for no one project; never another bot's.
  const own =
    bot === undefined || only !== undefined || context.tasks === undefined
      ? []
      : context.tasks.list({ owner: { type: "bot", id: bot } });
  return {
    tasks: [
      ...projects.flatMap((project) =>
        tasksOf(project).map((task) => ({ task, summary: summaryOf(project, task) })),
      ),
      ...own.map((task) => ({ task, summary: ownSummary(task) })),
    ]
      .filter(({ task }) => state === undefined || task.state === state)
      .sort((left, right) => left.task.createdAt - right.task.createdAt)
      .map(({ summary }) => summary),
  };
}

/** What a task's chat shows a reader: the last messages, the questions asked and answered. */
async function chatPart(
  task: Task,
  args: Record<string, unknown>,
  context: ToolContext,
): Promise<Record<string, unknown>> {
  const chat = await context.chats.get(task.id);
  const held = chat?.messages ?? [];
  // The chat holds an offered message once the session took it, under the same id.
  const offered = offeredMessages(task).filter((one) => !held.some((message) => message.id === one.id));
  const messages: readonly Omit<ChatMessage, "seq">[] = [...held, ...offered];
  const before = optionalIndex(args.before, messages.length);
  const shown =
    before === undefined
      ? messages.slice(-CHAT_MESSAGES)
      : messages.slice(Math.max(0, before - CHAT_MESSAGES), before);
  const withItems = args.items === true;
  return {
    chat_total: messages.length,
    chat: shown.map((message) => ({
      ...fromOf(task, message),
      text: message.text,
      ...(message.appended === undefined ? {} : { added: message.appended }),
      ...(message.tookMs === undefined ? {} : { took_ms: message.tookMs }),
      ...(message.tokens === undefined ? {} : { tokens: message.tokens }),
      ...(withItems && message.items !== undefined ? { items: message.items } : {}),
      ...(withItems && message.itemsOmitted !== undefined ? { items_omitted: message.itemsOmitted } : {}),
    })),
    questions: (chat?.pending ?? []).map((question) => ({
      id: question.id,
      text: question.prompt,
    })),
    answered_questions: (chat?.answered ?? []).map((question) => ({
      id: question.id,
      text: question.prompt,
      answer: question.answer,
      ...(question.relayedBy === undefined ? {} : { relayed_by: question.relayedBy }),
    })),
  };
}

/** A task of the bot itself, read: it has no project, worktree, checks or review to show. */
async function readOwnTask(
  args: Record<string, unknown>,
  context: ToolContext,
  task: Task,
): Promise<unknown> {
  return {
    ...ownSummary(task),
    opened_by_you: isOpener(context, task),
    rules: { done: task.rules.doneBy },
    instructions: task.messages.map((message) => ({ text: message.text })),
    ...(await chatPart(task, args, context)),
    reports: (task.reports ?? []).map((report) => ({ text: report.text, silent: report.silent })),
    ...(task.result === undefined ? {} : { result: task.result }),
  };
}

async function readTask(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const own = ownBotTask(context, text(args.task));
  if (own !== undefined) return readOwnTask(args, context, own);
  const { task, project } = taskNamed(context, text(args.task));
  const path = project.projects.projectPath;
  const check = latestCheck(context.store, path, task.id);
  const diff = diffSummary(path, project.projects.settings(), task.id);
  const model = project.projects.tasks.modelOf(task);
  const findings = findingsOf(project.projects.tasks, task);
  const review = reviewView(project.projects.tasks, task);
  const asked = approvalAsked(project.projects, context.store, task);
  const links = taskLinksView(
    task,
    (id) => project.projects.tasks.get(id)?.findings,
    (link) => project.projects.linkOutput(task, link),
    asked,
  );
  return {
    ...summaryOf(project, task),
    ...(taskChainView(task) === undefined ? {} : { chain: taskChainView(task) }),
    ...(links === undefined ? {} : { links }),
    ...(asked === undefined ? {} : { asks: asked }),
    opened_by_you: isOpener(context, task),
    rules: {
      after: task.rules.after,
      queue: task.rules.queue,
      checks: task.rules.checks,
      done: task.rules.doneBy,
      opener_may_accept: task.rules.openerAuthorised,
      ...(model === undefined ? {} : { model }),
    },
    ...(review === undefined ? {} : { review }),
    ...(findings === undefined ? {} : { findings }),
    instructions: task.messages.map((message, index) => ({
      text: index === 0 && task.openerText !== undefined ? task.openerText : message.text,
      ...(message.added === undefined ? {} : { added: message.added }),
    })),
    ...(task.brief === undefined ? {} : { brief: task.brief }),
    ...(await chatPart(task, args, context)),
    reports: (task.reports ?? []).map((report) => ({ text: report.text, silent: report.silent })),
    ...(task.result === undefined ? {} : { result: task.result }),
    ...(check === undefined
      ? {}
      : {
          check: {
            passed: check.record.passed,
            commit: check.record.commit,
            current: check.record.revision === task.head,
            ...(check.record.reason === undefined ? {} : { reason: check.record.reason }),
            ...(check.logTail === undefined ? {} : { log_tail: check.logTail }),
          },
        }),
    ...(diff === undefined ? {} : { diff }),
  };
}

/** The arguments of a project's task that a bot's own task does not take. */
const PROJECT_ONLY_ARGUMENTS = ["after", "checks", "queue", "kind", "then", "done"] as const;

/** A task of the bot itself: it works in the folder the bot works in and ends without a merge. */
function openOwnTask(args: Record<string, unknown>, context: ToolContext): unknown {
  const bot = context.grant.bot;
  if (bot === undefined) throw new ToolRefused("name the project");
  if (context.tasks === undefined) throw new ToolRefused("this server cannot open a task of your own");
  for (const name of PROJECT_ONLY_ARGUMENTS) {
    if (args[name] !== undefined) {
      throw new ToolRefused(`a task of your own takes only title, text, start and model, not "${name}"`);
    }
  }
  const start = args.start === undefined ? undefined : readStart(args.start);
  const model = optionalText(args.model);
  const task = context.tasks.open(
    {
      owner: { type: "bot", id: bot },
      opener: { type: "session", id: context.grant.session },
      title: text(args.title),
      message: text(args.text),
      sender: sessionSender(context),
      ...(model === undefined ? {} : { model }),
      rules: {
        queue: "default",
        checks: [],
        doneBy: "accept",
        openerAuthorised: false,
        ...(start === undefined ? {} : { start }),
      },
    },
    // A bot's chat is where the person asked for it.
    start === undefined ? {} : { confirmed: true },
  );
  context.tasks.startQueued(undefined, { owner: { type: "bot", id: bot } });
  const now = context.tasks.get(task.id) ?? task;
  return { task: now.id, bot, ...whereIs(now) };
}

function openTask(args: Record<string, unknown>, context: ToolContext): unknown {
  if (args.project === undefined) return openOwnTask(args, context);
  const project = projectNamed(context, text(args.project));
  const settings = project.projects.settings();
  // Done by itself merges with no person: only the project's settings allow that.
  if (args.done === "checks" && settings.doneBy !== "checks" && settings.openerMayAccept !== true) {
    throw new ToolRefused(
      'this project\'s tasks wait to be accepted; "done": "checks" needs the project settings to allow it',
    );
  }
  for (const id of list(args.after) ?? []) taskNamed(context, id);
  const { start, named } = openAsk(args);
  const task = project.projects.openTask(
    {
      owner: { type: "project", id: project.id },
      opener: { type: "session", id: context.grant.session },
      title: text(args.title),
      message: text(args.text),
      sender: sessionSender(context),
      ...named,
    },
    // Asked for in a bot's or a project's own chat, a repeating task is the person's own word:
    // it runs at once. Any other session's waits for the person to confirm it.
    start !== undefined && inPersonsChat(context.grant) ? { confirmed: true } : {},
  );
  startWaiting(context, project);
  return receipt(project, task.id);
}

function openReview(args: Record<string, unknown>, context: ToolContext): unknown {
  const { task, project } = taskNamed(context, text(args.task));
  const running = runningReviewId(task);
  if (running !== undefined) throw new ToolRefused(`task "${task.id}" is in review already: ${running}`);
  // A chain that came to its review runs this one as its next review link.
  const entered = reviewAgain(task, task.updatedAt);
  if (entered !== undefined) {
    const review = openReviewLink(project.projects, entered, (at, now) => reviewAgain(at, now) ?? at, {
      opener: { type: "session", id: context.grant.session },
      sender: sessionSender(context),
      text: text(args.text),
      title: optionalText(args.title),
      queue: optionalText(args.queue),
      model: optionalText(args.model),
    });
    startWaiting(context, project);
    return { ...receipt(project, review.id), reviews: task.id, commit: review.review?.commit };
  }
  const rangeResult = taskReviewRange(project.projects.projectPath, project.projects.settings(), task.id);
  if (rangeResult.kind === "no-commit") {
    throw new ToolRefused(`task "${task.id}" has no commit to review yet`);
  }
  if (rangeResult.kind === "no-merge-base") {
    throw new ToolRefused(
      `task "${task.id}" has no merge base with ${project.projects.settings().mainBranch}: ${rangeResult.detail}`,
    );
  }
  const range = rangeResult.range;
  const commit = range.commit;
  const previous = latestReview(project.projects.tasks, task)?.review?.commit;
  const queue = optionalText(args.queue);
  const model = optionalText(args.model);
  const review = project.projects.openTask({
    owner: task.owner,
    opener: { type: "session", id: context.grant.session },
    title: optionalText(args.title) ?? `Review of ${task.title ?? task.id}`,
    message: `Review task ${task.id} at commit ${commit}. Do not change any file.\n\n${reviewRangeText(range, previous)}\n\n${reviewInstructionsText(task)}\n\n${text(args.text)}`,
    sender: sessionSender(context),
    review: { of: task.id, commit },
    ...(model === undefined ? {} : { model }),
    rules: { ...(queue === undefined ? {} : { queue }) },
  });
  startWaiting(context, project);
  return { ...receipt(project, review.id), reviews: task.id, commit };
}

/** Who gets a stored message, as far as it is known when the call answers. */
function deliveryOf(offered: boolean): string {
  return offered ? "running session, or next round if it ends first" : "next round";
}

async function reply(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const found = sessionTask(context, text(args.task));
  const sender = sessionSender(context);
  const { task: after, offered } = await replyToTask(found.tasks, context.chats, found.task.id, text(args.text), sender);
  startDue(context, found);
  return {
    ...receiptOf(found, after.id),
    delivery: deliveryOf(offered),
    ...(after.id === found.task.id ? {} : { follows: found.task.id }),
  };
}

const ALLOW_CHOICES = new Set([
  "allow",
  "allow_once",
  "allow_always",
  "send_once",
  "allow_target",
  "yes",
]);

const DENY_CHOICES = new Set([
  "reject",
  "reject_once",
  "reject_always",
  "deny",
  "deny_once",
  "deny_always",
  "no",
  "decline",
]);

function choiceLabel(label: string): string {
  return label.trim().toLowerCase();
}

function permissionChoices(question: PendingQuestion): { allow: string; deny: string } | undefined {
  const labels = question.choices?.map((choice) => choice.label) ?? [];
  const allow = labels.find((label) => ALLOW_CHOICES.has(choiceLabel(label)));
  const deny = labels.find((label) => DENY_CHOICES.has(choiceLabel(label)));
  if (allow === undefined || deny === undefined) return undefined;
  return { allow, deny };
}

export function answerFor(question: PendingQuestion, args: Record<string, unknown>): AgentAnswer {
  const allow = typeof args.allow === "boolean" ? args.allow : undefined;
  const choice = optionalText(args.choice);
  const chosen = list(args.choices) ?? [];
  const freeText = optionalText(args.text);
  const hasChoice = choice !== undefined || chosen.length > 0;
  if (allow !== undefined && hasChoice) {
    throw new ToolRefused("an answer gives either allow or a choice, not both");
  }
  if (choice !== undefined && chosen.length > 0) {
    throw new ToolRefused("an answer gives either choice or choices, not both");
  }
  if (allow === undefined && !hasChoice && freeText === undefined) {
    throw new ToolRefused("an answer must give allow, a choice or text");
  }
  let choices: readonly string[] | undefined;
  if (allow !== undefined) {
    const offered = permissionChoices(question);
    if (offered === undefined) {
      throw new ToolRefused("this question is not a yes/no permission question");
    }
    choices = [allow ? offered.allow : offered.deny];
  } else if (hasChoice) {
    const offered = question.choices?.map((item) => item.label) ?? [];
    if (offered.length === 0) {
      throw new ToolRefused("this question takes no choices");
    }
    const picked = choice !== undefined ? [choice] : chosen;
    for (const label of picked) {
      if (!offered.includes(label)) {
        throw new ToolRefused(`this question does not offer the choice "${label}"`);
      }
    }
    if (picked.length > 1 && question.multiple !== true) {
      throw new ToolRefused("this question takes one choice");
    }
    choices = picked;
  }
  if (freeText !== undefined && question.freeText !== true) {
    throw new ToolRefused("this question takes no free text");
  }
  return {
    ...(choices === undefined ? {} : { choices }),
    ...(freeText === undefined ? {} : { text: freeText }),
  };
}

async function answerQuestion(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const { task, project } = taskNamed(context, text(args.task));
  if (!isOpener(context, task)) {
    throw new ToolRefused(`only the opener of task "${task.id}" or a person may answer it`);
  }
  const questionId = text(args.question);
  const chat = await context.chats.get(task.id);
  const question = chat?.pending.find((item) => item.id === questionId);
  if (question === undefined) {
    throw new ToolRefused(`there is no open question "${questionId}" on task "${task.id}"`);
  }
  const answer = answerFor(question, args);
  let accepted: boolean;
  try {
    accepted = await context.chats.answerQuestion(task.id, questionId, answer, {
      relayedBy: context.grant.session,
    });
  } catch (error) {
    if (isRefusal(error)) throw error;
    const line = messageOf(error).split(/\r?\n/, 1)[0]?.trim() ?? "";
    throw new ToolRefused(line.length === 0 ? "the answer was refused" : line);
  }
  if (!accepted) {
    throw new ToolRefused(`the question "${questionId}" on task "${task.id}" is no longer open`);
  }
  return { ...receipt(project, task.id), question: questionId, answered: true };
}

function renameTask(args: Record<string, unknown>, context: ToolContext): unknown {
  const { task, tasks } = sessionTask(context, text(args.task));
  const renamed = tasks.rename(task.id, text(args.title));
  return { task: renamed.id, title: renamed.title ?? "" };
}

function report(args: Record<string, unknown>, context: ToolContext): unknown {
  const { task, project } = taskNamed(context, text(args.task));
  const silent = args.silent === true;
  project.projects.tasks.report(task.id, text(args.text), { silent });
  return { ...receipt(project, task.id), recorded: true, silent };
}

async function noteInChat(
  context: ToolContext,
  taskId: string,
  text: string,
  sender?: { readonly type: "session"; readonly id: string },
): Promise<void> {
  if ((await context.chats.get(taskId)) !== undefined) {
    context.chats.note(taskId, text, sender === undefined ? undefined : { sender });
  }
}

async function accept(args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const { task, project } = taskNamed(context, text(args.task));
  if (!isOpener(context, task)) {
    throw new ToolRefused(`only the opener of task "${task.id}" or a person may accept it`);
  }
  const projectPath = project.projects.projectPath;
  if (args.relayed === true) {
    acceptProjectTask(project.projects.tasks, projectPath, task.id, "person");
    await noteInChat(
      context,
      task.id,
      `Accepted by the person, relayed by ${context.grant.session}.`,
      { type: "session", id: context.grant.session },
    );
    startWaiting(context, project);
    return receipt(project, task.id);
  }
  acceptProjectTask(project.projects.tasks, projectPath, task.id, "opener");
  startWaiting(context, project);
  return receipt(project, task.id);
}

function dismissFindings(args: Record<string, unknown>, context: ToolContext): unknown {
  const { task, project } = taskNamed(context, text(args.task));
  if (!isOpener(context, task)) {
    throw new ToolRefused(`only the opener of task "${task.id}" or a person may dismiss its findings`);
  }
  project.projects.tasks.dismissFindings(task.id);
  return { ...receipt(project, task.id), dismissed: true };
}

function close(args: Record<string, unknown>, context: ToolContext): unknown {
  const found = sessionTask(context, text(args.task));
  if (found.project !== undefined) mayManageScheduled(context, found.task);
  found.tasks.close(found.task.id);
  // A bot's own task starts nothing by ending.
  if (found.project === undefined) return { task: found.task.id, bot: context.grant.bot, ...receiptOf(found) };
  startWaiting(context, found.project);
  return receiptOf(found);
}

function moveToFront(args: Record<string, unknown>, context: ToolContext): unknown {
  const { task, project } = taskNamed(context, text(args.task));
  if (!isOpener(context, task)) {
    throw new ToolRefused(`only the opener of task "${task.id}" or a person may move it`);
  }
  project.projects.tasks.moveToFront(task.id);
  startWaiting(context, project);
  return receipt(project, task.id);
}

function runChecksAgain(args: Record<string, unknown>, context: ToolContext): unknown {
  const { task, project } = taskNamed(context, text(args.task));
  project.projects.tasks.recheck(task.id);
  return receipt(project, task.id);
}

async function listInbox(_args: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  const items: Record<string, unknown>[] = [];
  const followUps: Record<string, unknown>[] = [];
  const open = await context.chats.openQuestions();
  for (const project of visible(context)) {
    const all = tasksOf(project);
    const reviews = latestReviews(all);
    for (const task of all) {
      if (task.state === "pending") {
        const yours =
          isOpener(context, task) &&
          (!isWaitingReason(task.reason) || (task.rules.openerAuthorised && !onlyPersonEnds(task)));
        const findings = findingsOf(project.projects.tasks, task);
        items.push({
          ...summaryOf(project, task),
          ...(findings === undefined ? {} : { findings }),
          waits_for: yours ? "you" : "person",
        });
      } else if (task.state === "working") {
        for (const question of open.get(task.id) ?? []) {
          items.push({
            ...summaryOf(project, task),
            question: question.prompt,
            question_id: question.id,
            waits_for: "person",
          });
        }
      }
      if (task.state !== "done" || task.review !== undefined) continue;
      const review = reviews.get(task.id);
      if (review === undefined || review.followUpsDismissed === true) continue;
      const minors = (review.findings ?? []).filter(
        (finding) => finding.severity === "minor" || finding.severity === "nit",
      );
      if (minors.length === 0) continue;
      const taken = all.some(
        (candidate) =>
          candidate.id !== task.id &&
          (candidate.createdOrder ?? 0) > (review.createdOrder ?? 0) &&
          candidate.rules.after.includes(task.id),
      );
      if (taken) continue;
      followUps.push({
        project: project.id,
        task: task.id,
        ...(task.title === undefined ? {} : { title: task.title }),
        review: review.id,
        findings: minors,
      });
    }
  }
  return { inbox: items, follow_ups: followUps };
}

export const string = (description: string, values?: readonly string[]): PropertySchema => ({
  type: "string",
  description,
  ...(values === undefined ? {} : { enum: values }),
});

export const strings = (description: string): PropertySchema => ({
  type: "array",
  description,
  items: { type: "string" },
});

const number = (description: string): PropertySchema => ({
  type: "number",
  description,
});

export function schema(
  properties: Record<string, PropertySchema>,
  required: readonly string[] = [],
): InputSchema {
  return { type: "object", properties, required, additionalProperties: false };
}

const TASK = { task: string("The task id.") };

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: "list_projects",
    description: "List the projects you may work in, with their queues, default checks and done rule.",
    inputSchema: schema({}),
    run: listProjects,
  },
  {
    name: "list_tasks",
    description: "List tasks with their state and the one-line reason a queued or pending task waits, or why a working task waits.",
    inputSchema: schema({
      project: string("Only this project."),
      state: string("Only this state.", TASK_STATES),
    }),
    run: listTasks,
  },
  {
    name: "queue_status",
    description:
      "The projects' queues: each queue in its settings order with its places, how many are taken, the worker node it names and its queued and working tasks, with the agents' running task sessions and the worker nodes' states. A task is listed where it takes or waits for a place.",
    inputSchema: schema({
      project: string("Only this project."),
    }),
    run: listQueues,
  },
  {
    name: "today",
    description:
      "Today in the projects you may see: what was merged or done today, the inbox entries that wait for the person now, how many tasks work now and were opened today, and the tasks a check or a review sent back today, most often first. At most 50 entries of each list, with the full counts. An IANA time zone name, the computer's by default.",
    inputSchema: schema({
      project: string("Only this project."),
      zone: string("An IANA time zone name, such as Europe/Paris; the computer's when absent."),
    }),
    run: listToday,
  },
  {
    name: "doctor",
    description:
      "Check the server and what it connects to, with the same checks and answer as GET /v1/doctor and operad doctor. Read only: each check has its code, state, line and values; answers may be kept for a short time and say ageMs.",
    inputSchema: schema({}),
    run: doctorAnswer,
  },
  {
    name: "read_task",
    description:
      "Read one task: its rules, state and step, its chat's messages and reports, the latest check result with the end of its log, the end of what its last link of commands wrote, also while it runs, and a summary of its diff. chat holds the last 30 messages, chat_total is the count, and before=<index> reads the 30 messages before that index. Set items to true to include each message's steps.",
    inputSchema: schema(
      {
        ...TASK,
        before: number(
          "before=<index> reads the 30 messages before that index; chat holds the last 30 messages and chat_total is the count.",
        ),
        items: {
          type: "boolean",
          description: "Include each chat message's steps (thinking and tool calls) when true.",
        },
      },
      ["task"],
    ),
    run: readTask,
  },
  {
    name: "open_task",
    description:
      "Open a task in a project. You are recorded as its opener. Returns the task id and whether it is working or queued, and why.",
    inputSchema: schema(
      {
        project: string(
          "The project id. Omit it in a bot's chat to open a task of your own: it works in your folder and ends without a merge, and takes only title, text, start and model.",
        ),
        title: string("A short title."),
        text: string("What to do: the task's first message."),
        after: strings("Ids of tasks that must be done before this one starts."),
        checks: strings(
          "Shell commands that must all pass before the task's work is merged. Omit to use the project's default checks.",
        ),
        queue: string("The queue of the task. Omit to use the default queue."),
        model: string(
          "A model the task's queue allows. Omit to use the queue's default for whichever agent takes the task.",
        ),
        kind: string(
          "The kind the task starts with. Omit for the project's default.",
        ),
        then: strings(
          "The kinds that follow the first one, in order, for this task only. Omit to follow the project's settings.",
        ),
        done: string(
          'How the task becomes done: "accept" waits to be accepted; "checks" is done once the checks pass, when the project allows that.',
          ["accept", "checks"],
        ),
        start: {
          type: "object",
          description:
            'When the task starts. Once: {"at": "2026-03-02T09:00:00Z"}. By the calendar, a new task each time: {"days": ["mon","tue","wed","thu","fri"], "time": "09:00", "zone": "Europe/Paris"} (days are mon to sun or 1 to 7; zone is an IANA name, by default the computer\'s). A time the clock skips on a daylight saving day runs once, shifted by the jump; a time it repeats runs once, the first time. Times missed while the computer slept are made up with one run. A run that has not ended makes the next time be skipped. A repeating task asked for outside a person\'s chat waits for the person to confirm it. Omit to start when it can.',
        },
      },
      ["title", "text"],
    ),
    run: openTask,
  },
  {
    name: "open_review",
    description:
      "Open a task that reviews another task's work and changes nothing. It records the commit reviewed; that task cannot be accepted once its own change against main differs from the one reviewed.",
    inputSchema: schema(
      {
        task: string("The id of the task to review."),
        text: string("What to look for."),
        title: string("A short title."),
        queue: string("The queue of the review."),
        model: string(
          "A model the review queue allows. Omit to use the queue's default for whichever agent takes the review.",
        ),
      },
      ["task", "text"],
    ),
    run: openReview,
  },
  {
    name: "reply_to_task",
    description:
      "Send a message to a task; it changes what the task does. It is stored when this answers: do not send it again. Says whether the running session gets it, at its next step, or it waits for the next round. A reply to a done task opens a new task that follows it.",
    inputSchema: schema({ ...TASK, text: string("The message.") }, ["task", "text"]),
    run: reply,
  },
  {
    name: "answer_question",
    description:
      "Answer a question a running task asked the person, with the answer the person gave. Give allow (true or false) for a yes/no question, the choice for a question with choices, and optional free text.",
    inputSchema: schema(
      {
        ...TASK,
        question: string("The question id."),
        allow: {
          type: "boolean",
          description: "For a yes/no question: true allows it, false refuses it.",
        },
        choice: string("The chosen label for a question with choices."),
        choices: strings("The chosen labels for a question with choices."),
        text: string("The person's free text answer, if any."),
      },
      ["task", "question"],
    ),
    run: answerQuestion,
  },
  {
    name: "rename_task",
    description: "Change a task's title without changing its state, rules or chat.",
    inputSchema: schema({ ...TASK, title: string("The new title.") }, ["task", "title"]),
    run: renameTask,
  },
  {
    name: "report_on_task",
    description:
      "Record a report on a task. A silent report is routine with nothing to tell: it is shown in the task and notifies nobody.",
    inputSchema: schema(
      {
        ...TASK,
        text: string("The report."),
        silent: { type: "boolean", description: "True when nobody needs to be told." },
      },
      ["task", "text"],
    ),
    run: report,
  },
  {
    name: "accept_task",
    description:
      "Accept a pending task you opened as done, which merges its work. Only when a person allowed its opener to, and its checks passed. A task that changed a file matching acceptByPerson is accepted only by the person, or with relayed: true when the opener relays the person's own decision. So is a task whose chain waits for the person: read_task says on its open link what that link asks approval of, and accepting it opens the next link, or merges when it is the last.",
    inputSchema: schema(
      {
        ...TASK,
        relayed: {
          type: "boolean",
          description:
            "True only when the person said in their own words to accept this task; the opener relays the person's decision.",
        },
      },
      ["task"],
    ),
    run: accept,
  },
  {
    name: "dismiss_findings",
    description:
      "Dismiss the minor and nit findings of a task you opened, or of its review, so they leave list_inbox's follow-ups. Open a task for them instead when they should be fixed.",
    inputSchema: schema(
      { task: string("The accepted task id, or the id of its review task.") },
      ["task"],
    ),
    run: dismissFindings,
  },
  {
    name: "close_task",
    description: "Close a task: stop it without finishing it.",
    inputSchema: schema(TASK, ["task"]),
    run: close,
  },
  {
    name: "move_task_to_front",
    description: "Move a task you opened to the front of its queue.",
    inputSchema: schema(TASK, ["task"]),
    run: moveToFront,
  },
  {
    name: "run_checks_again",
    description: "Run the checks of a task's latest work again.",
    inputSchema: schema(TASK, ["task"]),
    run: runChecksAgain,
  },
  {
    name: "list_inbox",
    description:
      "The inbox: everything that waits for a person or for you, with pending tasks and their reason, and questions asked by running tasks.",
    inputSchema: schema({}),
    run: listInbox,
  },
];

/** Errors an agent reads as the tool's answer; anything else is a server fault. */
export function isRefusal(error: unknown): error is Error {
  return (
    error instanceof ToolRefused ||
    error instanceof TaskError ||
    (error instanceof Error && (error.name.startsWith("Chat") || error.name === "ProjectSettingsError"))
  );
}
