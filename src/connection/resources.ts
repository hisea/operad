/**
 * The fixed HTTP resources (ADR 0002 D10): bots, projects, chats, tasks, the
 * inbox, and the agents' settings with their usage. One handler per operation
 * of `api.json`, named by its operationId. A client acts for the person: its
 * answers are the person's own and it may do every task action (ADR 0002 D2).
 * The server describes no layout: each answer is data.
 */

import {
  agentCapabilities,
  agentSettingsFor,
  catalogModelName,
  readOnce,
  defaultAccess,
  providersOfAgent,
  type AccessLevel,
  type AgentsSettings,
  type AgentStatusService,
  type ModelCatalog,
  type SubscriptionUsage,
} from "../agents/index.ts";
import {
  agentChoices,
  BotError,
  memoryBackupsOf,
  restoreMemoryBackup,
  botAccess,
  isBotAccess,
  botOptions,
  BotFieldError,
  changeBotInHome,
  checkMcpServers,
  createBotInHome,
  McpSettingsError,
  parseMcpServersText,
  removeBotFromHome,
  syncBotChat,
  botOfChat,
  withHomeFilesProtected,
  findWikiNotes,
  noteName,
  readKnowledgeBase,
  readWikiNote,
  wikiNotes,
  WikiPathError,
  type Bot,
  type KnowledgeBase,
  type OwnSearch,
  type BotChange,
  type BotEffects,
  type BotManageContext,
  type Bots,
  type McpServerGiven,
  type NewBot,
  botSkillList,
  mcpServerState,
} from "../bots/index.ts";
import { MCP_AGENTS } from "./bot-mcp.ts";
import { chatContext, isPicture, MissingAgentError, type ChatChoice, type ChatUpload, type Chat, type ChatMessage, type ChatMessageItem, type Chats, type PendingQuestion, type WaitingOutcome, type WaitingRefusal } from "../chats/index.ts";
import { systemClock, type Clock } from "../platform/index.ts";
import { isRecord, messageOf } from "../platform/support.ts";
import {
  acceptProjectTask,
  approvalAsked,
  latestCheck,
  linkFiles,
  MAX_TASK_FILE_BYTES,
  taskFile,
} from "../projects/index.ts";
import type { Store } from "../store/index.ts";
import { chainProgress } from "../tasks/chain-progress.ts";
import { execRuns } from "../tasks/exec-link.ts";
import { taskLinks, type TaskLink } from "../tasks/links.ts";
import { offeredMessages, replyToTask } from "../tasks/reply.ts";
import { noteLine, scheduleZone, taskReasonLineFor } from "./lines.ts";
import type { DoctorAnswer } from "./doctor.ts";
import { queueStatus } from "./queues.ts";
import { localZone, readStart } from "../tasks/schedule.ts";
import { listScheduled, scheduledRuns, scheduledView, type ScheduledView } from "../tasks/scheduled.ts";
import { taskChainView, taskLinksView } from "../tasks/view.ts";
import type { Task, TaskStart, Tasks } from "../tasks/types.ts";
import {
  tailnetLoginItem,
  TailnetSettingsError,
  type TailnetControl,
} from "./tailnet/index.ts";
import {
  listClientTokens,
  listSessionTokens,
  renameClientToken,
  revokeClientToken,
  revokeSessionToken,
  type ClientGrant,
  type SessionGrant,
} from "./tokens.ts";
import { REMOTE_REFUSAL, type TerminalStarter, type Terminals } from "./terminals.ts";
import { DreamingRefused, type BotDreaming } from "./bot-dreaming.ts";
import type { BotReviews } from "./bot-review.ts";
import { removeNodeKey } from "./node-keys.ts";
import type { NodeState } from "./node-link.ts";
import { workerNodeJson, workerNodesOf } from "./worker-nodes.ts";
import {
  answerFor,
  list,
  openAsk,
  optionalText,
  projectTask,
  refusedAs,
  reviewView,
  showsReason,
  startDue,
  startWaiting,
  ToolRefused,
  type FoundTask,
  type ServedProject,
} from "./tools.ts";
import { readBotPage } from "./bot-page.ts";
import { closeTopic, listTopics, makeTopic, renameTopic, topicJson, type TopicSync } from "./topics.ts";
import { copyMcpServer } from "../bots/mcp.ts";

/** How long an upload may send nothing before it is refused and its place given back, in milliseconds. */
export const UPLOAD_STALL_MS = 60_000;

/** The chat of a project and of a bot have these ids; a task's chat has the task's id. */
export const PROJECT_CHAT_PREFIX = "project-";
export const BOT_CHAT_PREFIX = "bot-";

export function projectChatId(project: string): string {
  return `${PROJECT_CHAT_PREFIX}${project}`;
}

export function botChatId(bot: string): string {
  return `${BOT_CHAT_PREFIX}${bot}`;
}

export interface ResourcesOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly projects: readonly ServedProject[];
  /** The tasks of the home, for the bots' tasks; a project's tasks are read through its project. */
  readonly tasks?: Tasks | undefined;
  readonly bots?: Bots | undefined;
  /** The home, where `bots.json` is; without it, with the effects or the bots, no bot is made, changed or removed. */
  readonly home?: string | undefined;
  /** What a bot change does besides writing the file (the runner's). */
  readonly botEffects?: BotEffects | undefined;
  /** The person's own home folder, where `.agents/skills` is; defaults to the machine's. */
  readonly userHome?: string | undefined;
  /** The home's agent settings and the agents it uses. */
  readonly agents: AgentsSettings;
  readonly agentNames: readonly string[];
  /** Whether the program of an agent is on this computer; without it each of `agentNames` is. */
  readonly installed?: ((agent: string) => boolean) | undefined;
  /** What the agents say of their models; without it they have no list of their own. */
  readonly models?: ModelCatalog | undefined;
  /** Whether each agent is installed and logged in, and whether git is there. */
  readonly agentStatus?: AgentStatusService | undefined;
  /** Reads the agents' subscription usage (the agents module's `readAgentUsage`). */
  readonly readUsage: () => Promise<readonly SubscriptionUsage[]>;
  readonly log: (message: string) => void;
  /** The clock a stream's heartbeat runs on; a test injects its own. */
  readonly clock?: Clock | undefined;
  /** The time last use is recorded at; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** How often a quiet stream is written to (`stream.ts`). */
  readonly heartbeatMs?: number | undefined;
  /** How much a client may leave unread without having to keep taking it (`stream.ts`); a terminal's stream closes there. */
  readonly streamLimitBytes?: number | undefined;
  /** The most a chat's stream or the change stream queues (`stream.ts`). */
  readonly streamHardLimitBytes?: number | undefined;
  /** The Terminal page's terminals (`terminals.ts`); without them every terminal request is refused. */
  readonly terminals?: Terminals | undefined;
  /** The worker nodes with whether each is connected (`node-link.ts`); without it every node is listed as offline. */
  readonly workerNodes?: (() => readonly NodeState[]) | undefined;
  /** Calls `listener` when a worker node connects, goes away or is seen, so the change stream tells a client to read again. */
  readonly watchQueues?: ((listener: () => void) => () => void) | undefined;
  /** The running tailnet node and its switch. */
  readonly tailnet?: TailnetControl | undefined;
  /** Telegram's side of a topic made or renamed in an app (`topics.ts`); without it a topic is the app's only. */
  readonly topics?: TopicSync | undefined;
  /** The bots' search index, for the wiki's links, the notes that link to a note and the search of its text. */
  readonly ownSearch?: OwnSearch | undefined;
  /** Told when the person restored a file of a bot's memory, so the check after a round takes it as accepted. */
  readonly memoryWritten?: ((bot: string, paths: readonly string[]) => void) | undefined;
  /** The bots' reviews (`bot-review.ts`); without them a review is refused. */
  readonly reviews?: Pick<BotReviews, "start"> | undefined;
  /** Dreaming (bot-dreaming.ts); without it a start of it is refused. */
  readonly dreaming?: Pick<BotDreaming, "request"> | undefined;
  /** The server's doctor answer, shared with the doctor tool and kept for a short time. */
  readonly doctor?: (() => Promise<DoctorAnswer>) | undefined;
}

/** A request the server refuses, with the status and the line a person reads. */
export class HttpRefusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The property of the request the refusal is about, when it names one. */
    readonly field?: string | undefined,
  ) {
    super(message);
    this.name = "HttpRefusal";
  }
}

/**
 * A request's body as bytes, refused with 413 and `refusal`'s words once it is
 * larger than `limit`: by its Content-Length before anything is read, else as
 * soon as what was read passes the limit, so a larger body is never held.
 */
