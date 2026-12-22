/**
 * Runs an exec link's commands in its chain's work tree, or in a worker node's
 * tree when the link's queue names one (ADR 0002 D8, D9).
 */

import { systemClock, type Clock } from "../platform/index.ts";
import type { Store } from "../store/index.ts";
import { execStartCommit, workTreeLink } from "../tasks/exec-link.ts";
import { taskLinks, type TaskLink } from "../tasks/links.ts";
import type { CheckRunResult, CheckWaitHooks, Task } from "../tasks/types.ts";
import { acquireCheckPlace, checkQueueOf, releaseCheckPlace } from "./check-queue.ts";
import {
  runCheckCommands,
  runCommandLine,
  runPrepareCommands,
  type CommandOutcome,
  type RunLinePayload,
} from "./commands.ts";
import { beginExecRun, endExecRun, endLeftRun, markedLine, readExecRun } from "./exec-record.ts";
import { gitOrThrow, headOf } from "./git.ts";
import { projectLogDirectoryFor } from "./log.ts";
import { acquireWorkerPlace } from "./node-check.ts";
import type { WorkerNodeHost } from "./node-session.ts";
import type { ResolvedProjectSettings } from "./settings.ts";
import { ensureWorktree } from "./worktree.ts";

export interface ExecLinkOptions {
  readonly projectPath: string;
  readonly projectId?: string | undefined;
  readonly settings: ResolvedProjectSettings;
  readonly store?: Store | undefined;
  readonly home: string;
  readonly logDirectory?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly timerClock?: Clock | undefined;
  readonly nodes?: WorkerNodeHost | undefined;
  readonly task: Task;
  readonly signal: AbortSignal;
  readonly wait?: CheckWaitHooks | undefined;
}

type RunLine = (payload: RunLinePayload) => Promise<CommandOutcome>;

/** Where the commands run, and what gives the place back. */
interface ExecPlace {
  readonly tree: string;
  /** Runs a line on the worker node; absent on the server's machine. */
  readonly onNode?: RunLine | undefined;
  readonly release: () => void;
}

/** The tracked files that differ after a run, or how the run failed. */
type RunEnd =
  | { readonly passed: true; readonly changed: readonly string[] }
  | { readonly passed: false; readonly reason: string };

const CANCELLED: CheckRunResult = { passed: false, reason: "cancelled" };

/**
 * The name of an exec link's log. A chain from `kinds` or `then` keeps one for
 * each link; the fixed steps keep one for each revision, so only the latest
 * check of a revision still has its own.
 */
export function execLogName(task: Task, link: TaskLink): string | undefined {
  if (task.chainRun !== undefined) return `task-${task.id}-l${link.number}-check`;
  const last = taskLinks(task).findLast((item) => item.kind === link.kind);
  return last?.number === link.number ? `task-${task.id}-r${task.head}-check` : undefined;
}

/** Takes the place an exec link runs in: none when the settings no longer have its queue. */
async function takePlace(
  options: ExecLinkOptions,
  name: string | undefined,
  tree: string,
  commit: string,
  commands: readonly string[],
): Promise<ExecPlace | CheckRunResult> {
  const { projectPath, settings, signal, wait } = options;
  const here: ExecPlace = { tree, release: () => undefined };
  const queue = name === undefined ? undefined : checkQueueOf(settings, name);
  if (queue === undefined) {
    wait?.onStart?.();
    return here;
  }
  if (queue.workerNode === undefined) {
    let token: number | undefined;
    const held = await acquireCheckPlace({
      projectPath,
      queue: queue.queue,
      places: queue.places,
      line: queue.line,
      kind: "task",
      signal,
      taskId: options.task.id,
      taskIds: [options.task.id],
      commands,
      onAcquired: (granted) => {
        token = granted;
      },
      ...wait,
    });
    return held
      ? { tree, release: () => releaseCheckPlace(projectPath, queue.line, token) }
      : CANCELLED;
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
    taskId: options.task.id,
    taskIds: [options.task.id],
    commands,
  });
  if (ready.kind === "cancelled") return CANCELLED;
  if (ready.kind === "failed") return { passed: false, reason: ready.reason };
  if (ready.kind === "local") return here;
  return { tree: ready.place.tree, onNode: ready.place.run, release: ready.release };
}

