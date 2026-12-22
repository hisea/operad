/**
 * Runs started tasks (ADR 0002 D3, D5, D6, D9): the worktree, the prepare
 * commands, the agent session in the task's chat, the checks and the merge.
 * Each working task has one driver that reads the task and does its current
 * step. Everything a driver needs is stored, so after a restart the drivers of
 * the working tasks just start again.
 */

import { TASK_MESSAGE_OBJECT_TYPE, taskMessageId } from "../store/schema.ts";
import { basename } from "node:path";
import { CHAT_OBJECT_TYPE } from "../chats/types.ts";
import type { SecretMask } from "../chats/secret-mask.ts";
import {
  AgentLimiter,
  AgentSessions,
  agentCapabilities,
  agentSettingsFor,
  agentsSettingsPath,
  defaultAgentNames,
  readAgentsSettings,
  sessionIsOn,
  withDefaultAccess,
  type AccessProfile,
  type AgentAdapter,
  type AgentNode,
  type AgentsSettings,
} from "../agents/index.ts";
import {
  botAccessProfile,
  withHomeFilesProtected,
  botChatInput,
  botSessionSettings,
  botOfChat,
  botSkills,
  botsSettingsPath,
  botsSignature,
  findBot,
  listBots,
  readHomeBots,
  removeBot,
  saveBot,
  keepMemorySafe,
  botOfReviewChat,
  sessionMemoryPrefix,
  memoryAfterCompaction,
  MEMORY_COMPACT_AT,
  MEMORY_SAVE_PROMPT,
  knowledgeBasePrompt,
  MANUAL_PROMPT,
  readKnowledgeBase,
  readMemoryCaps,
  type SnapshotOptions,
  takeBotOut,
  type Bot,
  type BotEffects,
  type Bots,
} from "../bots/index.ts";
import { openChats } from "../chats/chats.ts";
import { unansweredMessages } from "../chats/persistence.ts";
import type { ChatMcp, ChatMemoryKeeping, ChatMessage, ChatSessionTools, Chats } from "../chats/types.ts";
import { systemClock, type Clock } from "../platform/process-group.ts";
import { isRecord, messageOf } from "../platform/support.ts";
import { watchFile, type FileWatchOptions } from "../platform/watch.ts";
import { cleanupEndedTask, KEPT_TREE_TYPE, sweepCleanup, type RemovalResult } from "../projects/cleanup.ts";
import { git } from "../projects/git.ts";
import { ensureProjectBriefs } from "../projects/brief.ts";
import { baseRef, commitOf, headOf, isAncestor } from "../projects/git.ts";
import { resolveRemote } from "../projects/worktree.ts";
import {
  homeProjectsPath,
  servedProjectsFact,
  readHomeProjects,
  type HomeProject,
} from "../projects/home-projects.ts";
import { openProjects, type Projects } from "../projects/projects.ts";
import type { WorkerNodeHost } from "../projects/node-session.ts";
import { agentQueueNode, keepOnNodes, keptWorkRef, NODE_AGENT, nodeRunsOnlyPi, openTaskOnNode, type QueueNode } from "../projects/node-agent.ts";
import { nodeTaskKey, nodeTasksKey } from "../projects/node-session.ts";
import { workerNodeRefusal } from "../projects/worker-nodes.ts";
import { createMergeAttempts, type MergeAttempts } from "../projects/merge.ts";
import { runCheckCommands } from "../projects/commands.ts";
import { projectLogDirectory, removeBatchLogs, removeTaskLogs } from "../projects/log.ts";
import { taskRecordRefs } from "../projects/state.ts";
import { KEEP_RUNS_DAYS, RunRelations } from "./retention.ts";
import { CHECK_WAIT_TYPE } from "./check-wait.ts";
import { existsSync } from "node:fs";
import {
  acceptProjectTask,
  filesOnlyPersonAccepts,
  latestReview,
  reviewInstructionsText,
  reviewRangeText,
  sameTaskChange,
  taskChangedFiles,
  taskChangedTree,
  taskCommit,
  taskReviewRange,
} from "../projects/review.ts";
import { openReviewLink } from "../projects/review-link.ts";
import { workBranch } from "../projects/worktree.ts";
import { failedExecLink } from "./exec-link.ts";
import { filesExecMade } from "../projects/exec-record.ts";
import { commitLeftWork } from "../projects/server-commit.ts";
import { latestCheck } from "../projects/work.ts";
import type { JsonObject, Store } from "../store/index.ts";
import { parseFindingsBlock } from "./findings.ts";
import { TASK_OBJECT_TYPE } from "./persistence.ts";
import { forgetTold } from "./told.ts";
import {
  DEFAULT_COMMAND_TIMEOUT_SECS,
  projectSettingsPath,
  readProjectSettings,
  readProjectSettingsSync,
  type ProjectSettings,
  type ResolvedProjectSettings,
} from "./project-settings.ts";
import { openTasks } from "./tasks.ts";
import {
  atChainEnd,
  chainFailed,
  currentLink,
  endsByItself,
  hasReviewLink,
  linkPassed,
  linkTaskAgain,
  linkTaskMayChange,
  linkTaskText,
  returnLimit,
} from "./chain-run.ts";
import { nextLinkToRun, reviewLinkToOpen, taskLinks, waitsForReview } from "./links.ts";
import { serverCommitLink, serverCommitMessage } from "./server-commit.ts";
import type { Task, TaskAcceptActor, TaskMessage, Tasks } from "./types.ts";
import { isWaitingReason, WAITING_FOR_ACCEPTANCE } from "./waiting.ts";

/** The store object of what a task's agent was already given. */
const RUN_OBJECT_TYPE = "task-run";

/** Marks a work round whose cancelled reply came from stopping the server. */
const RUN_STOP_OBJECT_TYPE = "task-run-stop";
/** A project that has had work on a worker node: its id and folder, and the node's name. */
const NODE_PROJECT_TYPE = "worker-node-project";
const TREE_CLEANUP_TYPE = "task-tree-cleanup";
/** A removed run whose files are still to be deleted. */
const EXPIRED_TYPE = "task-expired";
/** How often old runs are looked for. */
const EXPIRY_EVERY_MS = 3_600_000;

/** How many cancelled rounds in a row are continued before a person is asked. */
const MAX_CONTINUES = 3;

/** How many passing failures in a row are tried again before a person is asked. */
const MAX_NETWORK_RETRIES = 3;

/** How long each try after a passing failure waits, growing with each try. */
const NETWORK_RETRY_WAIT_MS = [10_000, 60_000, 300_000] as const;

/** How much of the end of a check log the agent gets with a failure. */
const FAILURE_LOG_CHARS = 2000;

/** How many findings one review reply names. */
export const MAX_FINDINGS_PER_REPLY = 20;

const CONTINUE_PROMPT = "Continue the task.";
const NETWORK_CONTINUE_PROMPT =
  "The last round stopped on a network error. Go on from what is in the worktree.";
const COMMIT_LINE = "Work in this folder, and commit your changes before you finish.";
/** What an agent is told when the server commits what it leaves. */
const SERVER_COMMITS_LINE = "Work in this folder.";

export interface RunnerProject {
  readonly id: string;
  readonly path: string;
}

export interface RunnerOptions {
  readonly store: Store;
  /** The one set of secret values every chat and task of this home is masked with. */
  readonly mask?: SecretMask | undefined;
  /** The projects of the home. */
  readonly projects: readonly RunnerProject[];
  readonly adapters: readonly AgentAdapter[];
  /** Builds the adapters from new home settings when they change. */
  readonly adaptersFor?:
    | ((names: readonly string[], settings: AgentsSettings) => readonly AgentAdapter[])
    | undefined;
  /** The home's agent settings: one limit for each agent across all projects. */
  readonly agents?: AgentsSettings | undefined;
  /** The home's bots, or a bot service; without it the bots in the store are used. */
  readonly bots?: Bots | readonly Bot[] | undefined;
  readonly home: string;
  /** Whether this computer has an agent's program; unset, all are here. */
  readonly installed?: ((agent: string) => boolean) | undefined;
  readonly watchOptions?: FileWatchOptions | undefined;
  readonly attachmentsDir?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** The task timestamps' clock, or a clock with timers for the watches too. */
  readonly clock?: (() => number) | Clock | undefined;
  readonly maxCheckFailures?: number | undefined;
  readonly log?: ((message: string) => void) | undefined;
  /** Told the files of a bot's memory put back at a session's start, by their paths under `memory/`. */
  readonly memoryRepaired?: ((bot: string, paths: readonly string[]) => void) | undefined;
  /**
   * Times a step of opening the runner. Only the server start passes it, so a
   * test that opens a runner does not write start lines.
   */
  readonly timeStep?: (<T>(name: string, run: () => T) => T) | undefined;
  /** Replaces ssh, so a test can use a fake worker node. */
  readonly nodes?: WorkerNodeHost | undefined;
  /**
   * The server's own tools for one session of a bot's chat, by bot id: they end
   * with the session. Unset, or undefined for a bot, leaves its session without.
   */
  readonly botTools?: ((bot: string, chat: string) => ChatSessionTools | undefined) | undefined;
}

export interface RunnerDoneOptions {
  /** Who accepts; only a person's client passes "person". */
  readonly by: TaskAcceptActor;
  /** The person confirmed merging although the checks failed. */
  readonly pastFailedChecks?: boolean | undefined;
  /** The person confirmed accepting past a critical or major review finding. */
  readonly pastReviewFindings?: boolean | undefined;
}

export interface Runner {
  readonly tasks: Tasks;
  readonly chats: Chats;
  /** The projects as the connection module serves them. */
  readonly served: readonly { readonly id: string; readonly projects: Projects }[];
  /** The home's agent settings as last read. */
  currentAgentsSettings(): AgentsSettings;
  /** Where a session of a bot's chat gets the servers of other makers, once the one that looks at them is open. */
  setMcpSource(source: (chatId: string, agent: string) => Promise<ChatMcp | undefined>): void;
  /** What the HTTP changes to a bot do besides writing `bots.json`. */
  readonly botEffects: BotEffects;
  /** A reply to a task: to its running session when the agent takes it. */
  reply(taskId: string, text: string): Promise<Task>;
  /** Accept a pending task as done, which merges it. */
  done(taskId: string, options: RunnerDoneOptions): Task;
  /** Opens due repeat runs and starts what can start now. */
  tick(): void;
  /** Cleans up ended tasks after the server is listening. */
  sweepEnded(): Promise<void>;
  /** Removes the runs kept long enough now; `tick` starts it once an hour. */
  expireRuns(): Promise<void>;
  /** Resolves when every settings reload queued or running now has finished. */
  settled(): Promise<void>;
  /** Stops running commands and sessions without recording them as failed. */
  stop(): Promise<void>;
}

/** What a task's agent was given last. */
interface RunRecord {
  /** How many of the task's messages the agent has. */
  readonly sent: number;
  /** How many failed check runs the agent was told of. */
  readonly failures: number;
  /** The revision the last prompt worked towards. */
  readonly head: number;
  readonly agent: string;
  /** The chat message of the last prompt. */
  readonly posted: string;
  readonly continues: number;
  /** How many passing failures in a row have been tried again, or are waiting to be. */
  readonly retries: number;
  /** When the wait after a passing failure ends, while a wait is pending. */
  readonly retryAt?: number | undefined;
  /** The failed agent reply whose passing failure is being tried again. */
  readonly retryReply?: string | undefined;
}

function readRecord(store: Store, id: string): RunRecord | undefined {
  const data = store.get(RUN_OBJECT_TYPE, id)?.data;
  if (!isRecord(data)) return undefined;
  const { sent, failures, head, agent, posted, continues, retries, retryAt, retryReply } = data;
  if (
    typeof sent !== "number" ||
    typeof failures !== "number" ||
    typeof head !== "number" ||
    typeof agent !== "string" ||
    typeof posted !== "string" ||
    typeof continues !== "number"
  ) {
    return undefined;
  }
  return {
    sent,
    failures,
    head,
    agent,
    posted,
    continues,
    retries: typeof retries === "number" && Number.isFinite(retries) && retries >= 0 ? retries : 0,
    ...(typeof retryAt === "number" && Number.isFinite(retryAt) ? { retryAt } : {}),
    ...(typeof retryReply === "string" && retryReply.length > 0 ? { retryReply } : {}),
  };
}

