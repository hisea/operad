/** What the runner is opened with and what it answers; the parts of the runner read these too. */

import type { SecretMask } from "../chats/secret-mask.ts";
import type { AgentAdapter, AgentState, AgentsSettings } from "../agents/index.ts";
import type { Bot, BotEffects, Bots } from "../bots/index.ts";
import type { ChatMcp, ChatSessionTools, Chats } from "../chats/types.ts";
import type { Clock } from "../platform/process-group.ts";
import type { FileWatchOptions } from "../platform/watch.ts";
import type { Projects } from "../projects/projects.ts";
import type { WorkerNodeHost } from "../projects/node-session.ts";
import type { Store } from "../store/index.ts";
import type { Task, TaskAcceptActor, Tasks } from "./types.ts";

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
  /** The home's agent settings: each agent's model and time limits, for all projects. */
  readonly agents?: AgentsSettings | undefined;
  /** The home's bots, or a bot service; without it the bots in the store are used. */
  readonly bots?: Bots | readonly Bot[] | undefined;
  readonly home: string;
  /** Whether this computer has an agent's program; unset, all are here. */
  readonly installed?: ((agent: string) => boolean) | undefined;
  /** An agent's state now, for the queues of the home's default agents. */
  readonly agentState?: ((agent: string) => AgentState) | undefined;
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
  /** A reply to a task: stored when this resolves, and offered to its running session. */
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
  /** Resolves when every trigger's run that is going has ended. */
  triggersSettled(): Promise<void>;
  /** Stops running commands and sessions without recording them as failed. */
  stop(): Promise<void>;
}