export async function readBytes(
  request: Request,
  limit: number,
  refusal: string = `the body is larger than ${limit} bytes`,
  /** With it, a body that sends nothing for `ms` is refused with 408 on this clock. */
  stall?: { readonly clock: Clock; readonly ms: number },
): Promise<Uint8Array> {
  const tooLarge = (): HttpRefusal => new HttpRefusal(413, refusal);
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) throw tooLarge();
  const reader = request.body?.getReader();
  if (reader === undefined) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = reader.read();
    let timer: unknown;
    const waiting =
      stall === undefined
        ? next
        : Promise.race([
            next,
            new Promise<never>((_resolve, reject) => {
              timer = stall.clock.setTimeout(() => reject(new HttpRefusal(408, "the file stopped arriving")), stall.ms);
            }),
          ]);
    let chunk: Awaited<typeof next>;
    try {
      chunk = await waiting;
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      if (timer !== undefined) stall?.clock.clearTimeout(timer);
    }
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(chunk.value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export interface HandlerInput {
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly body: unknown;
  readonly request: Request;
  /** True when the request came straight from this machine (`isLocalRequest`). */
  readonly local: boolean;
  /** True when the request came through the tailnet node's proxy. */
  readonly viaTailnet: boolean;
  /** The app whose token made the request. */
  readonly starter: TerminalStarter;
}

/** A handler's answer: a JSON value sent with the operation's success status, or a whole response. */
export type Handler = (input: HandlerInput, options: ResourcesOptions) => Promise<unknown> | unknown;

type Json = Record<string, unknown>;

function param(input: HandlerInput, name: string): string {
  const value = input.params[name];
  if (value === undefined) throw new HttpRefusal(400, `the path needs a ${name}`);
  return value;
}

function body(input: HandlerInput): Json {
  return isRecord(input.body) ? input.body : {};
}

function optional<T>(key: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}

// --- lookups -------------------------------------------------------------

function projectNamed(options: ResourcesOptions, id: string): ServedProject {
  const found = options.projects.find((project) => project.id === id);
  if (found === undefined) throw new HttpRefusal(404, `there is no project "${id}"`);
  return found;
}

function botNamed(options: ResourcesOptions, id: string): Bot {
  const found = options.bots?.find(id);
  if (found === undefined) throw new HttpRefusal(404, `there is no bot "${id}"`);
  return found;
}

/** The home a bot's memory backups are kept in; a server without one keeps none. */
function memoryHome(options: ResourcesOptions): string {
  if (options.home === undefined) throw new HttpRefusal(409, "memory backups are not kept on this server");
  return options.home;
}

/** A refusal of a module as a person reads it, with this status. */
const refusedWith = (status: number) => (message: string) => new HttpRefusal(status, message);

export function findTask(options: ResourcesOptions, id: string): FoundTask | undefined {
  const found = projectTask(options.projects, id);
  if (found !== undefined) return found;
  const tasks = options.tasks;
  const task = tasks?.get(id);
  if (tasks !== undefined && task?.owner.type === "bot" && options.bots?.find(task.owner.id) !== undefined) {
    return { task, tasks };
  }
  return undefined;
}

function taskNamed(options: ResourcesOptions, id: string): FoundTask {
  const found = findTask(options, id);
  if (found === undefined) throw new HttpRefusal(404, `there is no task "${id}"`);
  return found;
}

/** Oldest first; the same time is ordered by key, as the tasks module orders tasks. */
function byTimeThenKey(leftTime: number, leftKey: string, rightTime: number, rightKey: string): number {
  if (leftTime !== rightTime) return leftTime - rightTime;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

/** The tasks of the served projects and of the bots, oldest first; with `states`, only those in one of them are read. */
export function allTasks(options: ResourcesOptions, states: readonly string[] = []): FoundTask[] {
  const found: FoundTask[] = [];
  const listed = (tasks: Tasks, owner: Task["owner"]): readonly Task[] =>
    states.length === 0
      ? tasks.list({ owner })
      : [...new Set(states)].flatMap((state) => tasks.list({ owner, state: state as Task["state"] }));
  for (const project of options.projects) {
    for (const task of listed(project.projects.tasks, { type: "project", id: project.id })) {
      found.push({ task, tasks: project.projects.tasks, project });
    }
  }
  const tasks = options.tasks;
  if (tasks !== undefined) {
    for (const bot of options.bots?.list() ?? []) {
      for (const task of listed(tasks, { type: "bot", id: bot.id })) found.push({ task, tasks });
    }
  }
  return found.sort((left, right) => byTimeThenKey(left.task.createdAt, left.task.id, right.task.createdAt, right.task.id));
}

/** The scheduled tasks of the served projects and of the bots; no other task is looked at. */
function scheduledTasks(options: ResourcesOptions): FoundTask[] {
  const found: FoundTask[] = [];
  for (const project of options.projects) {
    for (const task of project.projects.tasks.view().scheduled()) {
      if (task.owner.type === "project" && task.owner.id === project.id) found.push({ task, tasks: project.projects.tasks, project });
    }
  }
  const tasks = options.tasks;
  if (tasks === undefined) return found;
  const bots = new Set((options.bots?.list() ?? []).map((bot) => bot.id));
  for (const task of tasks.view().scheduled()) {
    if (task.owner.type === "bot" && bots.has(task.owner.id)) found.push({ task, tasks });
  }
  return found;
}

type ChatTarget =
  | { readonly kind: "task"; readonly found: FoundTask }
  | { readonly kind: "project"; readonly project: ServedProject }
  | { readonly kind: "bot"; readonly bot: Bot };

function chatTarget(options: ResourcesOptions, id: string): ChatTarget {
  const task = findTask(options, id);
  if (task !== undefined) return { kind: "task", found: task };
  if (id.startsWith(PROJECT_CHAT_PREFIX)) {
    const project = options.projects.find((item) => item.id === id.slice(PROJECT_CHAT_PREFIX.length));
    if (project !== undefined) return { kind: "project", project };
  }
  const botName = botOfChat(id);
  if (botName !== undefined) {
    const bot = options.bots?.find(botName);
    if (bot !== undefined) return { kind: "bot", bot };
  }
  throw new HttpRefusal(404, `there is no chat "${id}"`);
}

/** Of these chats, those that are not a task's: the projects', the bots' and the ones a bot has beside its own (one per Telegram topic). */
function ownChatIds(options: ResourcesOptions, ids: Iterable<string>): string[] {
  const bots = new Set((options.bots?.list() ?? []).map((bot) => botChatId(bot.id)));
  const projects = new Set(options.projects.map((project) => projectChatId(project.id)));
  return [...ids].filter(
    (id) =>
      projects.has(id) ||
      bots.has(id) ||
      (id.startsWith(BOT_CHAT_PREFIX) && id.includes(".") && bots.has(botChatId(botOfChat(id) ?? ""))),
  );
}

// --- shapes --------------------------------------------------------------

/** The zone of a task's calendar rule when it is not this computer's. */
export { scheduleZone };

/** What a task's bars are drawn from: its chain's links, or the steps of a task with no chain. */
function stepsJson(tasks: Tasks, task: Task): Json {
  const progress = chainProgress(task);
  return progress === undefined ? { steps: tasks.barSteps(task) } : { progress };
}

export function taskSummary(tasks: Tasks, task: Task, bots: ResourcesOptions["bots"], models?: ModelCatalog): Json {
  const offered = offeredMessages(task);
  const agent = tasks.agentOf(task) ?? (task.owner.type === "bot" ? bots?.find(task.owner.id)?.agent : undefined);
  const model = tasks.modelOf(task);
  return {
    id: task.id,
    ...optional("title", task.title),
    owner: { type: task.owner.type, id: task.owner.id },
    state: task.state,
    ...(showsReason(task) ? { reason: task.reason, reasonLine: taskReasonLineFor(task) } : {}),
    ...(task.state === "working" ? optional("step", task.step) : {}),
    queue: task.rules.queue,
    ...optional("agent", agent),
    ...optional("model", model),
    ...optional("modelDisplayName", catalogModelName(models, agent, model)),
    chat: task.id,
    ...optional("reviewOf", task.review?.of),
    ...stepsJson(tasks, task),
    ...(offered.length === 0 ? {} : { offered: offered.map((message) => messageJson(message, scheduleZone(task))) }),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

// What the bot list shows of a bot; the change stream compares it, so a field added here is followed too.
export function botJson(bot: Bot, models?: ModelCatalog): Json {
  return {
    id: bot.id,
    name: bot.name,
    agent: bot.agent,
    ...optional("model", bot.model),
    ...optional("modelDisplayName", catalogModelName(models, bot.agent, bot.model)),
    ...optional("effort", bot.effort),
    folder: bot.folder,
    access: botAccess(bot),
    skillPaths: [...bot.skillPaths],
    ...((bot.mcpServers ?? []).length === 0
      ? {}
      : {
          mcpServers: (bot.mcpServers ?? []).map(copyMcpServer),
        }),
    ...(bot.autoReview === true ? { autoReview: true } : {}),
    ...(bot.dreaming === true ? { dreaming: true } : {}),
    chat: botChatId(bot.id),
  };
}

/** What a change to a bot needs; a server without a home or the effects keeps its bots as they are. */
function botContext(options: ResourcesOptions): BotManageContext {
  if (options.bots === undefined || options.home === undefined || options.botEffects === undefined) {
    throw new HttpRefusal(404, "this server keeps no bots to change");
  }
  return {
    home: options.home,
    bots: options.bots,
    agentNames: options.agentNames,
    effects: options.botEffects,
    ...(options.userHome === undefined ? {} : { userHome: options.userHome }),
  };
}

/** The settings a body names; the schema has checked their types. */
function botSettingsOf(given: Json): BotChange {
  const text = (key: string): string | undefined => optionalText(given[key]);
  const nullable = (key: string): string | null | undefined => (given[key] === null ? null : text(key));
  const access = text("access");
  return {
    name: text("name"),
    agent: text("agent"),
    model: nullable("model"),
    effort: nullable("effort"),
    folder: text("folder"),
    ...(isBotAccess(access) ? { access } : {}),
    skillPaths: list(given.skillPaths),
    ...(typeof given.autoReview === "boolean" ? { autoReview: given.autoReview } : {}),
    ...(typeof given.dreaming === "boolean" ? { dreaming: given.dreaming } : {}),
    ...mcpOf(given),
  };
}

// The tool servers a body names, as a list or as pasted text, or the pasted ones to add; a secret is kept when it has no value.
function mcpOf(given: Json): { readonly mcpServers?: readonly McpServerGiven[]; readonly addMcpServers?: readonly McpServerGiven[] } {
  const list = given["servers"];
  const text = given["serversText"];
  const added = given["addServersText"];
  if (list !== undefined && text !== undefined) throw new BotFieldError("mcpServers", "give the servers as a list or as text, not both");
  if (added !== undefined && (list !== undefined || text !== undefined)) {
    throw new BotFieldError("mcpServers", "give all the servers or the ones to add, not both");
  }
  try {
    if (typeof added === "string") return { addMcpServers: parseMcpServersText(added) };
    if (typeof text === "string") return { mcpServers: parseMcpServersText(text) };
    if (!Array.isArray(list)) return {};
    return {
      mcpServers: checkMcpServers(
        list.map((entry) => {
          const one = typeof entry === "object" && entry !== null && !Array.isArray(entry) ? entry : {};
          const env = Array.isArray(one["env"]) ? one["env"] : undefined;
          return {
            name: one["name"],
            command: one["command"],
            args: one["args"],
            off: one["off"],
            ...(env === undefined
              ? {}
              : {
                  env: Object.fromEntries(
                    env.map((item) => {
                      const variable = typeof item === "object" && item !== null && !Array.isArray(item) ? item : {};
                      return [String(variable["name"]), typeof variable["value"] === "string" ? variable["value"] : null];
                    }),
                  ),
                }),
          };
        }),
      ),
    };
  } catch (error) {
    if (error instanceof McpSettingsError) throw new BotFieldError("mcpServers", error.message);
    throw error;
  }
}

function botOptionsOf(options: ResourcesOptions): Json {
  if (options.home === undefined) throw new HttpRefusal(404, "this server keeps no bots to change");
  return {
    ...botOptions({
      home: options.home,
      agentNames: options.agentNames,
      settings: options.agents,
      models: options.models,
      ...(options.userHome === undefined ? {} : { userHome: options.userHome }),
    }),
  };
}

function projectJson(project: ServedProject): Json {
  const settings = project.projects.settings();
  return {
    id: project.id,
    ...optional("name", settings.name),
    chat: projectChatId(project.id),
    queues: Object.keys(settings.queues),
    defaultQueue: settings.defaultQueue,
    doneBy: settings.doneBy,
  };
}

function clientTokenJson(grant: ClientGrant): Json {
  return {
    name: grant.client,
    createdAt: grant.createdAt,
    ...optional("lastUsedAt", grant.lastUsedAt),
  };
}

function sessionTokenJson(grant: SessionGrant): Json {
  return {
    name: grant.session,
    projects: [...grant.projects],
    createdAt: grant.createdAt,
    ...optional("lastUsedAt", grant.lastUsedAt),
  };
}

function messageItemJson(item: ChatMessageItem): Json {
  if (item.kind === "text" || item.kind === "thinking") {
    return { kind: item.kind, text: item.text };
  }
  return {
    kind: "tool",
    name: item.name,
    ...optional("summary", item.summary),
    result: item.result,
    ...optional("error", item.error),
    ...optional("reason", item.reason),
  };
}

/** The zone of the task a server feed line names, or the fallback; none when its schedule is this computer's. */
export function messageZone(options: ResourcesOptions, message: Omit<ChatMessage, "seq">, fallback?: string): string | undefined {
  if (fallback !== undefined) return fallback;
  if (message.role !== "note" && message.sender?.type !== "server") return undefined;
  const line = noteLine(message.text);
  const id = line.code === "task-status" || line.code === "task-reports" ? line.id : undefined;
  if (id === undefined) return undefined;
  const found = findTask(options, id);
  return found === undefined ? undefined : scheduleZone(found.task);
}

/** A message as a client reads it, with the text the server added and its sender when stored. */
export function messageJson(message: Omit<ChatMessage, "seq">, zone?: string): Json {
  const sender = message.sender;
  return {
    id: message.id,
    from: message.role,
    text: message.text,
    ...(message.role === "note" || message.sender?.type === "server" ? { line: noteLine(message.text, zone) } : {}),
    ...optional("added", message.appended),
    ...(sender === undefined
      ? {}
      : { sender: sender.type === "session" ? { type: "session", id: sender.id } : { type: sender.type } }),
    attachments: message.attachments.map((file) => ({
      name: file.name,
      type: file.type,
      size: file.size,
      picture: isPicture(file.type),
      ...optional("caption", file.caption),
    })),
    ...(message.failed === true ? { failed: true } : {}),
    ...optional("tookMs", message.tookMs),
    ...optional("tokens", message.tokens),
    ...optional("context", message.context),
    ...(message.items === undefined ? {} : { items: message.items.map(messageItemJson) }),
    ...optional("itemsOmitted", message.itemsOmitted),
    ...(message.newSession === true || message.newAgent === true ? { newSession: true } : {}),
    ...optional("memoryHint", message.memoryHint),
    time: message.time,
  };
}

export function questionJson(question: PendingQuestion): Json {
  return {
    id: question.id,
    text: question.prompt,
    ...(question.details === undefined
      ? {}
      : { details: question.details.map((detail) => ({ label: detail.label, value: detail.value })) }),
    ...(question.choices === undefined
      ? {}
      : {
          choices: question.choices.map((choice) => ({
            label: choice.label,
            ...optional("description", choice.description),
          })),
        }),
    ...optional("multiple", question.multiple),
    ...optional("freeText", question.freeText),
    ...optional("after", question.after),
    askedAt: question.askedAt,
  };
}

/** The model a chat not begun yet will run: the task's, the project's default queue's, the bot's. */
function unopenedModel(options: ResourcesOptions, target: ChatTarget): string | undefined {
  if (target.kind === "task") return target.found.tasks.modelOf(target.found.task);
  if (target.kind === "bot") return target.bot.model;
  try {
    return projectChatAgent(options, target.project).model;
  } catch {
    return undefined;
  }
}

/** The agent a chat not begun yet will run. */
function unopenedAgent(options: ResourcesOptions, target: ChatTarget): string | undefined {
  if (target.kind === "task") {
    return target.found.tasks.agentOf(target.found.task) ?? (target.found.task.owner.type === "bot" ? options.bots?.find(target.found.task.owner.id)?.agent : undefined);
  }
  if (target.kind === "bot") return target.bot.agent;
  try {
    return projectChatAgent(options, target.project).agent;
  } catch {
    return undefined;
  }
}

function chatJson(options: ResourcesOptions, id: string, target: ChatTarget, chat: Chat | undefined, lastEventId: number): Json {
  const owner =
    target.kind === "task" ? target.found.task.id : target.kind === "project" ? target.project.id : target.bot.id;
  const zone = target.kind === "task" ? scheduleZone(target.found.task) : undefined;
  const lineZone = (message: Omit<ChatMessage, "seq">): string | undefined => messageZone(options, message, zone);
  const agent = chat?.chosen?.agent ?? chat?.agent ?? (target.kind === "bot" ? target.bot.agent : undefined);
  // A chat on an agent of its own does not run the model its owner names.
  const model = chat?.chosen?.agent === undefined || chat.chosen.agent === chat.agent ? (chat?.model ?? unopenedModel(options, target)) : undefined;
  return {
    id,
    kind: target.kind,
    owner,
    ...optional("agent", agent),
    ...optional("model", model),
    ...optional("modelDisplayName", catalogModelName(options.models, agent ?? unopenedAgent(options, target), model)),
    messages: (chat?.messages ?? []).map((message) => messageJson(message, lineZone(message))),
    waiting: (chat?.waiting ?? []).map((message) => messageJson(message, lineZone(message))),
    ...optional("context", chatContext(chat?.messages ?? [])),
    ...(target.kind === "bot" ? { settings: chatSettingsJson(options, target.bot, chat?.chosen ?? {}) } : {}),
    ...(chat?.fresh === true ? { newSession: true } : {}),
    ...(target.kind === "bot" && chat !== undefined && id !== botChatId(target.bot.id) ? { topic: topicJson(chat, target.bot.id) } : {}),
    questions: (chat?.pending ?? []).map(questionJson),
    answered: (chat?.answered ?? []).map((question) => ({
      id: question.id,
      text: question.prompt,
      answer: {
        ...(question.answer.choices === undefined ? {} : { choices: [...question.answer.choices] }),
        ...optional("text", question.answer.text),
        ...optional("skipped", question.answer.skipped),
      },
      ...optional("after", question.after),
      ...optional("relayedBy", question.relayedBy),
      answeredAt: question.answeredAt,
    })),
    closed: (chat?.closed ?? []).map((question) => ({
      id: question.id,
      text: question.prompt,
      ...optional("after", question.after),
      closedAt: question.closedAt,
    })),
    ...(target.kind === "task" ? { task: taskSummary(target.found.tasks, target.found.task, options.bots, options.models) } : {}),
    lastEventId: String(lastEventId),
  };
}

// --- handlers ------------------------------------------------------------

export function scheduledJson(view: ScheduledView): Json {
  const { start, rule, ...rest } = view;
  return {
    ...(rest as unknown as Record<string, Json>),
    // Only a calendar rule has words here; an app words the others from `start`.
    ...(start.kind === "calendar" ? { rule } : {}),
    start: startJson(start),
  };
}

/** A start rule as the interface names it: its kind and the fields of it. */
function startJson(start: TaskStart): Json {
  if (start.kind === "at") return { kind: "at", at: start.at };
  if (start.kind === "calendar") {
    return { kind: "calendar", days: [...start.days], time: start.time, ...optional("zone", start.zone) };
  }
  return { kind: "repeat", everyMs: start.everyMs, ...optional("from", start.from) };
}

/** Runs a change on a scheduled task and answers with it as it stands. */
function scheduleAction(options: ResourcesOptions, id: string, change: (tasks: Tasks, id: string) => unknown): Json {
  const found = taskNamed(options, id);
  change(found.tasks, found.task.id);
  // A task that starts once, let go on after its time, starts at once.
  startDue(options, found);
  const all = found.tasks.view().runsOf(found.task.id);
  const task = found.tasks.get(found.task.id);
  const view = task === undefined ? undefined : scheduledView(task, all, (item) => found.tasks.modelOf(item), (item, model) => {
    const agent = found.tasks.agentOf(item) ?? (item.owner.type === "bot" ? options.bots?.find(item.owner.id)?.agent : undefined);
    return catalogModelName(options.models, agent, model);
  });
  if (view === undefined) throw new HttpRefusal(409, `task "${id}" is not a scheduled task`);
  return scheduledJson(view);
}

/** One page of the runs a scheduled task opened, newest first. */
function listScheduledRuns(input: HandlerInput, options: ResourcesOptions): Json {
  const found = taskNamed(options, param(input, "task"));
  if (found.task.rules.start === undefined || found.task.seriesId !== undefined) {
    throw new HttpRefusal(409, `task "${found.task.id}" is not a scheduled task`);
  }
  const given = input.query.get("limit");
  const limit = given === null ? undefined : Number(given);
  if (limit !== undefined && !Number.isInteger(limit)) throw new HttpRefusal(400, "limit must be a whole number", "limit");
  const after = input.query.get("after") ?? undefined;
  try {
    const page = scheduledRuns(found.task, found.tasks.view().runsOf(found.task.id), { after, limit });
    return { runs: page.runs.map((run) => ({ ...run })), ...optional("next", page.next) };
  } catch (error) {
    if (error instanceof RangeError) throw new HttpRefusal(400, error.message, "after");
    throw error;
  }
}

// --- the wiki (reading only) ---------------------------------------------

function knowledgeOf(options: ResourcesOptions): KnowledgeBase {
  if (options.home === undefined) throw new HttpRefusal(409, "this server has no wiki");
  return readKnowledgeBase(options.home);
}

function searchOf(options: ResourcesOptions): OwnSearch {
  if (options.ownSearch === undefined) throw new HttpRefusal(409, "this server does not search the wiki");
  return options.ownSearch;
}

/** One note of the knowledge base with its links and the notes that link to it. */
async function readWikiNoteJson(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const path = input.query.get("path") ?? "";
  let note;
  try {
    note = readWikiNote(knowledgeOf(options), path);
  } catch (error) {
    if (error instanceof WikiPathError) throw new HttpRefusal(error.kind === "missing" ? 404 : 400, error.message, "path");
    throw error;
  }
  const found = options.ownSearch === undefined ? { links: [], backlinks: [] } : await options.ownSearch.wikiLinks(path);
  return {
    path: note.path,
    name: note.name,
    title: note.title,
    tags: [...note.tags],
    text: note.text,
    links: found.links.map((link) => ({
      target: link.target,
      ...optional("heading", link.heading),
      kind: link.kind,
      ...optional("path", link.toPath),
    })),
    linkedFrom: found.backlinks.map((back) => ({ path: back.path, name: noteName(back.path), title: back.title, excerpt: back.excerpt })),
  };
}

/** The notes whose text matches, from the bots' search index. */
async function searchWikiJson(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const text = (input.query.get("q") ?? "").trim();
  if (text.length === 0) throw new HttpRefusal(400, "search needs some text", "q");
  const given = input.query.get("limit");
  const limit = given === null ? undefined : Number(given);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new HttpRefusal(400, "limit must be a whole number above zero", "limit");
  knowledgeOf(options);
  const hits = await searchOf(options).findInWiki(text, limit);
  return {
    notes: hits.flatMap((hit) =>
      hit.path === undefined ? [] : [{ path: hit.path, name: noteName(hit.path), title: hit.title, snippet: hit.snippet }],
    ),
  };
}

function afterAction(options: ResourcesOptions, found: FoundTask): Json {
  if (found.project !== undefined) startWaiting(options, found.project);
  const task = found.tasks.get(found.task.id) ?? found.task;
  return taskSummary(found.tasks, task, options.bots, options.models);
}

/** The agent a project's chat runs: the first of its default queue, on that queue's model for it. */
function projectChatAgent(options: ResourcesOptions, project: ServedProject): { agent: string; model?: string } {
  const settings = project.projects.settings();
  const entry = settings.queues[settings.defaultQueue]?.agents[0];
  if (entry === undefined) throw new HttpRefusal(409, `project "${project.id}" names no agent in its default queue`);
  const agent = typeof entry === "string" ? entry : entry.agent;
  // The queue's own model for the agent, else the model its settings name.
  const model = (typeof entry === "string" ? undefined : entry.models?.[0]) ?? agentSettingsFor(options.agents, agent).model;
  return { agent, ...(model === undefined ? {} : { model }) };
}

/** Opens a project's or a bot's chat on its first message; a bot's chat is brought in line with its settings at each one. */
async function ensureOwnChat(options: ResourcesOptions, id: string, target: ChatTarget): Promise<void> {
  if (target.kind === "bot") {
    await syncBotChat(options.chats, target.bot, id, options.home, options.bots?.list() ?? []);
    return;
  }
  const chat = await options.chats.get(id);
  if (chat !== undefined) {
    if (target.kind !== "project") return;
    // A chat opened before the home's files were protected takes the rule at its next message, as it is.
    const access = withHomeFilesProtected(chat.access, options.home);
    if (JSON.stringify(access) !== JSON.stringify(chat.access)) {
      options.chats.configure(id, { agent: chat.agent, folder: chat.folder, access, ...(chat.model === undefined ? {} : { model: chat.model }) });
    }
    return;
  }
  if (target.kind === "project") {
    options.chats.open({
      id,
      folder: target.project.projects.projectPath,
      access: withHomeFilesProtected(defaultAccess(), options.home),
      ...projectChatAgent(options, target.project),
    });
  }
}

async function sendMessage(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const id = param(input, "chat");
  const given = body(input);
  const text = typeof given.text === "string" ? given.text : "";
  const uploads = list(given.uploads) ?? [];
  const target = chatTarget(options, id);
  if (target.kind === "task") {
    if (uploads.length > 0) throw new HttpRefusal(409, "a reply to a task takes no files");
    if (text.trim().length === 0) throw new HttpRefusal(400, 'the body needs "text"', "text");
    const { task, tasks, project } = target.found;
    const { task: after } = await replyToTask(tasks, options.chats, task.id, text);
    if (project !== undefined) startWaiting(options, project);
    // Stored; whether a running agent takes it is not known yet.
    return { chat: after.id, delivered: false, task: taskSummary(tasks, tasks.get(after.id) ?? after, options.bots, options.models) };
  }
  await ensureOwnChat(options, id, target);
  return postToChat(options, id, { text, uploads });
}

/** Posts a message to a chat that is open and starts the reply; one sent while a reply runs waits for it to end, with its files. */
async function postToChat(options: ResourcesOptions, id: string, given: Parameters<Chats["post"]>[1]): Promise<Json> {
  const waiting = await refusingMissingAgent(() => options.chats.enqueue(id, given));
  if (waiting !== undefined) return { chat: id, delivered: false, waiting: messageJson(waiting) };
  const message = await refusingMissingAgent(() => options.chats.post(id, given));
  void options.chats.run(id).catch((error: unknown) => {
    options.log(`the reply in chat ${id} failed: ${messageOf(error)}`);
  });
  return { chat: id, delivered: false, message: messageJson(message) };
}

/** Save memory: the person's message that gives a bot one turn to save what it should keep (ADR 0002 D12). */
async function saveMemory(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const id = param(input, "chat");
  const target = chatTarget(options, id);
  if (target.kind !== "bot") throw new HttpRefusal(409, SAVE_MEMORY_REFUSED);
  await ensureOwnChat(options, id, target);
  return postToChat(options, id, { text: SAVE_MEMORY_TEXT, saveMemory: true });
}

/** The refusal of Save memory in a chat that is not a bot's, in the words of ADR 0002 D2; the apps show it in their language. */
export const SAVE_MEMORY_REFUSED = "Only a bot's chat has a memory to save.";

/** The person's message that saves memory, in the words of the button (ADR 0002 D2). */
export const SAVE_MEMORY_TEXT = "Save memory";

/** The chat of a bot or a project, opened; a task's chat is refused with the words of `why`. */
async function ownChat(input: HandlerInput, options: ResourcesOptions, why: string): Promise<string> {
  const id = param(input, "chat");
  const target = chatTarget(options, id);
  if (target.kind === "task") throw new HttpRefusal(409, why);
  await ensureOwnChat(options, id, target);
  return id;
}

/** An agent this server runs and this computer has. */
function agentHere(options: ResourcesOptions, agent: string): boolean {
  return options.agentNames.includes(agent) && (options.installed?.(agent) ?? true);
}

/** The words every client turns into "<agent> is not installed on this computer". */
function missingAgent(agent: string): HttpRefusal {
  return new HttpRefusal(409, `this server does not run an agent named "${agent}"`, "agent");
}

/** The levels of a bot that an agent can carry. */
function levelsOf(agent: string): readonly AccessLevel[] {
  return agentCapabilities(agent).access.filter(isBotAccess);
}

/**
 * What a chat of a bot runs with: each value in force and whether it is the bot's own. A chat on another agent than
 * the bot's has that agent's model and effort, not the bot's, and may choose an agent only at the bot's access level.
 */
function chatSettingsJson(options: ResourcesOptions, bot: Bot, chosen: ChatChoice): Json {
  const agent = chosen.agent ?? bot.agent;
  const botModel = agent === bot.agent ? bot.model : undefined;
  const botEffort = agent === bot.agent ? bot.effort : undefined;
  const choices = agentChoices(agent, options.agents, botModel, options.models);
  const model = botModel ?? agentSettingsFor(options.agents, agent).model;
  const value = (chose: string | undefined, own: string | undefined, displayName?: string): Json => ({
    ...optional("value", chose ?? own),
    ...optional("displayName", displayName),
    isDefault: chose === undefined,
  });
  const agents = options.agentNames
    .filter((name) => agentHere(options, name))
    .map((name) => ({ name, access: [...levelsOf(name)], choosable: levelsOf(name).includes(botAccess(bot)) }));
  return {
    agent: value(chosen.agent, bot.agent),
    model: value(chosen.model, model, catalogModelName(options.models, agent, chosen.model ?? model)),
    effort: value(chosen.effort, botEffort),
    access: value(chosen.access, botAccess(bot)),
    options: {
      agents,
      botAccess: botAccess(bot),
      models: [...choices.models],
      modelOptions: choices.modelOptions.map((model) => ({ value: model.value, ...(model.displayName === undefined ? {} : { displayName: model.displayName }) })),
      typed: choices.typed,
      efforts: [...choices.efforts],
      access: [...choices.access],
    },
  };
}

/** Refuses a value the chat's agent, as it would be after the change, cannot carry, with the reason; nothing is changed by it. */
function checkChoice(options: ResourcesOptions, bot: Bot, given: Json, now: ChatChoice): void {
  const picked = given.agent;
  const agent = typeof picked === "string" ? picked : picked === null ? bot.agent : (now.agent ?? bot.agent);
  if (typeof picked === "string") {
    if (!agentHere(options, picked)) throw missingAgent(picked);
    // Choosing an agent never gives the chat more access than the bot has.
    if (!levelsOf(picked).includes(botAccess(bot))) {
      throw new HttpRefusal(409, `${picked} cannot carry the access "${botAccess(bot)}": it carries ${levelsOf(picked).join(", ")}`, "agent");
    }
  }
  const choices = agentChoices(agent, options.agents, agent === bot.agent ? bot.model : undefined, options.models);
  const model = given.model;
  if (typeof model === "string" && !choices.typed && !choices.models.includes(model)) {
    throw new HttpRefusal(
      409,
      choices.models.length === 0
        ? `${agent} has no model to choose from`
        : `"${model}" is not a model of ${agent}: it has ${choices.models.join(", ")}`,
      "model",
    );
  }
  const effort = given.effort;
  if (typeof effort === "string" && !choices.efforts.includes(effort)) {
    throw new HttpRefusal(
      409,
      choices.efforts.length === 0
        ? `${agent} takes no effort`
        : `"${effort}" is not an effort of ${agent}: it takes ${choices.efforts.join(", ")}`,
      "effort",
    );
  }
  const access = given.access;
  if (typeof access === "string" && !choices.access.some((level) => level === access)) {
    throw new HttpRefusal(409, `${agent} cannot carry the access "${access}": it carries ${choices.access.join(", ")}`, "access");
  }
}

/** The chats' refusal of a message for a chosen agent that is gone, in the words of the settings' own. */
async function refusingMissingAgent<T>(act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (error) {
    if (error instanceof MissingAgentError) throw missingAgent(error.agent);
    throw error;
  }
}

function botOfOwnChat(input: HandlerInput, options: ResourcesOptions, why: string): { readonly id: string; readonly bot: Bot; readonly target: ChatTarget } {
  const id = param(input, "chat");
  const target = chatTarget(options, id);
  if (target.kind !== "bot") throw new HttpRefusal(409, why);
  return { id, bot: target.bot, target };
}

/** The values a person chose for a bot's chat; a client's own token only, as every request here. */
async function changeChatSettings(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const { id, bot, target } = botOfOwnChat(input, options, "only the chat of a bot has these choices");
  const given = body(input);
  checkChoice(options, bot, given, (await options.chats.get(id))?.chosen ?? {});
  const pick = (key: string): string | null | undefined =>
    given[key] === null ? null : typeof given[key] === "string" ? given[key] : undefined;
  const access = pick("access");
  await ensureOwnChat(options, id, target);
  const chosen = options.chats.choose(id, {
    agent: pick("agent"),
    model: pick("model"),
    effort: pick("effort"),
    ...(access === null || isBotAccess(access) ? { access } : {}),
  });
  return chatSettingsJson(options, bot, chosen);
}

/** What the sessions of a bot's chat are given besides the agent: its skills and its tool servers, read at each request. */
async function readChatTools(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const { id, bot } = botOfOwnChat(input, options, "only the chat of a bot has skills and tool servers");
  const agent = (await options.chats.get(id))?.chosen?.agent ?? bot.agent;
  const servers = MCP_AGENTS.includes(agent) ? (bot.mcpServers ?? []) : [];
  return {
    skills: botSkillList({ ...bot, agent }).map((skill) => ({ name: skill.name, ...optional("description", skill.description) })),
    // Names and states only: a command line may hold a secret.
    toolServers: servers.map((server) => ({ name: server.name, state: mcpServerState(options.store, bot.id, server) })),
  };
}

async function stopChat(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const id = param(input, "chat");
  const target = chatTarget(options, id);
  if (target.kind === "task") throw new HttpRefusal(409, "a task is ended by closing it");
  // A chat not begun yet runs nothing.
  if ((await options.chats.get(id)) === undefined) return { chat: id, stopped: false };
  const stopped = await options.chats.running(id);
  await options.chats.stop(id);
  return { chat: id, stopped };
}

/** The refusal of a waiting message's change, withdrawal or sending, in words of the person. */
function waitingRefusal(id: string, message: string, why: Exclude<WaitingRefusal, "refused">): HttpRefusal {
  if (why === "unknown") return new HttpRefusal(404, `there is no message "${message}" to change in chat "${id}"`);
  if (why === "sent") return new HttpRefusal(409, "the message was sent already");
  if (why === "withdrawn") return new HttpRefusal(409, "the message was withdrawn already");
  return new HttpRefusal(409, "the message is being sent now");
}

async function waitingAction(
  input: HandlerInput,
  options: ResourcesOptions,
  act: (id: string, message: string) => Promise<WaitingOutcome>,
): Promise<{ readonly id: string; readonly outcome: WaitingOutcome }> {
  const id = await ownChat(input, options, "a task's chat has no waiting messages");
  const message = param(input, "message");
  const outcome = await act(id, message);
  if (!outcome.ok && outcome.why !== "refused") throw waitingRefusal(id, message, outcome.why);
  return { id, outcome };
}

function waitingMessageJson(outcome: WaitingOutcome): Json {
  return outcome.ok ? messageJson(outcome.message) : {};
}

function uploadJson(upload: ChatUpload): Json {
  return { id: upload.id, name: upload.name, type: upload.type, size: upload.size, picture: upload.picture };
}

async function uploadFile(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  // The chat, the name and the room are judged before the body is read.
  const id = await ownChat(input, options, "a task's chat takes no files");
  const name = input.query.get("name") ?? "";
  const length = input.request.headers.get("content-length");
  const declared = length !== null && /^\d+$/.test(length) ? Number(length) : undefined;
  const claim = await options.chats.beginUpload(id, declared);
  try {
    const bytes = await readBytes(input.request, claim.limit, "the file is larger than its place", {
      clock: options.clock ?? systemClock,
      ms: UPLOAD_STALL_MS,
    });
    return uploadJson(await claim.store(name, bytes));
  } finally {
    // One place gives the room back, whatever ended the upload.
    claim.release();
  }
}

async function changeWaiting(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const text = body(input).text;
  if (typeof text !== "string") throw new HttpRefusal(400, 'the body needs "text"', "text");
  const { outcome } = await waitingAction(input, options, (id, message) => options.chats.changeWaiting(id, message, text));
  return waitingMessageJson(outcome);
}

async function withdrawWaiting(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const { outcome } = await waitingAction(input, options, (id, message) => options.chats.withdrawWaiting(id, message));
  return waitingMessageJson(outcome);
}

async function sendWaiting(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const message = param(input, "message");
  const { id, outcome } = await waitingAction(input, options, (chat, found) => refusingMissingAgent(() => options.chats.sendWaitingNow(chat, found)));
  if (outcome.ok) return { chat: id, sent: true, message: messageJson(outcome.message) };
  // The agent could not take it: it still waits, and the answer says so.
  const kept = (await options.chats.waiting(id)).find((item) => item.id === message);
  if (kept === undefined) throw waitingRefusal(id, message, "unknown");
  return { chat: id, sent: false, message: messageJson(kept) };
}

async function removeUpload(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const id = await ownChat(input, options, "a task's chat takes no files");
  const upload = param(input, "upload");
  const removed = await options.chats.removeUpload(id, upload);
  if (removed === undefined) throw new HttpRefusal(404, `there is no file "${upload}" waiting in chat "${id}"`);
  return uploadJson(removed);
}

/** A file a message carries, served as a download of no known type: a browser never runs it. */
async function readMessageFile(input: HandlerInput, options: ResourcesOptions): Promise<Response> {
  const id = param(input, "chat");
  chatTarget(options, id);
  const message = param(input, "message");
  const place = param(input, "file");
  const index = /^\d{1,6}$/.test(place) ? Number(place) : -1;
  const file = await options.chats.readAttachment(id, message, index);
  if (file === undefined) throw new HttpRefusal(404, `there is no file ${place} in message "${message}" of chat "${id}"`);
  const stored = Bun.file(file.path);
  if (!(await stored.exists())) throw new HttpRefusal(404, "the file is no longer kept");
  const plain = file.name.replace(/[^\x20-\x7e]/g, "_");
  return new Response(stored, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "cache-control": "no-store",
    },
  });
}

async function answerQuestion(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const id = param(input, "chat");
  const questionId = param(input, "question");
  chatTarget(options, id);
  const chat = await options.chats.get(id);
  const question = chat?.pending.find((item) => item.id === questionId);
  if (question === undefined) throw new HttpRefusal(404, `there is no open question "${questionId}" in chat "${id}"`);
  const answer = refusedAs(() => answerFor(question, body(input)), [ToolRefused], refusedWith(400));
  // The person's own answer: nobody relayed it.
  if (!(await options.chats.answerQuestion(id, questionId, answer))) {
    throw new HttpRefusal(409, `the question "${questionId}" is no longer open`);
  }
  return { chat: id, question: questionId };
}

async function readInbox(_input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  // The key orders items of the same time: the task or chat, then the question.
  const items: { time: number; key: string; item: Json }[] = [];
  const open = await options.chats.openQuestions();
  const models = readOnce(options.models);
  // The inbox shows nothing of a task that is queued or ended.
  for (const { task, tasks } of allTasks(options, ["pending", "working"])) {
    if (task.state === "pending") {
      items.push({ time: task.updatedAt, key: task.id, item: { kind: "task", task: taskSummary(tasks, task, options.bots, models) } });
    } else if (task.state === "working") {
      for (const question of open.get(task.id) ?? []) {
        items.push({
          time: question.askedAt,
          key: `${task.id}\u0000${question.id}`,
          item: { kind: "question", chat: task.id, question: questionJson(question), task: taskSummary(tasks, task, options.bots, models) },
        });
      }
    }
  }
  for (const id of ownChatIds(options, open.keys())) {
    for (const question of open.get(id) ?? []) {
      items.push({
        time: question.askedAt,
        key: `${id}\u0000${question.id}`,
        item: { kind: "question", chat: id, question: questionJson(question) },
      });
    }
  }
  const login = tailnetLoginItem(options.store);
  if (login !== undefined) {
    items.push({
      time: login.checkedAt,
      key: "\u0000login",
      item: { kind: "login", prompt: login.prompt, url: login.url },
    });
  }
  items.sort((left, right) => byTimeThenKey(left.time, left.key, right.time, right.key));
  return { items: items.map(({ item }) => item) };
}

function readTask(input: HandlerInput, options: ResourcesOptions): Json {
  const { task, tasks, project } = taskNamed(options, param(input, "task"));
  const check = project === undefined ? undefined : latestCheck(options.store, project.projects.projectPath, task.id);
  const review = reviewView(tasks, task);
  const asked = project === undefined ? undefined : approvalAsked(project.projects, options.store, task);
  return {
    ...taskSummary(tasks, task, options.bots, options.models),
    ...optional("chain", taskChainView(task)),
    ...optional(
      "links",
      taskLinksView(
        task,
        (id) => tasks.get(id)?.findings,
        undefined,
        asked,
      ),
    ),
    ...optional("asks", asked),
    ...(execRuns(task) ? { mayAccept: true } : {}),
    after: [...task.rules.after],
    checks: [...task.rules.checks],
    doneBy: task.rules.doneBy,
    openerMayAccept: task.rules.openerAuthorised,
    // The first message is shown as its opener wrote it; the brief added to it is named apart.
    instructions: task.messages
      .map((message, index) => ({ message, text: index === 0 ? (task.openerText ?? message.text) : message.text }))
      .filter(({ message }) => message.note !== true)
      .map(({ text }) => text),
    instructionMessages: task.messages
      .filter((message) => message.note !== true)
      .map((message) => ({
        from: "person",
        text: message.text,
        ...optional("added", message.added),
        ...(message.sender === undefined ? {} : { sender: message.sender.type === "session" ? { type: "session", id: message.sender.id } : { type: message.sender.type } }),
        time: message.time,
      })),
    ...optional("brief", task.brief),
    reports: (task.reports ?? []).map((report) => ({ text: report.text, silent: report.silent, time: report.time })),
    ...optional("result", task.result),
    ...(check === undefined
      ? {}
      : {
          check: {
            passed: check.record.passed,
            current: check.record.revision === task.head,
            ...optional("commit", check.record.commit),
            ...optional("reason", check.record.reason),
            ...optional("logTail", check.logTail),
          },
        }),
    ...(review === undefined ? {} : { review }),
  };
}

function linkNamed(task: Task, number: string): TaskLink {
  const link = taskLinks(task).find((item) => String(item.number) === number);
  if (link === undefined) throw new HttpRefusal(404, `there is no link "${number}" in task "${task.id}"`);
  return link;
}

function readLinkFiles(input: HandlerInput, options: ResourcesOptions): Json {
  const { task, project } = taskNamed(options, param(input, "task"));
  const link = linkNamed(task, param(input, "link"));
  if (project === undefined) return { files: [] };
  const { commit, files } = linkFiles(project.projects.projectPath, project.projects.settings(), task, link);
  return { ...optional("commit", commit), files: [...files] };
}

/** One file of a chain's own branch; the rules of what is served are `taskFile`'s. */
function readTaskFile(input: HandlerInput, options: ResourcesOptions): Json {
  const { task, project } = taskNamed(options, param(input, "task"));
  const commit = input.query.get("commit") ?? "";
  const path = input.query.get("path") ?? "";
  if (project === undefined) {
    throw new HttpRefusal(404, `task "${task.id}" has no chain`);
  }
  const file = taskFile(project.projects.projectPath, task, commit, path);
  switch (file.kind) {
    case "file":
      return { path, commit, data: Buffer.from(file.data).toString("base64") };
    case "path":
      throw new HttpRefusal(400, "the path must name a file inside the project");
    case "commit":
      throw new HttpRefusal(404, `task "${task.id}" has no commit "${commit}"`);
    case "missing":
      throw new HttpRefusal(404, `there is no file "${path}" in commit ${commit.slice(0, 12)}`);
    case "large":
      throw new HttpRefusal(413, `the file "${path}" is larger than ${MAX_TASK_FILE_BYTES / 1024 / 1024} MiB`);
  }
}

function readLinkOutput(input: HandlerInput, options: ResourcesOptions): Json {
  const { task, project } = taskNamed(options, param(input, "task"));
  const link = linkNamed(task, param(input, "link"));
  return {
    number: link.number,
    kind: link.kind,
    state: link.state,
    ...optional("output", project?.projects.linkOutput(task, link)),
  };
}

function listTasks(input: HandlerInput, options: ResourcesOptions): Json {
  const project = input.query.get("project");
  const bot = input.query.get("bot");
  const states = input.query.getAll("state");
  if (project !== null) projectNamed(options, project);
  if (bot !== null) botNamed(options, bot);
  const models = readOnce(options.models);
  return {
    tasks: allTasks(options, states)
      .filter(({ task }) => project === null || (task.owner.type === "project" && task.owner.id === project))
      .filter(({ task }) => bot === null || (task.owner.type === "bot" && task.owner.id === bot))
      .map(({ task, tasks }) => taskSummary(tasks, task, options.bots, models)),
  };
}

async function openTask(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const project = projectNamed(options, param(input, "project"));
  const given = body(input);
  const { start, named } = openAsk(given);
  // The project's chat is the task's opener, so it exists, before the task, for what the task tells its opener.
  const chat = projectChatId(project.id);
  await ensureOwnChat(options, chat, { kind: "project", project });
  const task = project.projects.openTask(
    {
      owner: { type: "project", id: project.id },
      // A person opens a task from the project's page, so the project's chat is its opener.
      opener: { type: "chat", id: chat },
      title: String(given.title),
      message: String(given.text),
      ...named,
    },
    // The person asked for it, so a repeating task needs no confirming.
    start === undefined ? {} : { confirmed: true },
  );
  return afterAction(options, { task, tasks: project.projects.tasks, project });
}

async function readChat(input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const id = param(input, "chat");
  const target = chatTarget(options, id);
  // Taken before the read, so following from it misses nothing.
  const last = options.store.lastSeq();
  return chatJson(options, id, target, await options.chats.get(id), last);
}

// `sessions` limits nothing. The answer keeps the old default so that a client built when it was required still
// reads it; it can go once no such client is in use.
const UNUSED_AGENT_SESSIONS = 1;

function readAgentSettings(_input: HandlerInput, options: ResourcesOptions): Json {
  const queues = options.projects.flatMap((project) =>
    Object.values(project.projects.settings().queues),
  );
  const git = options.agentStatus?.readGit();
  return {
    agents: options.agentNames.map((name) => {
      const settings = agentSettingsFor(options.agents, name);
      const status = options.agentStatus?.read(name, settings.model);
      return {
        name,
        sessions: UNUSED_AGENT_SESSIONS,
        wallTimeSecs: settings.wallTimeSecs,
        stallSecs: settings.stallSecs,
        ...optional("model", settings.model),
        ...optional("modelDisplayName", catalogModelName(options.models, name, settings.model)),
        usage: providersOfAgent(name, settings.model, queues),
        ...(status === undefined
          ? {}
          : {
              state: status.state,
              installed: status.installed,
              ...optional("loginCommand", status.loginCommand),
              ...optional("loginCheck", status.loginCheck),
              ...optional("installCommand", status.installCommand),
              ...optional("installUrl", status.installUrl),
            }),
      };
    }),
    ...(git === undefined
      ? {}
      : {
          git: {
            installed: git.installed,
            ...optional("installCommand", git.installCommand),
          },
        }),
  };
}

async function readAgentUsage(_input: HandlerInput, options: ResourcesOptions): Promise<Json> {
  const rows = await options.readUsage();
  const window = (item: SubscriptionUsage["windows"][number]): Json => ({
    label: item.label,
    ...optional("group", item.group),
    leftPercent: item.leftPercent,
    ...optional("resetsAt", item.resetsAt),
    ...optional("limited", item.limited),
  });
  return {
    usage: rows.map((row) => {
      const errorLine = row.error === undefined ? undefined : noteLine(row.error);
      return {
        id: row.id,
        title: row.title,
        ...optional("plan", row.plan),
        windows: row.windows.map(window),
        ...(row.tightest === undefined ? {} : { tightest: window(row.tightest) }),
        ...optional("checkedAt", row.checkedAt),
        stale: row.stale,
        ...optional("error", row.error),
        ...(errorLine === undefined || errorLine.code === "text" ? {} : { errorLine }),
      };
    }),
  };
}

/** The terminals, for a request from this machine only. */
export function terminalsFor(input: { readonly local: boolean }, options: ResourcesOptions): Terminals {
  if (!input.local) throw new HttpRefusal(403, REMOTE_REFUSAL);
  if (options.terminals === undefined) throw new HttpRefusal(404, "this server keeps no terminals");
  return options.terminals;
}

function terminalSize(input: HandlerInput): { cols: number; rows: number } {
  const given = body(input);
  return { cols: Number(given.cols), rows: Number(given.rows) };
}

/** What a settings change through the tailnet is refused with. */
export const TAILNET_CHANGE_REFUSAL = "Tailnet changes can only be made on the local network.";

function tailnetFor(options: ResourcesOptions): TailnetControl {
  if (options.tailnet === undefined) throw new Error("the tailnet node is not running");
  return options.tailnet;
}

async function readTailnetSettings(_input: HandlerInput, options: ResourcesOptions): Promise<unknown> {
  return await tailnetFor(options).status();
}

async function writeTailnetSettings(input: HandlerInput, options: ResourcesOptions): Promise<unknown> {
  if (input.viaTailnet) throw new HttpRefusal(403, TAILNET_CHANGE_REFUSAL);
  const enabled = body(input).enabled === true;
  try {
    return await tailnetFor(options).setEnabled(enabled);
  } catch (error) {
    if (error instanceof TailnetSettingsError) throw new HttpRefusal(409, error.message);
    throw error;
  }
}

async function logOutTailnet(input: HandlerInput, options: ResourcesOptions): Promise<unknown> {
  if (input.viaTailnet) throw new HttpRefusal(403, TAILNET_CHANGE_REFUSAL);
  try {
    return await tailnetFor(options).logOut();
  } catch (error) {
    throw new HttpRefusal(409, messageOf(error));
  }
}

/** The handlers by operationId; the streams (`chatEvents`, `terminalEvents`) are served by `stream.ts` and `terminals.ts`. */
export const HANDLERS: Readonly<Record<string, Handler>> = {
  listBots: (_input, options) => ({ bots: (options.bots?.list() ?? []).map((bot) => botJson(bot, options.models)) }),
  readBot: (input, options) => botJson(botNamed(options, param(input, "bot")), options.models),
  readBotOptions: (_input, options) => botOptionsOf(options),
  makeBot: async (input, options) => {
    const given = botSettingsOf(body(input));
    const made: NewBot = {
      name: String(given.name),
      agent: String(given.agent),
      ...(typeof given.model === "string" ? { model: given.model } : {}),
      ...(typeof given.effort === "string" ? { effort: given.effort } : {}),
      ...(given.folder === undefined ? {} : { folder: given.folder }),
      ...(given.access === undefined ? {} : { access: given.access }),
      ...(given.skillPaths === undefined ? {} : { skillPaths: given.skillPaths }),
      ...(given.mcpServers === undefined ? {} : { mcpServers: given.mcpServers }),
    };
    return botJson(await createBotInHome(botContext(options), made), options.models);
  },
  changeBot: async (input, options) =>
    botJson(await changeBotInHome(botContext(options), param(input, "bot"), botSettingsOf(body(input))), options.models),
  deleteBot: async (input, options) => botJson(await removeBotFromHome(botContext(options), param(input, "bot")), options.models),
  listProjects: (_input, options) => ({ projects: options.projects.map(projectJson) }),
  readProject: (input, options) => projectJson(projectNamed(options, param(input, "project"))),
  readDoctor: async (_input, options) => {
    if (options.doctor === undefined) throw new HttpRefusal(503, "this server cannot check itself");
    return await options.doctor();
  },
  listQueues: (input, options) => {
    const only = input.query.get("project");
    const served = only === null ? options.projects : [projectNamed(options, only)];
    return queueStatus({
      served,
      store: options.store,
      agentNames: options.agentNames,
      ...(options.workerNodes === undefined ? {} : { workerNodes: options.workerNodes }),
    });
  },
  openTask,
  listTasks,
  readTask,
  readLinkOutput,
  readLinkFiles,
  readTaskFile,
  doneTask: (input, options) => {
    const found = taskNamed(options, param(input, "task"));
    const pastFailedChecks = body(input).pastFailedChecks === true;
    const pastReviewFindings = body(input).pastReviewFindings === true;
    if (found.project === undefined) {
      found.tasks.accept(found.task.id, "person", { pastFailedChecks, pastReviewFindings });
    } else {
      acceptProjectTask(found.tasks, found.project.projects.projectPath, found.task.id, "person", {
        pastFailedChecks,
        pastReviewFindings,
      });
    }
    return afterAction(options, found);
  },
  closeTask: (input, options) => {
    const found = taskNamed(options, param(input, "task"));
    found.tasks.close(found.task.id);
    return afterAction(options, found);
  },
  listScheduledRuns,
  listWikiNotes: (_input, options) => ({ notes: wikiNotes(knowledgeOf(options)).map((entry) => ({ ...entry })) }),
  readWikiNote: readWikiNoteJson,
  findWikiNotes: (input, options) => ({
    notes: findWikiNotes(knowledgeOf(options), input.query.get("q") ?? "").map((note) => ({ path: note.path, name: note.name, marks: [...note.marks] })),
  }),
  searchWiki: searchWikiJson,
  listScheduled: (_input, options) => {
    const found = scheduledTasks(options);
    const owners = new Map(found.map((item) => [item.task.id, item.tasks]));
    const modelOf = (task: Task): string | undefined => owners.get(task.id)?.modelOf(task);
    const agentOf = (task: Task): string | undefined =>
      owners.get(task.id)?.agentOf(task) ?? (task.owner.type === "bot" ? options.bots?.find(task.owner.id)?.agent : undefined);
    const models = readOnce(options.models);
    const modelDisplayNameOf = (task: Task, model: string | undefined): string | undefined =>
      catalogModelName(models, agentOf(task), model);
    const runsOf = (series: string): readonly Task[] => owners.get(series)?.view().runsOf(series) ?? [];
    return { scheduled: listScheduled(found.map(({ task }) => task), modelOf, modelDisplayNameOf, runsOf).map(scheduledJson) };
  },
  pauseTask: (input, options) => scheduleAction(options, param(input, "task"), (tasks, id) => tasks.pause(id)),
  resumeTask: (input, options) => scheduleAction(options, param(input, "task"), (tasks, id) => tasks.resume(id)),
  runNowTask: (input, options) => scheduleAction(options, param(input, "task"), (tasks, id) => tasks.runNow(id)),
  changeSchedule: (input, options) => {
    const start = readStart(body(input).start);
    return scheduleAction(options, param(input, "task"), (tasks, id) => tasks.reschedule(id, start));
  },
  moveTaskToFront: (input, options) => {
    const found = taskNamed(options, param(input, "task"));
    found.tasks.moveToFront(found.task.id);
    return afterAction(options, found);
  },
  runChecksAgain: (input, options) => {
    const found = taskNamed(options, param(input, "task"));
    found.tasks.recheck(found.task.id);
    return afterAction(options, found);
  },
  listMemoryBackups: (input, options) => {
    const bot = botNamed(options, param(input, "bot"));
    const found = refusedAs(() => memoryBackupsOf(memoryHome(options), bot, input.query.get("path") ?? ""), [BotError], refusedWith(409));
    return {
      path: found.path,
      version: found.version,
      backups: found.backups.map((backup) => ({ id: backup.id, at: backup.at, bytes: backup.bytes, hash: backup.hash })),
    };
  },
  restoreMemoryBackup: (input, options) => {
    const bot = botNamed(options, param(input, "bot"));
    const given = body(input);
    const restored = refusedAs(
      () =>
        restoreMemoryBackup(memoryHome(options), bot, String(given.path), String(given.backup), {
          version: String(given.version),
          log: options.log,
          ...(options.now === undefined ? {} : { clock: options.now }),
        }),
      [BotError],
      refusedWith(409),
    );
    if (restored.written) options.memoryWritten?.(bot.id, [restored.path]);
    return { path: restored.path, version: restored.version, ...optional("backup", restored.backup?.id) };
  },
  startReview: (input, options) => {
    const bot = botNamed(options, param(input, "bot"));
    const reviews = options.reviews;
    if (reviews === undefined) throw new HttpRefusal(409, "Bots cannot reflect on this server.");
    const run = reviews.start(bot.id, "person");
    void run?.catch((error: unknown) => options.log(`bot ${bot.id}: its review failed: ${messageOf(error)}`));
    return { started: run !== undefined };
  },
  startDreaming: (input, options) => {
    const bot = botNamed(options, param(input, "bot"));
    if (options.dreaming === undefined) throw new HttpRefusal(409, "this server has no Dreaming");
    const dreaming = options.dreaming;
    return { started: refusedAs(() => dreaming.request(bot.id), [DreamingRefused], refusedWith(409)) };
  },
  listTopics: (input, options) => listTopics(options, botNamed(options, param(input, "bot"))),
  readBotPage: (input, options) => readBotPage(options, botNamed(options, param(input, "bot"))),
  makeTopic: (input, options) => makeTopic(options, botNamed(options, param(input, "bot")), body(input).title),
  renameTopic: (input, options) => renameTopic(options, param(input, "chat"), body(input).title),
  closeTopic: (input, options) => closeTopic(options, param(input, "chat"), true),
  openTopic: (input, options) => closeTopic(options, param(input, "chat"), false),
  readChat,
  sendMessage,
  saveMemory,
  stopChat,
  changeChatSettings,
  readChatTools,
  changeWaiting,
  withdrawWaiting,
  sendWaiting,
  uploadFile,
  removeUpload,
  readMessageFile,
  answerQuestion,
  readInbox,
  readAgentSettings,
  readAgentUsage,
  readTailnetSettings,
  writeTailnetSettings,
  logOutTailnet,
  listTerminals: (input, options) => ({ terminals: terminalsFor(input, options).list() }),
  startTerminal: (input, options) => {
    const terminals = terminalsFor(input, options);
    const given = body(input);
    return terminals.start(
      {
        ...terminalSize(input),
        ...(typeof given.project === "string" ? { project: given.project } : {}),
        ...(typeof given.command === "string" ? { command: given.command } : {}),
      },
      input.starter,
    );
  },
  terminalInput: (input, options) =>
    terminalsFor(input, options).input(param(input, "terminal"), String(body(input).data)),
  resizeTerminal: (input, options) => {
    const { cols, rows } = terminalSize(input);
    return terminalsFor(input, options).resize(param(input, "terminal"), cols, rows);
  },
  closeTerminal: (input, options) => terminalsFor(input, options).close(param(input, "terminal")),
  listClientTokens: (_input, options) => ({
    clients: listClientTokens(options.store).map(clientTokenJson),
  }),
  renameClientToken: (input, options) => {
    const client = param(input, "client");
    const name = String(body(input).name);
    let renamed: ClientGrant | undefined;
    try {
      renamed = renameClientToken(options.store, client, name);
    } catch (error) {
      throw new HttpRefusal(409, messageOf(error));
    }
    if (renamed === undefined) throw new HttpRefusal(404, `there is no token named "${client}"`);
    return clientTokenJson(renamed);
  },
  revokeClientToken: (input, options) => {
    const client = param(input, "client");
    const grant = listClientTokens(options.store).find((item) => item.client === client);
    if (grant === undefined) throw new HttpRefusal(404, `there is no token named "${client}"`);
    revokeClientToken(options.store, client);
    return clientTokenJson(grant);
  },
  listSessionTokens: (_input, options) => ({
    // A bot's token is listed like a task's and a project chat's: its name is its session, `bot:<id>`.
    sessions: listSessionTokens(options.store).map(sessionTokenJson),
  }),
  revokeSessionToken: (input, options) => {
    const session = param(input, "session");
    const grant = listSessionTokens(options.store).find((item) => item.session === session);
    if (grant === undefined) throw new HttpRefusal(404, `there is no token named "${session}"`);
    revokeSessionToken(options.store, session);
    return sessionTokenJson(grant);
  },
  listWorkerNodes: (_input, options) => ({ nodes: workerNodesOf(options.store, options.workerNodes).map(workerNodeJson) }),
  removeWorkerNode: (input, options) => {
    const node = param(input, "node");
    const found = workerNodesOf(options.store, options.workerNodes).find((item) => item.node === node);
    if (found === undefined || removeNodeKey(options.store, node) === undefined) {
      throw new HttpRefusal(404, `there is no worker node named "${node}"`);
    }
    return workerNodeJson({ ...found, online: false, ready: false });
  },
};

/** Resolves a chat id to what it belongs to, for the stream; throws a 404 refusal for no chat. */
export function chatOwner(options: ResourcesOptions, id: string): { readonly task?: FoundTask } {
  const target = chatTarget(options, id);
  return target.kind === "task" ? { task: target.found } : {};
}

export type { FoundTask };