function writeRecord(store: Store, id: string, record: RunRecord): void {
  const data: JsonObject = {
    sent: record.sent,
    failures: record.failures,
    head: record.head,
    agent: record.agent,
    posted: record.posted,
    continues: record.continues,
    retries: record.retries,
    ...(record.retryAt === undefined ? {} : { retryAt: record.retryAt }),
    ...(record.retryReply === undefined ? {} : { retryReply: record.retryReply }),
  };
  store.put(RUN_OBJECT_TYPE, id, data, "tasks:run");
}

/** The task's messages the agent does not have yet. */
function unsent(task: Task, record: RunRecord | undefined): readonly TaskMessage[] {
  return task.messages
    .slice(record?.sent ?? 0)
    .filter((message) => message.note !== true && message.delivered !== true);
}

/** Whether a task message is a reply from the person or the task's opener. */
function fromPersonOrOpener(task: Task, message: TaskMessage): boolean {
  const sender = message.sender;
  if (sender === undefined || sender.type === "person") return true;
  return sender.type === "session" && sender.id === task.opener.id;
}

function sessionOf(messages: readonly ChatMessage[]): string | undefined {
  return messages.findLast((item) => item.role === "agent" && item.sessionId !== undefined)
    ?.sessionId;
}

/** The access profile of a task's agent: the default denies and the project's rules. */
export function taskAccess(settings: ResolvedProjectSettings, readOnly: boolean): AccessProfile {
  // A task runs on its own, with nobody there to answer a question: it is a
  // background run, edits without asking, and a project adds asks when it
  // wants them. A link that only reads is held to read-only. A review is not:
  // it is told to change no file, which is an instruction and not a limit
  // (owner, 2026-12-19).
  return withDefaultAccess({
    ...settings.access,
    defaultAsks: false,
    background: true,
    ...(readOnly ? { readOnly: true } : {}),
  });
}

export const MAX_FINDING_FIELD_CHARS = 200;

function oneLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\p{Cf}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function newerReviewTask(candidate: Task, latest: Task): boolean {
  if (candidate.createdOrder !== undefined && latest.createdOrder !== undefined) {
    return candidate.createdOrder > latest.createdOrder;
  }
  if (candidate.createdAt !== latest.createdAt) {
    return candidate.createdAt > latest.createdAt;
  }
  return candidate.createdOrder !== undefined && latest.createdOrder === undefined;
}

function findingField(text: string): string {
  const line = oneLine(text);
  if (line.length <= MAX_FINDING_FIELD_CHARS) return line;
  return `${line.slice(0, MAX_FINDING_FIELD_CHARS - 1)}…`;
}

function projectsSignature(projects: readonly { readonly id: string; readonly path: string }[]): string {
  return JSON.stringify(projects.map((project) => [project.id, project.path]));
}

function isClock(value: unknown): value is Clock {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "setTimeout") === "function" &&
    typeof Reflect.get(value, "clearTimeout") === "function"
  );
}

function timeOf(clock: (() => number) | Clock | undefined): (() => number) | undefined {
  if (clock === undefined) return undefined;
  if (typeof clock === "function") return clock;
  const now = Reflect.get(clock, "now");
  return typeof now === "function" ? () => Number(now.call(clock)) : () => Date.now();
}

interface Served {
  readonly id: string;
  readonly projects: Projects;
}

interface ReloadState {
  running: boolean;
  again: boolean;
}

type Site =
  | { readonly kind: "project"; readonly projects: Projects }
  | { readonly kind: "bot"; readonly bot: Bot };

function isBotArray(value: Bots | readonly Bot[]): value is readonly Bot[] {
  return Array.isArray(value);
}

function botQueueSettings(bot: Bot): ProjectSettings {
  const agent = {
    agent: bot.agent,
    ...(bot.model === undefined ? {} : { models: [bot.model] }),
  };
  return {
    defaultQueue: "default",
    queues: { default: { agents: [agent], places: 1 } },
    doneBy: "accept",
  };
}

class TaskRunner implements Runner {
  readonly tasks: Tasks;
  readonly chats: Chats;
  readonly served: Served[] = [];
  private readonly store: Store;
  private readonly skillsNoted = new Set<string>();
  private readonly toolsNoted = new Set<string>();
  private mcpSource: ((chatId: string, agent: string) => Promise<ChatMcp | undefined>) | undefined;
  private readonly botTools: RunnerOptions["botTools"];
  private readonly home: string;
  private readonly watchOptions: FileWatchOptions | undefined;
  private readonly env: Readonly<Record<string, string | undefined>> | undefined;
  private readonly clock: (() => number) | undefined;
  private readonly timers: Clock;
  private readonly timerClock: Clock | undefined;
  private readonly nodes: WorkerNodeHost | undefined;
  /** The git refs of work from a node that the log named already. */
  private readonly saidKeptRefs = new Set<string>();
  private readonly adaptersFor:
    | ((names: readonly string[], settings: AgentsSettings) => readonly AgentAdapter[])
    | undefined;
  private botsSource: Bots | readonly Bot[] | undefined;
  private adapters: AgentAdapter[];
  private agentsSettings: AgentsSettings;
  private readonly log: (message: string) => void;
  private readonly memoryRepaired: RunnerOptions["memoryRepaired"];
  private readonly byId = new Map<string, Served>();
  /** Removed projects kept only for tasks that were already working. */
  private readonly retiredTasks = new Map<string, Served>();
  private readonly projectUnwatches = new Map<string, () => void>();
  private readonly homeUnwatches: (() => void)[] = [];
  private readonly reloads = new Map<string, ReloadState>();
  private readonly reloading = new Set<Promise<void>>();
  private readonly invalidLogged = new Map<string, string>();
  private readonly ignoredLogged = new Set<string>();
  private projectsKey = "";
  private readonly drivers = new Map<string, Promise<void>>();
  private readonly cleanupTried = new Set<string>();
  /** How many of a task's messages the running round has, by task. */
  private readonly rounds = new Map<string, number>();
  /** Tasks that were working when this runner opened and were not resumed yet. */
  private readonly restarted = new Set<string>();
  /** Wakes a task's wait after a passing failure, by task id. */
  private readonly retryWaits = new Map<string, () => void>();
  /** The worker node the running round of a task works on, by task id. */
  private readonly nodeRounds = new Map<string, AgentNode>();
  /** Ends a task's wait for its worker node, by task id. */
  private readonly nodeWaits = new Map<string, AbortController>();
  /** Stops a task's running prepare command, by task id. */
  private readonly prepareStops = new Map<string, AbortController>();
  private readonly unwatch: () => void;
  private readonly unwatchPlaces: () => void;
  private scheduling = false;
  private closed = false;
  private stopping: Promise<void> | undefined;
  private cleanupSweep: Promise<void> | undefined;
  private expiry: Promise<void> | undefined;
  private nextExpiry = 0;
  private readonly stopController = new AbortController();
  private readonly mergeAttempts: MergeAttempts = createMergeAttempts();

  constructor(options: RunnerOptions) {
    this.store = options.store;
    this.home = options.home;
    const watchClock = isClock(options.clock) ? options.clock : undefined;
    this.timerClock = watchClock;
    this.nodes = options.nodes;
    this.watchOptions = {
      ...(options.watchOptions ?? {}),
      ...(options.watchOptions?.clock === undefined && watchClock !== undefined
        ? { clock: watchClock }
        : {}),
    };
    this.env = options.env;
    this.clock = timeOf(options.clock);
    this.timers = isClock(options.clock) ? options.clock : systemClock;
    this.adaptersFor = options.adaptersFor;
    this.botsSource = options.bots;
    this.botTools = options.botTools;
    this.adapters = [...options.adapters];
    this.log = options.log ?? ((message) => void process.stderr.write(`${message}\n`));
    this.memoryRepaired = options.memoryRepaired;
    const time = <T>(name: string, run: () => T): T =>
      options.timeStep === undefined ? run() : options.timeStep(name, run);
    const agents = options.agents ?? { agents: {} };
    this.agentsSettings = agents;
    const limiter = new AgentLimiter({ settings: agents });
    const projectOf = (task: Task): Projects => {
      const found = this.retiredTasks.get(task.id) ?? this.byId.get(task.owner.id);
      if (found === undefined) throw new Error(`there is no project "${task.owner.id}"`);
      return found.projects;
    };
    const initial = time("project settings", () =>
      options.projects.map((project) => {
        const read = readProjectSettingsSync(project.path);
        if (!read.ok) this.reportInvalid(projectSettingsPath(project.path), read.message);
        else {
          this.reportWorkerNodes(project.path, read.settings);
          this.reportIgnored(projectSettingsPath(project.path), read.ignored);
        }
        return { project, settings: read.settings };
      }),
    );
    const settings = Object.fromEntries(
      initial.map(({ project, settings: projectSettings }) => [project.id, projectSettings]),
    );
    this.projectsKey = projectsSignature(options.projects);
    this.tasks = time("restoring tasks", () => openTasks({
      store: options.store,
      limiter,
      agentsSettings: agents,
      projectSettings: settings,
      checks: {
        run: (task, signal, wait) => {
          if (task.owner.type !== "bot") {
            const project = projectOf(task);
            return Promise.resolve(project.checkRunner.run(task, signal, wait)).then((result) => {
              const commit = taskCommit(project.projectPath, task.id);
              return commit === undefined ? result : { ...result, commit };
            });
          }
          const bot = this.botOf(task.owner.id);
          if (bot === undefined) {
            return { passed: false, reason: `there is no bot "${task.owner.id}"` };
          }
          return runCheckCommands({
            cwd: bot.folder,
            commands: task.rules.checks,
            logDirectory: projectLogDirectory(this.home, `bot-${bot.id}`),
            logName: `task-${task.id}-r${task.head}-check`,
            timeoutSecs: DEFAULT_COMMAND_TIMEOUT_SECS,
            ...(this.env === undefined ? {} : { env: this.env }),
            ...(signal === undefined ? {} : { signal }),
          }).then((outcome) => ({
            passed: outcome.passed,
            ...(outcome.passed ? {} : { reason: outcome.reason }),
          }));
        },
      },
      merge: {
        merge: (task, signal, commit, wait) =>
          task.owner.type === "bot"
            ? { ok: true }
            : projectOf(task).merger.merge(task, signal, commit, wait),
      },
      ...(this.clock === undefined ? {} : { clock: this.clock }),
      ...(options.maxCheckFailures === undefined
        ? {}
        : { maxCheckFailures: options.maxCheckFailures }),
    }));
    time("project checks and merges", () => {
      for (const { project, settings: projectSettings } of initial) {
        const served = this.openServedProject(project, projectSettings);
        this.byId.set(project.id, served);
        this.served.push(served);
      }
    });
    time("bot settings", () => {
      for (const bot of this.botsList()) this.applyBotSettings(bot);
    });
    time("stopped tasks", () => {
      this.clearTerminalStopMarkers();
    });
    this.chats = time("reading chats", () => openChats({
      store: options.store,
      adapters: this.adapters,
      ...(options.installed === undefined ? {} : { installed: options.installed }),
      sessions: new AgentSessions({ limiter, settings: agents }),
      placeFor: (id) => this.tasks.agentPlace(id),
      nodeFor: (id) => this.nodeRounds.get(id),
      memoryFor: (chatId, text) => this.memoryFor(chatId, text),
      memoryKeepingFor: (chatId) => this.memoryKeepingFor(chatId),
      settingsFor: (chatId) => {
        const bot = this.botOfChat(chatId);
        if (bot === undefined) return undefined;
        this.noteSkillsUnused(bot);
        // The person writes in a bot's chats and in its tasks' chats, and may type a skill in either.
        return { ...botSessionSettings(bot), typedSkills: true };
      },
      toolsFor: (chatId, agent) => this.toolsFor(chatId, agent),
      mcpFor: async (chatId, agent) => await this.mcpSource?.(chatId, agent),
      ...(options.mask === undefined ? {} : { mask: options.mask }),
      ...(options.attachmentsDir === undefined ? {} : { attachmentsDir: options.attachmentsDir }),
      ...(this.clock === undefined ? {} : { clock: this.clock }),
      ...(options.clock === undefined || typeof options.clock === "function" ? {} : { timers: options.clock }),
    }));
    // A place can free after the last task fact, and a queued task may wait for it.
    const watches = time("settings changes", () => {
      const unwatchPlaces = limiter.onRelease(() => this.schedule());
      const unwatch = this.store.watch((fact) => {
        if (fact.object?.type !== TASK_OBJECT_TYPE) return;
        const id = fact.object.id;
        const changed = fact.cause === "tasks:reply" ? this.tasks.get(id) : undefined;
        const forwarded = changed?.messages.at(-1);
        const linkTask = changed?.links?.find((link) => link.state === "open")?.taskId;
        if (linkTask !== undefined && forwarded !== undefined && forwarded.delivered !== true) {
          void this.forwardAgentReply(linkTask, forwarded).catch((error: unknown) => this.log(`task ${id}: ${messageOf(error)}`));
        }
        // The end of a merge schedules the next merge and the queue itself.
        const schedule = fact.cause !== "tasks:merged";
        queueMicrotask(() => this.changed(id, schedule));
      });
      this.watchHome();
      for (const project of this.served) this.watchProject(project);
      this.nodes?.onConnected?.((node) => this.keepOnConnected(node));
      return { unwatchPlaces, unwatch };
    });
    this.unwatchPlaces = watches.unwatchPlaces;
    this.unwatch = watches.unwatch;
    time("reviews", () => {
      for (const project of this.served) {
        for (const task of this.tasks.list({
          owner: { type: "project", id: project.id },
        })) {
          if (task.state === "working" && task.step !== "review") {
            this.restarted.add(task.id);
            this.drive(task.id);
          }
          if (task.review !== undefined) {
            if (task.state === "done" || task.state === "pending" || task.state === "closed") {
              this.advanceReview(task);
            }
          } else if (task.state === "pending" || reviewLinkToOpen(task) !== undefined) {
            this.advanceReview(task);
          }
          if (task.treeOf !== undefined) this.agentLinkChanged(task);
        }
      }
      for (const bot of this.botsList()) {
        for (const task of this.tasks.list({
          owner: { type: "bot", id: bot.id },
          state: "working",
        })) {
          if (task.step === "review") continue;
          this.restarted.add(task.id);
          this.drive(task.id);
        }
      }
    });
    this.schedule();
  }