/** Runs the exec link a chain stands at: its commands in order, until one fails. */
export async function runExecLink(options: ExecLinkOptions): Promise<CheckRunResult> {
  const { task, settings, store, projectPath } = options;
  const at = workTreeLink(task);
  if (at === undefined) throw new Error(`task "${task.id}" is at no exec link`);
  const worktree = ensureWorktree({
    projectPath,
    settings,
    taskId: task.id,
    fetch: false,
    mergeMain: false,
  });
  if (worktree.kind !== "ready") throw new Error(worktree.message);
  const commit = execStartCommit(task) ?? headOf(worktree.path);
  if (commit === undefined) throw new Error("the task branch has no commit to check");
  const left = store === undefined ? undefined : readExecRun(store, projectPath, task.id);
  if (left?.running === true) await endLeftRun(left.run, options.timerClock ?? systemClock);
  const commands = (at.link.commands ?? []).map((command) => (typeof command === "string" ? command : command.run));
  const place = await takePlace(options, at.link.queue, worktree.path, commit, commands);
  if ("passed" in place) return place;
  const logName = execLogName(task, at.record) ?? at.record.id;
  const runLine = async (onLine: RunLine): Promise<RunEnd> => {
    const run = {
      cwd: place.tree,
      logDirectory: projectLogDirectoryFor(options),
      timeoutSecs: settings.commandTimeoutSecs,
      stallSecs: settings.stallSecs,
      env: options.env,
      timerClock: options.timerClock,
      signal: options.signal,
      runner: onLine,
    };
    if (place.onNode !== undefined) {
      // A worker node's tree is fresh, so it is prepared as the work tree was.
      const prepared = await runPrepareCommands({
        ...run,
        commands: settings.prepare,
        logName: `${logName}-prepare`,
        readNothingAnswer: false,
      });
      if (prepared.kind === "failed") {
        return { passed: false, reason: prepared.reason ?? "prepare failed" };
      }
    }
    const outcome = await runCheckCommands({ ...run, commands: at.link.commands ?? [], logName });
    if (!outcome.passed) return { passed: false, reason: outcome.reason };
    return place.onNode === undefined
      ? {
          passed: true,
          changed: gitOrThrow(place.tree, ["diff", "--name-only", "-z", commit], { raw: true })
            .split("\u0000")
            .filter((file) => file.length > 0),
        }
      : changedOnNode(place.onNode, place.tree, commit, options);
  };
  try {
    const end = await (place.onNode === undefined
      ? inWorkTree(options, at.record.number, worktree.path, runLine)
      : runLine(place.onNode));
    if (!end.passed) return { ...end, commit };
    if (end.changed.length === 0) return { passed: true, commit };
    return { passed: false, changedFiles: end.changed, commit };
  } finally {
    place.release();
  }
}

/** A run in the work tree itself, recorded while it is on. */
async function inWorkTree(
  options: ExecLinkOptions,
  link: number,
  tree: string,
  body: (run: RunLine) => Promise<RunEnd>,
): Promise<RunEnd> {
  const { store, projectPath, task } = options;
  if (store === undefined) return body(runCommandLine);
  const record = beginExecRun(store, projectPath, task.id, link, tree);
  try {
    return await body((payload) =>
      runCommandLine({ ...payload, line: markedLine(payload.line, record.run) }),
    );
  } finally {
    endExecRun(store, projectPath, task.id, record, tree);
  }
}

/** The tracked files a run changed in a worker node's tree. */
async function changedOnNode(
  onNode: RunLine,
  tree: string,
  commit: string,
  options: ExecLinkOptions,
): Promise<RunEnd> {
  let listed = "";
  const outcome = await onNode({
    line: `git -c core.quotePath=false diff --no-ext-diff --name-only ${commit}`,
    cwd: tree,
    logger: {
      path: "",
      write: (text) => {
        listed += text;
        return Promise.resolve("");
      },
      cap: () => Promise.resolve(0),
    },
    timeoutSecs: options.settings.commandTimeoutSecs,
    env: options.env,
    signal: options.signal,
    timerClock: options.timerClock,
  });
  if (!outcome.passed) return { passed: false, reason: outcome.reason };
  return { passed: true, changed: listed.split("\n").filter((file) => file.length > 0) };
}
