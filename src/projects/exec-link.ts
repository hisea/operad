/**
 * Runs an exec link's commands in its chain's work tree, or in a worker node's
 * tree when the link's queue names one (ADR 0002 D8, D9).
 */

import type { Clock } from "../platform/index.ts";
import { execStartCommit, workTreeLink } from "../tasks/exec-link.ts";
import type { CheckRunResult, CheckWaitHooks, Task } from "../tasks/types.ts";
import { acquireCheckPlace, checkQueueOf, releaseCheckPlace } from "./check-queue.ts";
import {
  runCheckCommands,
  runPrepareCommands,
  type CommandOutcome,
  type RunLinePayload,
} from "./commands.ts";
import { headOf } from "./git.ts";
import { projectLogDirectoryFor } from "./log.ts";
import { acquireWorkerPlace } from "./node-check.ts";
import type { WorkerNodeHost } from "./node-session.ts";
import type { ResolvedProjectSettings } from "./settings.ts";
import { ensureWorktree } from "./worktree.ts";

export interface ExecLinkOptions {
  readonly projectPath: string;
  readonly projectId?: string | undefined;
  readonly settings: ResolvedProjectSettings;
  readonly home: string;
  readonly logDirectory?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly timerClock?: Clock | undefined;
  readonly nodes?: WorkerNodeHost | undefined;
  readonly task: Task;
  readonly signal: AbortSignal;
  readonly wait?: CheckWaitHooks | undefined;
}

/** Where the commands run, and what gives the place back. */
interface ExecPlace {
  readonly tree: string;
  readonly run?: ((payload: RunLinePayload) => Promise<CommandOutcome>) | undefined;
  readonly release: () => void;
}

const CANCELLED: CheckRunResult = { passed: false, reason: "cancelled" };

/** The name of an exec link's log: its task and its number. */
export function execLogName(taskId: string, linkNumber: number): string {
  return `task-${taskId}-l${linkNumber}-check`;
}

/** Takes the place an exec link runs in: none when the settings no longer have its queue. */
async function takePlace(
  options: ExecLinkOptions,
  name: string | undefined,
  tree: string,
  commit: string,
): Promise<ExecPlace | CheckRunResult> {
  const { projectPath, settings, signal, wait } = options;
  const here: ExecPlace = { tree, release: () => undefined };
  const queue = name === undefined ? undefined : checkQueueOf(settings, name);
  if (queue === undefined) return here;
  if (queue.workerNode === undefined) {
    const held = await acquireCheckPlace({
      projectPath,
      queue: queue.queue,
      places: queue.places,
      line: queue.line,
      kind: "task",
      signal,
      ...wait,
    });
    return held ? { tree, release: () => releaseCheckPlace(projectPath, queue.line) } : CANCELLED;
  }
  const ready = await acquireWorkerPlace({
    home: options.home,
    projectPath,
    settings,
    repository: projectPath,
    commit,
    kind: "task",
    queue: queue.queue,
    signal,
    wait,
    timerClock: options.timerClock,
    nodes: options.nodes,
    env: options.env,
  });
  if (ready.kind === "cancelled") return CANCELLED;
  if (ready.kind === "failed") return { passed: false, reason: ready.reason };
  if (ready.kind === "local") return here;
  return { tree: ready.place.tree, run: ready.place.run, release: ready.release };
}

/** Runs the exec link a chain stands at: its commands in order, until one fails. */
export async function runExecLink(options: ExecLinkOptions): Promise<CheckRunResult> {
  const { task, settings, signal } = options;
  const at = workTreeLink(task);
  if (at === undefined) throw new Error(`task "${task.id}" is at no exec link`);
  const worktree = ensureWorktree({
    projectPath: options.projectPath,
    settings,
    taskId: task.id,
    fetch: false,
    mergeMain: false,
  });
  if (worktree.kind !== "ready") throw new Error(worktree.message);
  const commit = execStartCommit(task) ?? headOf(worktree.path);
  if (commit === undefined) throw new Error("the task branch has no commit to check");
  const place = await takePlace(options, at.link.queue, worktree.path, commit);
  if ("passed" in place) return place;
  const logName = execLogName(task.id, at.record.number);
  const run = {
    cwd: place.tree,
    logDirectory: projectLogDirectoryFor(options),
    timeoutSecs: settings.commandTimeoutSecs,
    stallSecs: settings.stallSecs,
    env: options.env,
    timerClock: options.timerClock,
    signal,
    runner: place.run,
  };
  try {
    if (place.run !== undefined) {
      // A worker node's tree is fresh, so it is prepared as the work tree was.
      const prepared = await runPrepareCommands({
        ...run,
        commands: settings.prepare,
        logName: `${logName}-prepare`,
        readNothingAnswer: false,
      });
      if (prepared.kind === "failed") {
        return { passed: false, reason: prepared.reason ?? "prepare failed", commit };
      }
    }
    const outcome = await runCheckCommands({ ...run, commands: at.link.commands ?? [], logName });
    return { passed: outcome.passed, commit, ...(outcome.passed ? {} : { reason: outcome.reason }) };
  } finally {
    place.release();
  }
}