  // Where a session of a bot's chat gets the servers of other makers; set once the server that looks at them is open.
  setMcpSource(source: (chatId: string, agent: string) => Promise<ChatMcp | undefined>): void {
    this.mcpSource = source;
  }


  currentAgentsSettings(): AgentsSettings {
    return this.agentsSettings;
  }

  readonly botEffects: BotEffects = {
    applied: (bot, before) => this.botApplied(bot, before),
    removed: (id) => this.chats.stop(`bot-${id}`),
    unended: (id) => this.unendedTasksOf(id),
  };

  private unendedTasksOf(id: string): number {
    return this.tasks
      .list({ owner: { type: "bot", id } })
      .filter((task) => task.state !== "done" && task.state !== "closed").length;
  }

  /** A bot made or changed through HTTP: its task queue now, and its chat when it already has one. */
  private async botApplied(bot: Bot, before: Bot | undefined): Promise<void> {
    this.applyBotSettings(bot);
    if (before === undefined) return;
    const chat = await this.chats.get(`bot-${bot.id}`);
    if (chat === undefined) return;
    try {
      // A reply in progress keeps what it started with; the next message gets the new settings.
      this.chats.configure(chat.id, botChatInput(bot, this.home, this.botsList()));
    } catch (error) {
      this.log(`bot ${bot.id}: its chat keeps its earlier settings: ${messageOf(error)}`);
    }
  }

  private botsList(): readonly Bot[] {
    const given = this.botsSource;
    if (given === undefined) return listBots(this.store);
    if (isBotArray(given)) return given;
    return given.list();
  }

  private botOf(id: string): Bot | undefined {
    const given = this.botsSource;
    if (given === undefined) return findBot(this.store, id);
    if (isBotArray(given)) return given.find((bot) => bot.id === id);
    return given.find(id);
  }

  private applyBotSettings(bot: Bot): void {
    this.tasks.setProjectSettings(`bot:${bot.id}`, botQueueSettings(bot));
    this.noteSkillsUnused(bot);
  }

  /** Says once that a bot's agent cannot take the skills it has, so they do nothing. */
  private noteSkillsUnused(bot: Bot): void {
    if (agentCapabilities(bot.agent).skills || botSkills(bot).length === 0) return;
    const key = `${bot.id}:${bot.agent}`;
    if (this.skillsNoted.has(key)) return;
    this.skillsNoted.add(key);
    this.log(`bot ${bot.id}: ${bot.agent} cannot take skills, so the skills of this bot are not used`);
  }

  /** The server's tools for a session of a bot's own chat; an agent that cannot take them says so once and runs without. */
  private toolsFor(chatId: string, agent: string): ChatSessionTools | undefined {
    // A review's session has its own short list of tools (`issueBotTools`).
    const botName = botOfChat(chatId) ?? botOfReviewChat(chatId);
    if (this.botTools === undefined || botName === undefined) return undefined;
    const bot = this.botOf(botName);
    if (bot === undefined) return undefined;
    if (!agentCapabilities(agent).mcp) {
      const key = `${bot.id}:${agent}`;
      if (!this.toolsNoted.has(key)) {
        this.toolsNoted.add(key);
        this.log(`bot ${bot.id}: ${agent} cannot take tools, so this bot works without the tools for tasks`);
      }
      return undefined;
    }
    return this.botTools(bot.id, chatId);
  }

  /** The bot a chat belongs to: its own chat, or the chat of a task it owns. */
  private botOfChat(chatId: string): Bot | undefined {
    const own = botOfChat(chatId);
    if (own !== undefined) return this.botOf(own);
    const task = this.tasks.get(chatId);
    return task?.owner.type === "bot" ? this.botOf(task.owner.id) : undefined;
  }

  /**
   * How memory is read now: the home's shared profile and the caps the bots
   * settings give. The manual is told of only where its tools are: in the bot's
   * own chats, with an agent that takes tools.
   */
  private snapshotOptions(bot: Bot, chatId: string): SnapshotOptions {
    const wiki = knowledgeBasePrompt(readKnowledgeBase(this.home));
    const hasTools = botOfChat(chatId) !== undefined && agentCapabilities(bot.agent).mcp;
    return {
      home: this.home,
      caps: readMemoryCaps(this.home),
      knowledge: hasTools ? `${wiki}\n\n${MANUAL_PROMPT}` : wiki,
      ...(this.clock === undefined ? {} : { clock: this.clock }),
    };
  }

  private memoryFor(chatId: string, text: string): string | undefined {
    const bot = this.botOfChat(chatId);
    if (bot === undefined) return undefined;
    // Damaged files are put back and today's snapshot taken before the session reads its memory.
    const repaired = keepMemorySafe(this.home, bot, this.log, this.clock === undefined ? {} : { clock: this.clock });
    if (repaired.length > 0) this.memoryRepaired?.(bot.id, repaired);
    return sessionMemoryPrefix(bot, text, this.snapshotOptions(bot, chatId));
  }

  /** A bot's own chat or a chat beside it (not its tasks) keeps its memory across a compaction (ADR 0002 D12). */
  private memoryKeepingFor(chatId: string): ChatMemoryKeeping | undefined {
    const id = botOfChat(chatId);
    const bot = id === undefined ? undefined : this.botOf(id);
    if (bot === undefined) return undefined;
    return {
      again: () => memoryAfterCompaction(bot, this.snapshotOptions(bot, chatId)),
      save: MEMORY_SAVE_PROMPT,
      compactAt: MEMORY_COMPACT_AT,
    };
  }

  private openServedProject(project: RunnerProject, settings: ResolvedProjectSettings): Served {
    const projects = openProjects({
      store: this.store,
      projectPath: project.path,
      projectId: project.id,
      settings,
      tasks: this.tasks,
      home: this.home,
      log: this.log,
      mergeAttempts: this.mergeAttempts,
      ...(this.env === undefined ? {} : { env: this.env }),
      ...(this.clock === undefined ? {} : { clock: this.clock }),
      ...(this.timerClock === undefined ? {} : { timerClock: this.timerClock }),
      ...(this.nodes === undefined ? {} : { nodes: this.nodes }),
    });
    return { id: project.id, projects };
  }

  private watchHome(): void {
    const home = this.home;
    this.homeUnwatches.push(
      watchFile(
        agentsSettingsPath(home),
        () => {
          this.queueReload(`agents:${home}`, () => this.reloadAgents(home));
        },
        this.watchOptions,
      ),
      watchFile(
        homeProjectsPath(home),
        () => {
          this.queueReload(`projects:${home}`, () => this.reloadProjects(home));
        },
        this.watchOptions,
      ),
      watchFile(
        botsSettingsPath(home),
        () => {
          this.queueReload(`bots:${home}`, () => this.reloadBots(home));
        },
        this.watchOptions,
      ),
    );
  }

  private watchProject(served: Served): void {
    const stop = watchFile(
      projectSettingsPath(served.projects.projectPath),
      () => {
        this.queueReload(`project:${served.id}:${served.projects.projectPath}`, () =>
          this.reloadProject(served),
        );
      },
      this.watchOptions,
    );
    const previous = this.projectUnwatches.get(served.id);
    if (previous !== undefined) previous();
    this.projectUnwatches.set(served.id, stop);
  }

  private reportWorkerNodes(projectPath: string, settings: ResolvedProjectSettings): void {
    const refusal = workerNodeRefusal(settings, this.nodes?.known() ?? []);
    if (refusal !== undefined) this.reportInvalid(projectSettingsPath(projectPath), refusal);
  }

  private clearStopMarker(id: string): void {
    if (this.store.get(RUN_STOP_OBJECT_TYPE, id) === undefined) return;
    this.store.remove(RUN_STOP_OBJECT_TYPE, id, "tasks:run-stop");
  }

  private clearTerminalStopMarkers(): void {
    let cursor: string | undefined;
    do {
      const page = this.store.list(RUN_STOP_OBJECT_TYPE, {
        limit: 1000,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const object of page.objects) {
        const task = this.tasks.get(object.id);
        if (task === undefined || task.state !== "working") this.clearStopMarker(object.id);
      }
      cursor = page.next;
    } while (cursor !== undefined);
  }

  private reportInvalid(path: string, message: string): void {
    const text = message.includes(path) ? message : `${path}: ${message}`;
    const line = oneLine(text);
    if (this.invalidLogged.get(path) === line) return;
    this.invalidLogged.set(path, line);
    this.log(line);
  }

  /** Says once for a file which of its settings the server no longer reads. */
  private reportIgnored(path: string, ignored: readonly string[] | undefined): void {
    if (ignored === undefined || this.ignoredLogged.has(path)) return;
    this.ignoredLogged.add(path);
    this.log(`settings ignored in ${path}: ${ignored.join(", ")}`);
  }

  private noteGoodRead(path: string): void {
    if (!this.invalidLogged.delete(path)) return;
    this.log(`settings read again: ${path}`);
  }

  private queueReload(key: string, run: () => Promise<void>): void {
    let state = this.reloads.get(key);
    if (state === undefined) {
      state = { running: false, again: false };
      this.reloads.set(key, state);
    }
    state.again = true;
    if (state.running) return;
    state.running = true;
    const finished = new Promise<void>((resolve) => {
      queueMicrotask(() => {
        void this.drainReload(key, state, run).finally(() => {
          this.reloading.delete(finished);
          resolve();
        });
      });
    });
    this.reloading.add(finished);
  }

  private async drainReload(
    key: string,
    state: ReloadState,
    run: () => Promise<void>,
  ): Promise<void> {
    try {
      while (state.again && !this.closed) {
        state.again = false;
        try {
          await run();
        } catch (error) {
          this.log(`reading settings failed: ${oneLine(messageOf(error))}`);
        }
      }
    } finally {
      state.running = false;
      if (this.reloads.get(key) === state && !state.again) this.reloads.delete(key);
    }
  }

  private async reloadAgents(home: string): Promise<void> {
    if (this.closed) return;
    const path = agentsSettingsPath(home);
    const read = await readAgentsSettings(home);
    if (this.closed) return;
    if (!read.ok) {
      this.reportInvalid(path, read.message);
      return;
    }
    this.noteGoodRead(path);
    if (JSON.stringify(read.settings) === JSON.stringify(this.agentsSettings)) return;
    this.applyAgentsSettings(read.settings);
    this.log(`settings changed: ${path}`);
  }

  private applyAgentsSettings(settings: AgentsSettings): void {
    this.agentsSettings = settings;
    this.tasks.setAgentsSettings(settings);
    this.chats.setAgentsSettings(settings);
    if (this.adaptersFor !== undefined) {
      const next = [...this.adaptersFor(defaultAgentNames(settings), settings)];
      this.adapters = next;
      this.chats.setAdapters(next);
    } else {
      for (const adapter of this.adapters) {
        adapter.setModel?.(agentSettingsFor(settings, adapter.name).model);
      }
    }
    this.schedule();
  }

  private async reloadProject(served: Served): Promise<void> {
    if (this.closed) return;
    const path = projectSettingsPath(served.projects.projectPath);
    const read = await readProjectSettings(served.projects.projectPath);
    if (this.closed) return;
    if (this.byId.get(served.id) !== served || !this.served.includes(served)) return;
    if (!read.ok) {
      this.reportInvalid(path, read.message);
      return;
    }
    this.reportIgnored(path, read.ignored);
    const refusal = workerNodeRefusal(read.settings, this.nodes?.known() ?? []);
    if (refusal !== undefined) this.reportInvalid(path, refusal);
    else this.noteGoodRead(path);
    if (JSON.stringify(served.projects.settings()) === JSON.stringify(read.settings)) return;
    // The tasks first: a check they take out of its line must not be let start.
    this.tasks.setProjectSettings(served.id, read.settings);
    served.projects.applySettings(read.settings);
    this.log(`settings changed: ${path}`);
    this.schedule();
  }

  private async reloadBots(home: string): Promise<void> {
    if (this.closed) return;
    const path = botsSettingsPath(home);
    const read = await readHomeBots(home);
    if (this.closed) return;
    if (!read.ok) {
      this.reportInvalid(path, read.message);
      return;
    }
    this.noteGoodRead(path);
    if (botsSignature(read.bots) === botsSignature(this.botsList())) return;
    const options = {
      store: this.store,
      home,
      ...(this.clock === undefined ? {} : { clock: this.clock }),
    };
    for (const given of read.bots) {
      const saved = saveBot(options, {
        id: given.id,
        name: given.name,
        folder: given.folder,
        agent: given.agent,
        ...(given.model === undefined ? {} : { model: given.model }),
        ...(given.effort === undefined ? {} : { effort: given.effort }),
        ...(given.access === undefined ? {} : { access: given.access }),
        ...(given.keepRunsDays === undefined ? {} : { keepRunsDays: given.keepRunsDays }),
        ...(given.autoReview === true ? { autoReview: true } : {}),
        skillPaths: given.skillPaths,
        ...(given.mcpServers === undefined ? {} : { mcpServers: given.mcpServers }),
      });
      this.applyBotSettings(saved);
    }
    // A bot taken out of the file by hand is taken out of the lists, as DELETE does.
    const wanted = new Set(read.bots.map((bot) => bot.id));
    for (const bot of listBots(this.store)) {
      if (wanted.has(bot.id)) continue;
      const stays = await takeBotOut({ remove: (id) => removeBot(this.store, id) }, this.botEffects, bot.id);
      if (stays !== undefined) this.log(`${path}: ${stays}, so it stays although the file no longer names it`);
    }
    if (this.botsSource !== undefined && isBotArray(this.botsSource)) {
      this.botsSource = undefined;
    }
    this.log(`settings changed: ${path}`);
    this.schedule();
  }

  private async reloadProjects(home: string): Promise<void> {
    if (this.closed) return;
    const path = homeProjectsPath(home);
    const read = await readHomeProjects(home);
    if (this.closed) return;
    if (!read.ok) {
      this.reportInvalid(path, read.message);
      return;
    }
    this.noteGoodRead(path);
    const key = projectsSignature(read.projects);
    if (key === this.projectsKey) return;
    this.projectsKey = key;
    const wanted = new Map<string, HomeProject>(
      read.projects.map((project) => [project.id, project]),
    );
    for (const served of [...this.served]) {
      const target = wanted.get(served.id);
      if (target === undefined || target.path !== served.projects.projectPath) {
        this.removeServed(served);
      }
    }
    for (const project of read.projects) {
      if (this.served.some((served) => served.id === project.id)) continue;
      const settingsRead = readProjectSettingsSync(project.path);
      if (!settingsRead.ok) {
        this.reportInvalid(projectSettingsPath(project.path), settingsRead.message);
      } else {
        this.reportWorkerNodes(project.path, settingsRead.settings);
        this.reportIgnored(projectSettingsPath(project.path), settingsRead.ignored);
      }
      try {
        ensureProjectBriefs(project.path, this.log);
      } catch (error) {
        this.log(`writing the brief in ${project.path} failed: ${messageOf(error)}`);
      }
      const served = this.openServedProject(project, settingsRead.settings);
      this.byId.set(project.id, served);
      this.tasks.setProjectSettings(project.id, settingsRead.settings);
      this.served.push(served);
      this.watchProject(served);
    }
    // The apps read the projects again: a change made by hand is told as well as one made by a question.
    this.store.append([servedProjectsFact()]);
    this.log(`settings changed: ${path}`);
    this.schedule();
  }

  private removeServed(served: Served): void {
    const index = this.served.indexOf(served);
    if (index >= 0) this.served.splice(index, 1);
    const stop = this.projectUnwatches.get(served.id);
    if (stop !== undefined) {
      stop();
      this.projectUnwatches.delete(served.id);
    }
    this.invalidLogged.delete(projectSettingsPath(served.projects.projectPath));
    for (const task of this.tasks.list({
      owner: { type: "project", id: served.id },
      state: "working",
    })) {
      this.retiredTasks.set(task.id, served);
    }
    this.byId.delete(served.id);
    this.tasks.unserveProject(served.id);
  }

  async reply(taskId: string, text: string): Promise<Task> {
    const task = this.tasks.get(taskId);
    const running = task === undefined ? undefined : taskLinks(task).find((link) => link.state === "open")?.taskId;
    if (task?.state === "working" && running !== undefined) {
      await this.reply(running, text);
      return this.tasks.reply(taskId, text, { delivered: true });
    }
    let delivered = false;
    if (task?.state === "working" && task.step === "work") {
      if ((await this.chats.get(taskId)) !== undefined) {
        delivered = await this.chats.deliver(taskId, text);
      }
    }
    return this.tasks.reply(taskId, text, { delivered });
  }

  done(taskId: string, options: RunnerDoneOptions): Task {
    const task = this.tasks.get(taskId);
    const project = task?.owner.type === "project" ? this.byId.get(task.owner.id) : undefined;
    if (project === undefined) return this.tasks.accept(taskId, options.by, options);
    return acceptProjectTask(
      this.tasks,
      project.projects.projectPath,
      taskId,
      options.by,
      options,
    );
  }

  tick(): void {
    if (this.closed) return;
    this.tasks.fireRepeats();
    this.schedule();
    if (this.nowMs() >= this.nextExpiry) void this.expireRuns();
  }

  /** Removes the runs of repeating tasks kept long enough (ADR 0002 D7); one pass at a time. */
  expireRuns(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.expiry !== undefined) return this.expiry;
    this.nextExpiry = this.nowMs() + EXPIRY_EVERY_MS;
    this.expiry = this.removeExpired()
      .catch((error: unknown) => this.log(`removing old runs failed: ${messageOf(error)}`))
      .finally(() => {
        this.expiry = undefined;
      });
    return this.expiry;
  }

  /** How long an ended run is kept: the default once its project is not served or its bot is removed. */
  private keptDays(run: Task): number {
    const said =
      run.owner.type === "bot"
        ? this.botOf(run.owner.id)?.keepRunsDays
        : this.byId.get(run.owner.id)?.projects.settings().keepRunsDays;
    return said ?? KEEP_RUNS_DAYS.default;
  }

  private async removeExpired(): Promise<void> {
    // Every task is read once; after that only those the log says have changed.
    let seen = this.store.lastSeq();
    const tasks = this.tasks.list();
    const relations = new RunRelations(tasks);
    const expired = (id: string) => relations.expired(id, (run) => this.keptDays(run), this.nowMs());
    const due = tasks.filter((task) => expired(task.id) !== undefined).map((task) => task.id);
    for (const id of due) {
      if (this.closed) return;
      try {
        // Looked at afresh, and nothing is awaited until it is gone from the store: no reply or new task comes between.
        const facts = this.store.readSync({ after: seen });
        const changed = facts.flatMap((fact) => (fact.object?.type === TASK_OBJECT_TYPE ? [fact.object.id] : []));
        for (const other of new Set(changed)) relations.set(other, this.tasks.get(other));
        seen = facts.at(-1)?.seq ?? seen;
        const family = expired(id);
        if (family !== undefined && !this.inUse(family)) this.forgetRun(id, family);
      } catch (error) {
        this.log(`task ${id}: could not be removed: ${messageOf(error)}`);
      }
      await this.removeForgottenFiles();
    }
    // What a stop or a failure left of an earlier pass.
    await this.removeForgottenFiles();
  }

  /** Whether something still runs for one of these tasks, or its worktree is still there. */
  private inUse(family: readonly Task[]): boolean {
    for (const task of family) {
      if (this.drivers.has(task.id) || this.chats.replying(task.id)) return true;
      if (task.owner.type !== "project" || task.treeOf !== undefined || task.review !== undefined) continue;
      this.cleanupTask(task.id);
      const served = this.byId.get(task.owner.id);
      if (served === undefined ? this.treeStored(task.id) : existsSync(served.projects.worktreePath(task.id))) return true;
    }
    return false;
  }

  /** Whether a worktree the store names is still there, for a project whose settings cannot say where it is. */
  private treeStored(id: string): boolean {
    const kept = this.store.get(KEPT_TREE_TYPE, id)?.data["path"];
    const folder = this.store.get(CHAT_OBJECT_TYPE, id)?.data["folder"];
    // A run's worktree is the folder named for it; a chat elsewhere works in no tree of its own.
    const tree = typeof folder === "string" && basename(folder) === id ? folder : undefined;
    return [kept, tree].some((path) => typeof path === "string" && existsSync(path));
  }

  /** Purges the tasks that go together, in one transaction, after noting whose files are to go. */
  private forgetRun(runId: string, family: readonly Task[]): void {
    this.store.put(
      EXPIRED_TYPE,
      runId,
      { tasks: family.map((task) => ({ id: task.id, logs: task.owner.type === "bot" ? `bot-${task.owner.id}` : task.owner.id })) },
      "tasks:expired",
    );
    const objects = family.flatMap((task) => [
      ...[TASK_OBJECT_TYPE, CHAT_OBJECT_TYPE, RUN_OBJECT_TYPE, RUN_STOP_OBJECT_TYPE, CHECK_WAIT_TYPE, TREE_CLEANUP_TYPE, KEPT_TREE_TYPE]
          .map((type) => ({ type, id: task.id })),
      ...task.messages.map((_, place) => ({ type: TASK_MESSAGE_OBJECT_TYPE, id: taskMessageId(task.id, place) })),
    ]);
    const records = taskRecordRefs(this.store, new Set(family.map((task) => task.id)));
    this.store.purge([...objects, ...records], "tasks:expired");
    forgetTold(this.store, new Set(family.map((task) => task.id)));
    for (const task of family) {
      this.chats.forget(task.id);
      this.cleanupTried.delete(task.id);
    }
  }

  /** Deletes the attached files and logs of tasks already purged; a note stays until all of its are gone. */
  private async removeForgottenFiles(): Promise<void> {
    for (const note of this.store.list(EXPIRED_TYPE, { limit: 1000 }).objects) {
      const listed = note.data["tasks"];
      try {
        for (const item of Array.isArray(listed) ? listed : []) {
          if (!isRecord(item) || typeof item["id"] !== "string" || typeof item["logs"] !== "string") continue;
          // Noted, but stopped before the purge: the task is whole and keeps its files.
          if (this.tasks.get(item["id"]) !== undefined) continue;
          const directory = projectLogDirectory(this.home, item["logs"]);
          await this.chats.removeFiles(item["id"]);
          await removeTaskLogs(directory, item["id"]);
          await removeBatchLogs(this.store, directory, item["id"]);
        }
        this.store.purge([{ type: EXPIRED_TYPE, id: note.id }], "tasks:expired");
      } catch (error) {
        this.log(`task ${note.id}: its files could not be removed: ${messageOf(error)}`);
      }
    }
  }

  async settled(): Promise<void> {
    while (this.reloading.size > 0) await Promise.all([...this.reloading]);
  }

  stop(): Promise<void> {
    if (this.stopping !== undefined) return this.stopping;
    this.closed = true;
    this.stopping = this.stopRunning();
    return this.stopping;
  }

  sweepEnded(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.cleanupSweep !== undefined) return this.cleanupSweep;
    const projects = new Set<string>();
    this.cleanupSweep = sweepCleanup(
      this.tasks.list(),
      async (task) => {
        if (this.closed || task.owner.type !== "project" || (task.state !== "done" && task.state !== "closed")) return "nothing";
        const project = this.byId.get(task.owner.id);
        if (project !== undefined) projects.add(project.projects.projectPath);
        return this.cleanupTask(task.id, false);
      },
      () => { for (const project of projects) git(project, ["worktree", "prune"]); },
      this.log,
    );
    return this.cleanupSweep;
  }

  private async stopRunning(): Promise<void> {
    this.stopController.abort();
    this.tasks.stopActive();
    this.unwatch();
    this.unwatchPlaces();
    for (const stop of this.homeUnwatches.splice(0)) stop();
    for (const stop of this.projectUnwatches.values()) stop();
    this.projectUnwatches.clear();
    const roundIds = [...new Set(this.rounds.keys())];
    const sessionStops = roundIds.map((id) => this.chats.stop(id));
    await Promise.allSettled([...sessionStops, ...this.drivers.values()]);
    for (const id of roundIds) {
      const task = this.tasks.get(id);
      if (task?.state === "working" && readRecord(this.store, id) !== undefined) {
        this.store.put(RUN_STOP_OBJECT_TYPE, id, { stopped: true }, "tasks:run-stop");
      } else {
        this.clearStopMarker(id);
      }
    }
    await this.mergeAttempts.wait();
    await this.cleanupSweep;
    await this.expiry;
    this.retiredTasks.clear();
  }

  private nowMs(): number {
    return this.clock === undefined ? Date.now() : this.clock();
  }

  /** Waits until `due` on the injected clock, or until a reply, close or stop wakes it. */
  private waitForRetry(id: string, due: number): Promise<"due" | "woken" | "stopped"> {
    const remaining = Math.max(0, due - this.nowMs());
    if (remaining === 0) return Promise.resolve("due");
    if (this.closed || this.stopController.signal.aborted) return Promise.resolve("stopped");
    return new Promise((resolve) => {
      let settled = false;
      let timer: unknown;
      const finish = (why: "due" | "woken" | "stopped"): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) this.timers.clearTimeout(timer);
        this.retryWaits.delete(id);
        this.stopController.signal.removeEventListener("abort", onAbort);
        resolve(why);
      };
      const onAbort = (): void => finish("stopped");
      this.retryWaits.set(id, () => finish("woken"));
      this.stopController.signal.addEventListener("abort", onAbort, { once: true });
      timer = this.timers.setTimeout(() => finish("due"), remaining);
    });
  }

  private changed(id: string, schedule = true): void {
    if (this.closed) return;
    const task = this.tasks.get(id);
    if (task !== undefined) this.advanceReview(task);
    if (task?.treeOf !== undefined) this.agentLinkChanged(task);
    if (task?.state !== "working") {
      this.retiredTasks.delete(id);
      this.clearStopMarker(id);
    }
    const wakeRetry = this.retryWaits.get(id);
    if (wakeRetry !== undefined) {
      if (task === undefined || task.state !== "working") {
        wakeRetry();
      } else {
        const record = readRecord(this.store, id);
        if (unsent(task, record).some((message) => fromPersonOrOpener(task, message))) {
          wakeRetry();
        }
      }
    }
    if (task?.state === "closed") this.prepareStops.get(id)?.abort();
    if (task?.state !== "working" || task.step !== "work") this.nodeWaits.get(id)?.abort();
    const sent = this.rounds.get(id);
    // The running reply is out of date: the task left its work step, or got a
    // message the session did not take.
    if (
      sent !== undefined &&
      (task?.state !== "working" ||
        task.step !== "work" ||
        task.messages.slice(sent).some((item) => item.note !== true && item.delivered !== true && item.offered !== true))
    ) {
      void this.chats.stop(id).catch((error: unknown) => {
        this.log(`stopping the reply of task ${id} failed: ${messageOf(error)}`);
      });
    }
    if (task?.state === "working") this.drive(id);
    if (task?.state === "done" || task?.state === "closed") {
      this.cleanupTask(task.id);
      if (task.review !== undefined) this.cleanupTask(task.review.of);
      if (task.treeOf !== undefined) this.cleanupTask(task.treeOf);
      this.dropNodeFolders(task);
    }
    if (schedule) this.schedule();
  }

  private cleanupTask(id: string, prune = true): RemovalResult | "wait" | "nothing" {
    if (this.closed || this.cleanupTried.has(id)) return "nothing";
    const task = this.tasks.get(id);
    if (task === undefined || task.owner.type !== "project" || (task.state !== "done" && task.state !== "closed")) return "nothing";
    if (task.treeOf !== undefined) return "nothing";
    if (this.tasks.list({ owner: task.owner }).some((child) => child.treeOf === task.id && (child.state !== "done" && child.state !== "closed" || this.drivers.has(child.id)))) return "wait";
    const served = this.retiredTasks.get(id) ?? this.byId.get(task.owner.id);
    if (served === undefined) return "nothing";
    try {
      const result = cleanupEndedTask({
        task, tasks: this.tasks, project: served.projects, store: this.store, chats: this.chats,
        inUse: (candidate) => this.drivers.has(candidate), log: this.log,
      });
      if (result !== "wait") {
        this.cleanupTried.add(id);
        // Every start looks at every ended task again; most have the result they had.
        if (result !== "nothing" && this.store.get(TREE_CLEANUP_TYPE, id)?.data["result"] !== result) {
          this.store.put(TREE_CLEANUP_TYPE, id, { result }, "tasks:tree-cleanup");
        }
      }
      if (prune && (result === "removed" || result === "branch-failed")) git(served.projects.projectPath, ["worktree", "prune"]);
      return result;
    } catch (error) {
      this.cleanupTried.add(id);
      this.log(`task ${id}: ${messageOf(error)}`);
      return "failed";
    }
  }

  private advanceReview(task: Task): void {
    try {
      if (task.review !== undefined) this.reviewChanged(task);
      else this.maybeOpenReview(task);
    } catch (error) {
      this.log(`review of task ${task.id} failed: ${messageOf(error)}`);
      if (task.reviewAutomatic === true) {
        this.releaseReviewed(task, `review failed: ${oneLine(messageOf(error))}`);
      }
    }
  }

  private agentLinkChanged(child: Task): void {
    if (child.treeOf === undefined) return;
    const task = this.tasks.get(child.treeOf);
    if (task?.state !== "working" || task.step !== "work") return;
    const open = taskLinks(task).find((link) => link.state === "open" && link.taskId === child.id);
    if (open === undefined) return;
    if (child.state !== "done" && child.state !== "pending" && child.state !== "closed") return;
    const site = this.siteFor(task);
    if (site?.kind !== "project") return;
    const path = site.projects.worktreePath(task.id);
    if (child.state === "done") {
      try {
        this.commitForAgent(task, site.projects);
      } catch (error) {
        this.tasks.agentLinkFinished(task.id, "failed", headOf(path), `${open.kind} failed: ${oneLine(messageOf(error))}`);
        return;
      }
    }
    const commit = headOf(path);
    if (child.state === "closed") this.tasks.agentLinkFinished(task.id, "stoppedByPerson", commit, `the ${open.kind} was closed`);
    else if (child.state === "pending") this.tasks.agentLinkFinished(task.id, "failed", commit, `${open.kind} failed: ${oneLine(child.reason ?? "the agent stopped")}`);
    else if (commit !== open.commit && !linkTaskMayChange(task, child.id)) this.tasks.agentLinkFinished(task.id, "failed", commit, `${open.kind} changed files`);
    else this.tasks.agentLinkFinished(task.id, "passed", commit, undefined, { result: child.result, changed: this.changedTree(task.id, site.projects) });
    this.schedule();
  }

  /** Whether a task's agent may write in the work tree it has: not a review, nor a read-only link. */
  private mayWrite(task: Task): boolean {
    if (task.treeOf !== undefined) return linkTaskMayChange(this.tasks.get(task.treeOf), task.id);
    return task.review === undefined;
  }

  /** Whether the server commits what a task's agent leaves, so the agent is not told to. */
  private serverCommits(task: Task): boolean {
    const chain = task.treeOf === undefined ? task : this.tasks.get(task.treeOf);
    return chain !== undefined && serverCommitLink(chain) !== undefined;
  }

  /** Commits what the agent of a chain's open link left, when the server commits that link's work. */
  private commitForAgent(task: Task, projects: Projects): void {
    const link = serverCommitLink(task);
    if (link !== undefined) commitLeftWork(projects, this.store, task.id, serverCommitMessage(task, link));
  }

  private async forwardAgentReply(id: string, message: TaskMessage): Promise<void> {
    const child = this.tasks.get(id);
    if (child === undefined || child.state === "done" || child.state === "closed") return;
    const offered = child.state === "working" && child.step === "work" && (await this.chats.get(id)) !== undefined;
    // Stored on the link before its agent is waited for: the person was already told the reply is in.
    const replied = this.tasks.reply(id, message.text, { offered, sender: message.sender });
    // A task's messages only grow, so the index stays this message's.
    const at = replied.messages.length - 1;
    if (replied.messages[at]?.offered !== true) return;
    let taken = false;
    try {
      taken = await this.chats.deliver(id, message.text, { sender: message.sender });
    } finally {
      this.tasks.settleOffer(id, at, taken);
    }
  }

  private changedTree(id: string, projects: Projects): boolean {
    const made = filesExecMade(this.store, projects.projectPath, id);
    return taskChangedTree(projects.projectPath, projects.settings(), id, made);
  }

  private openAgentLink(task: Task, projects: Projects): void {
    const link = taskLinks(task).find((item) => item.state === "open");
    const next = nextLinkToRun(task);
    if (link === undefined || next?.ownTask !== true || link.taskId !== undefined) return;
    try {
      this.tasks.closeLinkTasks(task.id, link.id);
      const commit = headOf(projects.worktreePath(task.id));
      if (commit === undefined || next.link.queue === undefined || next.link.brief === undefined) throw new Error("missing link settings");
      const previous = taskLinks(task).findLast((item) => item.state === "passed" && item.taskId !== undefined);
      const result = previous?.taskId === undefined ? undefined : this.tasks.get(previous.taskId)?.result;
      const existing = this.tasks.get(link.id);
      if (existing !== undefined && existing.treeOf !== task.id) throw new Error("task id already exists");
      const failure = task.lastFailure === undefined ? undefined : this.failureText(task, { kind: "project", projects });
      const message = task.chainRun !== undefined
        ? linkTaskText(task, { again: existing !== undefined, commit, failure })
        : [task.openerText ?? task.messages[0]?.text ?? "", result, `Commit: ${commit}`].filter((part) => part !== undefined && part.length > 0).join("\n\n");
      // A link entered again goes on in its own chat. One that is not done got its message before a restart.
      const again = existing?.state === "done" ? this.tasks.moveChain(existing.id, "tasks:link-again", (at, now) => linkTaskAgain(at, message, now)) : existing;
      const child = again ?? projects.openTask({ id: link.id, owner: task.owner, opener: task.opener, title: `${link.kind} of ${task.title ?? task.id}`, message, sender: { type: "server" }, treeOf: task.id, brief: next.link.brief, rules: { queue: next.link.queue } });
      this.tasks.agentLinkStarted(task.id, child.id, commit);
      this.schedule();
    } catch {
      this.tasks.agentLinkFinished(task.id, "failed", undefined, `${link.kind} could not be opened`);
    }
  }

  private reviewChanged(task: Task): void {
    if (task.review === undefined) return;
    if (task.state === "done") {
      this.finishReview(task);
      return;
    }
    if (task.reviewAutomatic !== true || task.reviewCancelled === true) return;
    if (task.state === "closed") {
      this.releaseReviewed(task, "the review was closed");
      return;
    }
    if (task.state === "pending") {
      const why = task.reason === undefined ? "the review stopped" : oneLine(task.reason);
      this.releaseReviewed(task, `review failed: ${why}`);
    }
  }

  private latestAutomaticReview(reviewed: Task): Task | undefined {
    let latest: Task | undefined;
    for (const candidate of this.tasks.list({ owner: reviewed.owner })) {
      if (candidate.review?.of !== reviewed.id || candidate.reviewAutomatic !== true) continue;
      if (latest === undefined || newerReviewTask(candidate, latest)) latest = candidate;
    }
    return latest;
  }

  private releaseReviewed(reviewTask: Task, reason: string): void {
    const of = reviewTask.review?.of;
    if (of === undefined) return;
    const reviewed = this.tasks.get(of);
    if (reviewed === undefined || reviewed.state !== "working" || reviewed.step !== "review") {
      return;
    }
    if (!waitsForReview(reviewed, reviewTask.id)) return;
    const latest = this.latestAutomaticReview(reviewed);
    if (latest !== undefined && latest.id !== reviewTask.id) return;
    this.tasks.reviewWait(reviewed.id, reason);
    this.schedule();
  }

  /** The end of a chain: it merges by itself when its rules say so, or waits to be accepted. */
  private endChain(task: Task, projects: Projects): void {
    const settings = projects.settings();
    const reviewed = hasReviewLink(task);
    if (!endsByItself(task, settings)) {
      if (reviewed) this.tasks.reviewWait(task.id, "review is clean");
      return;
    }
    const listed = filesOnlyPersonAccepts(
      settings,
      taskChangedFiles(projects.projectPath, settings, task.id),
    );
    if (listed.length > 0) {
      this.tasks.reviewWait(
        task.id,
        `changes files only the person accepts: ${listed.slice(0, 3).join(", ")}`,
      );
      return;
    }
    try {
      acceptProjectTask(this.tasks, projects.projectPath, task.id, "server");
    } catch (error) {
      const why = oneLine(messageOf(error));
      this.tasks.reviewWait(task.id, reviewed ? `could not accept after review: ${why}` : `waiting for review: ${why}`);
      return;
    }
    const review = reviewed ? this.latestAutomaticReview(task) : undefined;
    if (review !== undefined) this.chats.note(task.id, `Accepted after review ${review.id}.`);
    this.schedule();
  }

  /** Opens the review of a chain's review link; one that cannot be opened waits for the person. */
  private openReview(task: Task): void {
    const projects = (this.retiredTasks.get(task.id) ?? this.byId.get(task.owner.id))?.projects;
    if (projects === undefined) return;
    try {
      this.reviewChanged(openReviewLink(projects, task));
    } catch (error) {
      this.log(`review of task ${task.id} failed: ${messageOf(error)}`);
      this.tasks.reviewWait(task.id, "review could not be opened");
    }
    this.schedule();
  }

  private maybeOpenReview(task: Task): void {
    if (reviewLinkToOpen(task) !== undefined) {
      this.openReview(task);
      return;
    }
    if (task.state !== "pending" || !isWaitingReason(task.reason)) return;
    if (task.owner.type !== "project") return;
    const served = this.retiredTasks.get(task.id) ?? this.byId.get(task.owner.id);
    if (served === undefined) return;
    if (task.chainRun !== undefined && task.proposed !== true && atChainEnd(task)) {
      this.endChain(task, served.projects);
      return;
    }
    // The fixed steps open their review once the check passed. So does a chain stored
    // waiting at its review, from before a chain began its review link itself.
    const link = currentLink(task);
    if (task.chainRun !== undefined ? link?.reviews !== true : task.changed === false || task.head < 1 || task.checked !== task.head) return;
    const settings = served.projects.settings();
    const queue = link?.queue ?? settings.review?.queue;
    if (queue === undefined) return;
    const rangeResult = taskReviewRange(served.projects.projectPath, settings, task.id);
    if (rangeResult.kind === "no-commit") return;
    if (rangeResult.kind === "no-merge-base") {
      this.log(
        `review of task ${task.id} has no merge base with ${settings.mainBranch}: ${rangeResult.detail}`,
      );
      return;
    }
    const range = rangeResult.range;
    const commit = range.commit;
    const opened = task.chainRun === undefined && this.tasks.list({ owner: task.owner }).some(
      (candidate) =>
        candidate.review?.of === task.id &&
        (candidate.review.commit === commit ||
          sameTaskChange(
            served.projects.projectPath,
            settings,
            candidate.review.commit,
            commit,
          )),
    );
    if (opened) return;
    const previous = latestReview(this.tasks, task)?.review?.commit;
    const reviewTask = served.projects.openTask({
      owner: task.owner,
      opener: task.opener,
      title: `Review of ${task.title ?? task.id}`,
      message: `Please review this task's whole change against its brief and messages (task ${task.id}).\n\n${reviewRangeText(range, previous)}\n\n${reviewInstructionsText(task)}`,
      sender: { type: "server" },
      review: { of: task.id, commit },
      reviewAutomatic: true,
      reviewSeries: task.reviewSeries ?? 0,
      rules: { queue },
    });
    try {
      this.tasks.reviewStarted(task.id, reviewTask.id);
    } catch (error) {
      try {
        this.tasks.close(reviewTask.id);
      } catch {
        // The task was never left in review; the failed review is harmless.
      }
      throw error;
    }
    this.schedule();
  }

  private finishReview(task: Task): void {
    if (task.review === undefined || task.state !== "done") return;
    const served = this.retiredTasks.get(task.id) ?? this.byId.get(task.owner.id);
    if (served === undefined) return;
    const settings = served.projects.settings();
    const review = settings.review;
    const parsed = parseFindingsBlock(task.result ?? "");
    if (task.reviewHandled !== true) this.tasks.reviewFinished(task.id, parsed);
    const findings = task.reviewHandled === true ? task.findings : parsed;
    if (task.reviewAutomatic !== true) return;
    if (task.reviewCancelled === true) {
      this.releaseReviewed(task, WAITING_FOR_ACCEPTANCE);
      return;
    }
    const reviewed = this.tasks.get(task.review.of);
    if (reviewed === undefined) return;
    const inReview = reviewed.state === "working" && reviewed.step === "review";
    // A chain that waits has gone on from this review: its own end decides (`endChain`).
    const legacyPending =
      reviewed.chainRun === undefined &&
      reviewed.state === "pending" && isWaitingReason(reviewed.reason);
    if ((!inReview && !legacyPending) || !waitsForReview(reviewed, task.id)) return;
    const latest = this.latestAutomaticReview(reviewed);
    if (latest === undefined || latest.id !== task.id) return;
    if (findings === undefined) {
      this.tasks.reviewWait(reviewed.id, "review gave no findings");
      return;
    }
    const majors = findings.filter(
      (finding) => finding.severity === "critical" || finding.severity === "major",
    );
    if (majors.length === 0 && reviewed.chainRun !== undefined && inReview) {
      this.tasks.moveChain(reviewed.id, "tasks:review-passed", (at, now) => linkPassed(at, now));
      this.schedule();
      return;
    }
    if (majors.length === 0) {
      if (review === undefined) {
        this.tasks.reviewWait(reviewed.id, "review is clean");
        return;
      }
      const projectPath = served.projects.projectPath;
      const commit = taskCommit(projectPath, reviewed.id);
      if (
        reviewed.owner.type === "project" &&
        commit !== undefined &&
        sameTaskChange(projectPath, settings, task.review.commit, commit) &&
        reviewed.head > 0 &&
        reviewed.checked === reviewed.head
      ) {
        const listed = filesOnlyPersonAccepts(
          settings,
          taskChangedFiles(projectPath, settings, reviewed.id),
        );
        if (listed.length > 0) {
          this.tasks.reviewWait(
            reviewed.id,
            `changes files only the person accepts: ${listed.slice(0, 3).join(", ")}`,
          );
          return;
        }
        try {
          acceptProjectTask(this.tasks, projectPath, reviewed.id, "server");
        } catch (error) {
          this.tasks.reviewWait(
            reviewed.id,
            `could not accept after review: ${oneLine(messageOf(error))}`,
          );
          return;
        }
        this.chats.note(reviewed.id, `Accepted after review ${task.id}.`);
        this.schedule();
        return;
      }
      this.tasks.reviewWait(reviewed.id, "review is clean");
      return;
    }
    const majorRounds = this.tasks
      .list({ owner: task.owner })
      .filter(
        (candidate) =>
          candidate.review?.of === reviewed.id &&
          candidate.reviewAutomatic === true &&
          (candidate.reviewSeries ?? 0) === (reviewed.reviewSeries ?? 0) &&
          candidate.reviewCancelled !== true &&
          candidate.findings?.some(
            (finding) => finding.severity === "critical" || finding.severity === "major",
          ) === true,
      ).length;
    if (reviewed.chainRun === undefined && review === undefined) {
      this.tasks.reviewWait(
        reviewed.id,
        `review found major problems ${majorRounds} times`,
      );
      return;
    }
    if (reviewed.chainRun === undefined && majorRounds >= returnLimit(settings, 0)) {
      this.tasks.reviewWait(
        reviewed.id,
        `review found major problems ${majorRounds} times`,
      );
      return;
    }
    const lines = majors
      .slice(0, MAX_FINDINGS_PER_REPLY)
      .map(
        (finding) =>
          `${findingField(finding.severity)} ${findingField(finding.file)}:${findingField(String(finding.line))}: ${findingField(finding.summary)} Fix: ${findingField(finding.fix)}`,
      );
    const header = `These are findings from the review of task ${reviewed.id}:`;
    const text = `${header}\n${lines.join("\n")}`;
    if (reviewed.chainRun !== undefined && inReview) {
      const reason = `review found major problems ${majorRounds} times`;
      this.tasks.moveChain(reviewed.id, "tasks:review-returned", (at, now, limit) => chainFailed(at, { text, reason }, now, limit));
    } else {
      this.tasks.reply(reviewed.id, text, { sender: { type: "server" } });
    }
    this.schedule();
  }

  /** Starts every queued task that can start now (ADR 0002 D8). */
  private schedule(): void {
    if (this.scheduling || this.closed) return;
    this.scheduling = true;
    queueMicrotask(() => {
      this.scheduling = false;
      if (this.closed) return;
      for (const project of this.served) {
        try {
          this.tasks.startQueued(undefined, {
            owner: { type: "project", id: project.id },
            prepare: project.projects.settings().prepare.length > 0,
          });
        } catch (error) {
          this.log(`starting queued tasks of ${project.id} failed: ${messageOf(error)}`);
        }
      }
      for (const bot of this.botsList()) {
        try {
          this.tasks.startQueued(undefined, { owner: { type: "bot", id: bot.id } });
        } catch (error) {
          this.log(`starting queued tasks of bot ${bot.id} failed: ${messageOf(error)}`);
        }
      }
    });
  }

  private siteFor(task: Task): Site | undefined {
    if (task.owner.type === "bot") {
      const bot = this.botOf(task.owner.id);
      return bot === undefined ? undefined : { kind: "bot", bot };
    }
    const served = this.retiredTasks.get(task.id) ?? this.byId.get(task.owner.id);
    return served === undefined ? undefined : { kind: "project", projects: served.projects };
  }

  private drive(id: string): void {
    if (this.closed || this.drivers.has(id)) return;
    const task = this.tasks.get(id);
    if (task === undefined || task.state !== "working" || task.step === "review") return;
    const open = taskLinks(task).find((link) => link.state === "open" && link.taskId !== undefined);
    if (task.step === "work" && open?.taskId !== undefined) {
      const child = this.tasks.get(open.taskId);
      if (child === undefined) this.tasks.agentLinkFinished(id, "failed", undefined, `${open.kind} could not be opened`);
      else this.agentLinkChanged(child);
      return;
    }
    const site = this.siteFor(task);
    if (site === undefined) return;
    const run = this.steps(id, site)
      .catch((error: unknown) => {
        if (this.closed) return;
        this.log(`task ${id} failed: ${messageOf(error)}`);
        if (this.tasks.get(id)?.state === "working") {
          this.tasks.stepFailed(id, `step failed: ${messageOf(error)}`);
        }
      })
      .finally(() => {
        this.drivers.delete(id);
        // A change that came while this driver was ending.
        if (this.tasks.get(id)?.state === "working") this.drive(id);
        else {
          const ended = this.tasks.get(id);
          this.cleanupTask(id);
          if (ended?.review !== undefined) this.cleanupTask(ended.review.of);
          if (ended?.treeOf !== undefined) this.cleanupTask(ended.treeOf);
          this.retiredTasks.delete(id);
        }
      });
    this.drivers.set(id, run);
  }

  private async steps(id: string, driven: Site): Promise<void> {
    for (;;) {
      // A bot changed meanwhile gives this round its new settings.
      const site: Site =
        driven.kind === "bot" ? { kind: "bot", bot: this.botOf(driven.bot.id) ?? driven.bot } : driven;
      const task = this.tasks.get(id);
      if (this.closed || task === undefined || task.state !== "working" || task.step === "review") return;
      if (task.step === "work" && site.kind === "project" && nextLinkToRun(task)?.ownTask === true) {
        this.openAgentLink(task, site.projects);
        return;
      }
      await this.ensureChat(task, site);
      // The task may have changed while the chat was read.
      const current = this.tasks.get(id);
      if (this.closed || current?.state !== "working" || current.step === "review") return;
      if (current.step === "prepare") {
        if (site.kind === "bot") this.tasks.finishPrepare(current.id, current.prepareRun);
        else await this.prepare(current, site.projects);
      } else if (current.step === "work") await this.work(current, site);
      else if (current.step === "check") await this.tasks.runChecks(id);
      else if (site.kind === "project") await this.merge(current, site.projects);
      else this.tasks.completeMerge(current.id);
    }
  }

  /** The folder a task's agent works in: a review works in the reviewed task's. */
  private folderOf(task: Task, site: Site): string {
    if (site.kind === "bot") return site.bot.folder;
    return site.projects.worktreePath(task.review?.of ?? task.treeOf ?? task.id);
  }

  private agentOf(task: Task, site: Site): string {
    const agent =
      task.agent ?? (site.kind === "bot" ? site.bot.agent : this.adapters[0]?.name);
    if (agent === undefined || !this.adapters.some((adapter) => adapter.name === agent)) {
      throw new Error(`there is no agent "${agent ?? ""}" here`);
    }
    return agent;
  }

  private async ensureChat(task: Task, site: Site): Promise<void> {
    // A chain's check, and a check that holds no place, has no agent: the chat stays as its last work had it.
    const agentless = task.chainRun !== undefined ? task.step !== "work" : task.step === "check" && task.agent === undefined;
    if (agentless && (await this.chats.get(task.id)) !== undefined) return;
    const model = this.tasks.modelOf(task);
    const input = {
      agent: this.agentOf(task, site),
      folder: this.folderOf(task, site),
      access:
        site.kind === "bot"
          ? botAccessProfile(site.bot, true, this.home, this.botsList())
          : withHomeFilesProtected(taskAccess(site.projects.settings(), task.review === undefined && !this.mayWrite(task)), this.home),
      ...(model === undefined ? {} : { model }),
    };
    if ((await this.chats.get(task.id)) === undefined) this.chats.open({ id: task.id, ...input });
    else this.chats.configure(task.id, input);
  }

  private async prepare(task: Task, project: Projects): Promise<void> {
    if (task.review !== undefined || task.treeOf !== undefined) {
      this.tasks.finishPrepare(task.id, task.prepareRun);
      return;
    }
    const stop = new AbortController();
    this.prepareStops.set(task.id, stop);
    try {
      const outcome = await project.runPrepare(task.id, AbortSignal.any([this.stopController.signal, stop.signal]));
      if (outcome.kind === "nothing") this.chats.note(task.id, outcome.answer ?? "nothing to do");
    } finally {
      this.prepareStops.delete(task.id);
    }
  }

  /** Keeps the commit the chain's own link begins on, before its agent runs. */
  private recordLinkStart(id: string, path: string, projects: Projects): void {
    const head = headOf(path);
    if (head === undefined) return;
    const main = baseRef(resolveRemote(projects.projectPath, projects.settings()));
    this.tasks.ownLinkStarted(id, head, isAncestor(path, head, main));
  }

  private async work(task: Task, site: Site): Promise<void> {
    const id = task.id;
    let commit: string | undefined;
    if (site.kind === "project") {
      const worktree = site.projects.ensureWorktree(task.review?.of ?? task.treeOf ?? id, {
        // A first round with no prepare step makes the worktree from the latest main.
        fetch: task.review === undefined && task.treeOf === undefined && task.head === 0,
        mergeMain: false,
      });
      if (worktree.kind !== "ready") throw new Error(worktree.message);
      if (task.review === undefined && task.treeOf === undefined) this.recordLinkStart(id, worktree.path, site.projects);
      if (task.review !== undefined) {
        commit =
          headOf(worktree.path) ??
          commitOf(site.projects.projectPath, task.review.commit);
      } else if (task.treeOf !== undefined || taskLinks(task).some((link) => link.taskId !== undefined && link.state === "passed")) {
        commit = headOf(worktree.path);
      }
    }

    const agent = this.agentOf(task, site);
    const record = readRecord(this.store, id);
    const stoppedByServer = this.store.get(RUN_STOP_OBJECT_TYPE, id) !== undefined;
    if (stoppedByServer) this.store.remove(RUN_STOP_OBJECT_TYPE, id, "tasks:run-stop");
    const messages = (await this.chats.get(id))?.messages ?? [];
    const at = site.kind === "project" ? this.agentNodeOf(task, site.projects) : undefined;
    const lastSession = sessionOf(messages);
    // A session goes on only on the machine it is on.
    let session = lastSession !== undefined && sessionIsOn(lastSession, at?.name) ? lastSession : undefined;
    const unanswered = unansweredMessages(messages);
    const fresh = unsent(task, record);
    const failures = task.failures ?? 0;
    const failed = task.lastFailure !== undefined && failures > (record?.failures ?? 0);
    const news = fresh.length > 0 || failed;
    // Kept until a round of this task ends well, so a failed resume is seen.
    const restarted = this.restarted.has(id);
    let again = false;
    let continues = 0;
    let retries = record?.retries ?? 0;
    let retryReply = record?.retryReply;
    let retryAt = record?.retryAt;
    let networkContinue = false;
    const reply =
      record === undefined
        ? undefined
        : messages.findLast(
            (item) => item.role === "agent" && item.replyTo?.includes(record.posted) === true,
          );
    if (reply !== undefined && reply.failed !== true) {
      retries = 0;
      retryReply = undefined;
      retryAt = undefined;
    }
    if (record?.retryReply !== undefined && record.retryAt === undefined) {
      if (
        reply?.id === record.retryReply &&
        reply.failed === true &&
        reply.retryable === true
      ) {
        networkContinue = true;
      }
    }

    if (!news && unanswered.length === 0 && record !== undefined && record.head === task.head) {
      if (reply !== undefined && reply.failed !== true) {
        if (
          record.continues !== 0 ||
          record.retries !== 0 ||
          record.retryAt !== undefined ||
          record.retryReply !== undefined
        ) {
          writeRecord(this.store, id, {
            ...record,
            continues: 0,
            retries: 0,
            retryAt: undefined,
            retryReply: undefined,
          });
        }
        this.restarted.delete(id);
        if (site.kind === "project") this.commitForAgent(task, site.projects);
        const doneCommit =
          site.kind === "project" ? taskCommit(site.projects.projectPath, id) : undefined;
        this.tasks.finishWork(id, {
          result: reply.text.length > 0 ? reply.text : undefined,
          ...(doneCommit === undefined ? {} : { commit: doneCommit }),
          ...(task.review === undefined && task.treeOf === undefined ? {} : { changed: false }),
          ...(site.kind !== "project" || (task.chainRun === undefined && (task.review !== undefined || task.treeOf !== undefined))
            ? {}
            : { changed: this.changedTree(id, site.projects) }),
        });
        return;
      }
      if (reply !== undefined) {
        if (
          reply.failureReason === "cancelled" &&
          (stoppedByServer || record.continues < MAX_CONTINUES)
        ) {
          continues = stoppedByServer ? record.continues : record.continues + 1;
        } else if (
          reply.failureReason === "failed" &&
          reply.retryable === true &&
          (record.retryReply === reply.id || retries < MAX_NETWORK_RETRIES)
        ) {
          if (record.retryReply === reply.id) {
            retries = record.retries;
            retryReply = record.retryReply;
            if (record.retryAt !== undefined) {
              retryAt = record.retryAt;
              const why = await this.waitForRetry(id, retryAt);
              const current = this.tasks.get(id);
              if (why === "stopped" || this.closed || current?.state !== "working") return;
              retryAt = undefined;
              writeRecord(this.store, id, {
                ...record,
                continues,
                retries,
                retryReply,
                retryAt: undefined,
              });
              return;
            }
            retryAt = undefined;
            networkContinue = true;
          } else {
            retries = (record.retries ?? 0) + 1;
            retryReply = reply.id;
            const waitMs =
              NETWORK_RETRY_WAIT_MS[retries - 1] ??
              NETWORK_RETRY_WAIT_MS[NETWORK_RETRY_WAIT_MS.length - 1] ??
              0;
            retryAt = this.nowMs() + waitMs;
            writeRecord(this.store, id, { ...record, continues, retries, retryReply, retryAt });
            const why = await this.waitForRetry(id, retryAt);
            const current = this.tasks.get(id);
            if (why === "stopped" || this.closed || current?.state !== "working") return;
            retryAt = undefined;
            writeRecord(this.store, id, {
              ...record,
              continues,
              retries,
              retryReply,
              retryAt: undefined,
            });
            return;
          }
        } else if (restarted && reply.text.length === 0 && session !== undefined) {
          // The agent could not resume its session: start again from the record.
          again = true;
          this.restarted.delete(id);
        } else {
          if (
            record.continues !== 0 ||
            record.retries !== 0 ||
            record.retryAt !== undefined ||
            record.retryReply !== undefined
          ) {
            writeRecord(this.store, id, {
              ...record,
              continues: 0,
              retries: 0,
              retryAt: undefined,
              retryReply: undefined,
            });
          }
          const detail = reply.failureMessage === undefined ? "" : `: ${reply.failureMessage}`;
          this.tasks.stepFailed(id, `the agent stopped (${reply.failureReason ?? "failed"})${detail}`);
          return;
        }
      }
    }

    let node: AgentNode | undefined;
    if (at !== undefined && site.kind === "project") {
      if (agent !== NODE_AGENT) throw new Error(nodeRunsOnlyPi(at));
      const opened = await this.openOnNode(task, site.projects, at, commit, session);
      if (opened === undefined) return;
      node = opened.node;
      if (opened.sessionLost) session = undefined;
    }

    // Messages still unanswered are answered first, in the session they can
    // resume; without one, only a first round holds everything recorded.
    const answeredBefore = messages.some((item) => item.role === "agent");
    let posted = record?.posted ?? "";
    let sent = record?.sent ?? 0;
    const changedAgent = record !== undefined && record.agent !== agent;
    const full = again || changedAgent || session === undefined;
    const run = unanswered.length > 0 && !news && !changedAgent && (session !== undefined || !answeredBefore);
    if (!run) {
      const start = record?.sent ?? 0;
      const sources = full
        ? task.messages
            .map((item, index) => ({ item, index }))
            .filter(({ item }) => item.note !== true)
        : task.messages
            .map((item, index) => ({ item, index }))
            .slice(start)
            .filter(({ item }) => item.note !== true && item.delivered !== true);
      // Keep one joined message when the sender is the same; only different
      // senders need separate messages so read_task reports each one.
      const senderKey = (sender: TaskMessage["sender"]): string =>
        sender === undefined || sender.type === "person"
          ? "person"
          : sender.type === "session"
            ? `session:${sender.id}`
            : "server";
      const posts: {
        text: string;
        sender?: TaskMessage["sender"];
        appended?: string;
        indices: number[];
      }[] = [];
      for (const { item, index } of sources) {
        const last = posts[posts.length - 1];
        // A person's line that may name a skill stays the start of its own message, where it is read.
        const typedLine = task.owner.type === "bot" && senderKey(item.sender) === "person" && item.text.startsWith("/");
        if (last !== undefined && !typedLine && senderKey(last.sender) === senderKey(item.sender)) {
          last.text = `${last.text}\n\n---\n\n${item.text}`;
          last.indices.push(index);
        } else {
          posts.push({
            text: item.text,
            indices: [index],
            ...(item.sender === undefined ? {} : { sender: item.sender }),
          });
        }
      }
      const trailing: string[] = [];
      // A new session is told of the last failure again.
      if (failed || (full && task.lastFailure !== undefined)) {
        trailing.push(this.failureText(task, site));
      }
      if (networkContinue) trailing.push(NETWORK_CONTINUE_PROMPT);
      if (full && record === undefined && task.treeOf === undefined) {
        const previous = taskLinks(task).findLast((item) => item.state === "passed" && item.taskId !== undefined);
        const result = previous?.taskId === undefined ? undefined : this.tasks.get(previous.taskId)?.result;
        if (previous !== undefined && result !== undefined) trailing.push(`${previous.kind}:\n${result}`);
        if (previous !== undefined && commit !== undefined) trailing.push(`Commit: ${commit}`);
      }
      if (posts.length === 0) {
        posts.push({
          text: trailing.shift() ?? CONTINUE_PROMPT,
          sender: { type: "server" },
          indices: [],
        });
      }
      // Only a new session reads from the start: what is committed afterwards,
      // or before it goes on, may never be read, so the record keeps this one.
      if (full && commit !== undefined && task.review !== undefined) this.tasks.reviewRead(id, commit);
      if (full && site.kind === "project") {
        trailing.push(
          this.mayWrite(task)
            ? this.serverCommits(task) ? SERVER_COMMITS_LINE : COMMIT_LINE
            : `Read only: change no file. The commit to review is ${commit ?? task.review?.commit ?? ""}.`,
        );
      }
      if (trailing.length > 0) {
        const last = posts[posts.length - 1];
        if (last !== undefined) last.appended = trailing.join("\n\n---\n\n");
      }
      for (const [index, post] of posts.entries()) {
        const message = await this.chats.post(
          id,
          {
            text: post.text,
            ...(index === posts.length - 1 && full && lastSession !== undefined
              ? { newSession: true }
              : {}),
          },
          {
            ...(post.sender === undefined ? {} : { sender: post.sender }),
            ...(post.appended === undefined ? {} : { appended: post.appended }),
          },
        );
        posted = message.id;
      }
      for (const post of posts) {
        const target = post.indices.at(-1) ?? task.messages.length - 1;
        const added =
          post.indices.length === 0
            ? [post.text, post.appended].filter((part) => part !== undefined).join("\n\n---\n\n")
            : post.appended;
        if (target >= 0 && added !== undefined && added.length > 0) {
          this.tasks.recordAdded(id, target, added);
        }
      }
      sent = task.messages.length;
    } else if (posted === "") {
      posted = unanswered.at(-1)?.id ?? "";
      sent = task.messages.length;
    }
    writeRecord(this.store, id, {
      sent,
      failures,
      head: task.head,
      agent,
      posted,
      continues,
      retries,
      ...(retryReply === undefined ? {} : { retryReply }),
      ...(retryAt === undefined ? {} : { retryAt }),
    });

    // The task may have changed while the message was stored.
    const current = this.tasks.get(id);
    if (
      this.closed ||
      current?.state !== "working" ||
      current.step !== "work" ||
      unsent(current, readRecord(this.store, id)).length > 0
    ) {
      return;
    }
    this.rounds.set(id, sent);
    if (node !== undefined) this.nodeRounds.set(id, node);
    try {
      await this.chats.run(id);
    } catch (error) {
      // The chat holds the failed reply; the next pass reads it.
      this.log(`the reply of task ${id} failed: ${messageOf(error)}`);
      if (unansweredMessages((await this.chats.get(id))?.messages ?? []).length > 0) throw error;
    } finally {
      this.rounds.delete(id);
      const ended = this.nodeRounds.delete(id) ? this.tasks.get(id) : undefined;
      if (ended?.state === "closed" || ended?.state === "done") this.dropNodeFolders(ended);
    }
  }

  /** The worker node a task's agent runs on, when its queue names one. */
  private agentNodeOf(task: Task, projects: Projects): QueueNode | undefined {
    return agentQueueNode(projects.settings(), task.rules.queue);
  }

  /**
   * The tasks of a project whose folders a worker node keeps: those that have
   * not ended, those whose round still ends, and those whose work from a node
   * is still under its git ref here.
   */
  private keptOnNodes(owner: Task["owner"], projectPath: string): readonly string[] {
    // One whose round still ends has work there to bring back.
    const open = this.tasks
      .list({ owner })
      .filter((task) => (task.state !== "done" && task.state !== "closed") || this.nodeRounds.has(task.id));
    // A chain's link that writes works in the chain's own folder; a review or a link that only reads has one of its own.
    const kept = new Set(open.flatMap((task) => (task.treeOf !== undefined && this.mayWrite(task) ? [task.id, task.treeOf] : [task.id])));
    const prefix = keptWorkRef("");
    const refs = git(projectPath, ["for-each-ref", "--format=%(refname)", prefix]);
    for (const ref of refs.ok ? refs.out.split("\n").filter((line) => line.startsWith(prefix)) : []) {
      const id = ref.slice(prefix.length);
      if (kept.has(id)) continue;
      kept.add(id);
      if (this.saidKeptRefs.has(ref)) continue;
      this.saidKeptRefs.add(ref);
      this.log(`task ${id}: its folder on a worker node stays, as ${ref} still holds work from there`);
    }
    return [...kept];
  }

  /** Remembers that a project has had work on a node, so the node is told what to keep whenever it connects. */
  private noteNodeProject(node: string, project: string, path: string): void {
    const id = `${node}:${nodeTasksKey(path)}:${project}`;
    if (this.store.get(NODE_PROJECT_TYPE, id) === undefined) {
      this.store.put(NODE_PROJECT_TYPE, id, { node, project, path }, "tasks:node-project");
    }
  }

  /**
   * A node connected: tells it which folders stay, for each project that has
   * had work there or names it now, also one that is served no more.
   */
  private keepOnConnected(node: string): void {
    if (this.closed) return;
    // Two ids may share a folder on the node, which is named after the path: one list holds both.
    const projects = new Map<string, Set<string>>();
    const add = (path: string, id: string): void => {
      projects.set(path, (projects.get(path) ?? new Set()).add(id));
    };
    let cursor: string | undefined;
    do {
      const page = this.store.list(NODE_PROJECT_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
      for (const { data } of page.objects) {
        const { node: named, project, path } = data;
        if (named === node && typeof project === "string" && typeof path === "string") add(path, project);
      }
      cursor = page.next;
    } while (cursor !== undefined);
    for (const served of this.served) {
      const queues = Object.values(served.projects.settings().queues);
      if (queues.some((queue) => queue.workerNode === node)) add(served.projects.projectPath, served.id);
    }
    for (const [path, ids] of projects) {
      try {
        const kept = [...ids].flatMap((id) => this.keptOnNodes({ type: "project", id }, path));
        this.nodes?.agents?.(node).keep(nodeTasksKey(path), kept.map(nodeTaskKey));
      } catch (error) {
        this.log(`worker node ${node}: could not say which folders of ${path} stay: ${messageOf(error)}`);
      }
    }
  }

  private dropNodeFolders(task: Task): void {
    const site = this.siteFor(task);
    if (site?.kind !== "project") return;
    keepOnNodes(this.nodes, site.projects.settings(), site.projects.projectPath, () => this.keptOnNodes(task.owner, site.projects.projectPath));
  }

  /** Waits for the worker node and brings it the task's work; undefined when the task no longer waits for it. */
  private async openOnNode(
    task: Task,
    projects: Projects,
    at: QueueNode,
    commit: string | undefined,
    session: string | undefined,
  ): Promise<{ readonly node: AgentNode; readonly sessionLost: boolean } | undefined> {
    const folder = this.mayWrite(task) ? (task.treeOf ?? task.id) : undefined;
    const work = folder === undefined ? commit : { path: projects.worktreePath(folder), branch: workBranch(folder) };
    if (work === undefined) throw new Error("the task has no commit to work on");
    this.noteNodeProject(at.name, task.owner.id, projects.projectPath);
    const wait = new AbortController();
    this.nodeWaits.set(task.id, wait);
    try {
      const opened = await openTaskOnNode({
        at,
        projectPath: projects.projectPath,
        settings: projects.settings(),
        folder: folder ?? task.id,
        work,
        session,
        kept: () => this.keptOnNodes(task.owner, projects.projectPath),
        nodes: this.nodes,
        clock: this.timerClock,
        signal: AbortSignal.any([this.stopController.signal, wait.signal]),
        onWait: (reason) => this.tasks.workWaits(task.id, reason),
        onStart: () => this.tasks.workWaits(task.id, undefined),
        prepare: (tree, run, signal) => projects.prepareOnNode(task.id, tree, run, signal),
      });
      if (opened.kind === "failed") throw new Error(opened.reason);
      const current = this.tasks.get(task.id);
      if (opened.kind === "cancelled" || this.closed || current?.state !== "working" || current.step !== "work") return undefined;
      return opened;
    } finally {
      this.nodeWaits.delete(task.id);
    }
  }

  private failureText(task: Task, site: Site): string {
    const exec = failedExecLink(task);
    const tail =
      site.kind !== "project"
        ? undefined
        : exec === undefined
          ? latestCheck(this.store, site.projects.projectPath, task.id)?.logTail
          : site.projects.linkOutput(task, exec);
    const log =
      tail === undefined || tail.length === 0
        ? ""
        : `\n\nThe end of the log:\n${tail.slice(-FAILURE_LOG_CHARS)}`;
    const failure = task.lastFailure ?? "no reason";
    return `${exec === undefined ? `The checks failed: ${failure}` : failure}. ${this.serverCommits(task) ? "Fix it." : "Fix it and commit."}${log}`;
  }

  private async merge(task: Task, project: Projects): Promise<void> {
    let merged: Task;
    try {
      merged = await this.tasks.runMerge(task.id);
    } catch (error) {
      if (!this.closed && this.tasks.get(task.id)?.state === "working") {
        this.tasks.stepFailed(task.id, `merge failed: ${messageOf(error)}`);
      }
      return;
    } finally {
      this.schedule();
    }
    if (merged.state !== "done") return;
    const main = project.settings().mainBranch;
    this.chats.note(
      task.id,
      merged.unchecked === merged.head
        ? `Merged into ${main} without passing its checks.`
        : `Merged into ${main}.`,
    );
  }
}

/** Opens the runner: the home's projects, their tasks and the agents' chats. */
export function openRunner(options: RunnerOptions): Runner {
  return new TaskRunner(options);
}
