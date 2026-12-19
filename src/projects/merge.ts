/**
 * The merge queue and the check of the merged main branch. Merges of one
 * project run one batch at a time. A batch covers up to the configured number
 * of tasks with one check; when that check fails, each task is built and
 * checked alone again and only a task that fails alone goes back to work.
 * Main is written only after the merged-branch check passed.
 */

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import type { Clock } from "../platform/index.ts";
import { releaseFolder } from "../platform/index.ts";
import { messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { approvalIsStale } from "../tasks/approval.ts";
import { mergeCheckDecides } from "../tasks/chain-run.ts";
import { MergeCancelledError } from "../tasks/errors.ts";
import type {
  CheckWaitHooks,
  MergeRunResult,
  Task,
  TaskMerger,
} from "../tasks/types.ts";
import {
  runCheckCommands,
  runPrepareCommands,
  taskCheckDefinitions,
  type CommandOutcome,
  type RunLinePayload,
} from "./commands.ts";
import {
  acquireCheckPlace,
  checkQueueOf,
  checksWorkerNode,
  releaseCheckPlace,
} from "./check-queue.ts";
import { checksAddedSince, ranWhatIsAsked } from "./check-plan.ts";
import { filesExecMade, uncommittedStatus } from "./exec-record.ts";
import { acquireWorkerPlace } from "./node-check.ts";
import type { WorkerNodeHost } from "./node-session.ts";
import { MergeError } from "./errors.ts";
import {
  baseName,
  baseRef,
  canonicalPath,
  commitOf,
  conflictedFiles,
  currentBranch,
  effectiveRemote,
  fetchRemote,
  git,
  headOf,
  isAncestor,
  isRegistered,
  mergeCommit,
  mergeInProgress,
  treeOf,
} from "./git.ts";
import {
  loadProjectSettingsSync,
  resolveProjectSettings,
  type CheckCommand,
  type ProjectSettings,
  type ResolvedProjectSettings,
} from "./settings.ts";
import { readCheckRecord } from "./state.ts";
import { projectLogDirectoryFor } from "./log.ts";
import { gateWorktreePath, resolveRemote, workBranch, worktreePath } from "./worktree.ts";

/** How many times a moved main makes a candidate build again. */
export const MAX_MERGE_ROUNDS = 3;

export interface MergeContext {
  readonly projectPath: string;
  readonly projectId?: string | undefined;
  readonly settings?: ProjectSettings | undefined;
  readonly store?: Store | undefined;
  readonly logDirectory?: string | undefined;
  readonly home: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly clock?: (() => number) | undefined;
  readonly timerClock?: Clock | undefined;
  readonly getSettings?: (() => Promise<ProjectSettings>) | undefined;
  readonly log?: ((message: string) => void) | undefined;
  readonly attempts?: MergeAttempts | undefined;
  /** Replaces ssh, so a test can use a fake worker node. */
  readonly nodes?: WorkerNodeHost | undefined;
}

/** The merge attempts one merger or runner tracks, so a stop waits only for its own. */
export interface MergeAttempts {
  track<T>(promise: Promise<T>): Promise<T>;
  wait(): Promise<void>;
}

export function createMergeAttempts(): MergeAttempts {
  const running = new Set<Promise<unknown>>();
  const remove = (promise: Promise<unknown>): void => {
    running.delete(promise);
  };
  return {
    track<T>(promise: Promise<T>): Promise<T> {
      running.add(promise);
      void promise.then(
        () => remove(promise),
        () => remove(promise),
      );
      return promise;
    },
    async wait(): Promise<void> {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
  };
}

interface MergeEntry {
  readonly request: MergeRequest;
  readonly sha: string;
  readonly task: Task;
}

/** A person accepted this revision although its checks failed (ADR 0002 D5). */
function skipsChecks(task: Task): boolean {
  return task.unchecked === task.head;
}

function contextSettings(context: MergeContext): ResolvedProjectSettings {
  return resolveProjectSettings(
    context.settings ?? loadProjectSettingsSync(context.projectPath),
  );
}

function contextLogDirectory(context: MergeContext): string {
  return projectLogDirectoryFor(context);
}

interface MergeRequest {
  readonly task: Task;
  readonly signal: AbortSignal;
  readonly commit: () => void;
  readonly context: MergeContext;
  readonly wait?: CheckWaitHooks | undefined;
  readonly resolve: (result: MergeRunResult) => void;
  readonly reject: (error: unknown) => void;
  settled: boolean;
  abortListener?: (() => void) | undefined;
}

type AttemptResult =
  | { readonly kind: "ok"; readonly results: readonly MergeRunResult[] }
  | {
      readonly kind: "conflict";
      readonly index: number;
      readonly files: readonly string[];
      readonly message: string;
    }
  | { readonly kind: "check-failed"; readonly reason: string; readonly log: string }
  | { readonly kind: "cancelled"; readonly cancelled: readonly number[] }
  | { readonly kind: "error"; readonly message: string };

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function trackAttempt(
  context: MergeContext,
  promise: Promise<AttemptResult>,
): Promise<AttemptResult> {
  if (context.attempts === undefined) return promise;
  return context.attempts.track(promise);
}

/** One signal that aborts when any request's signal aborts. */
function combineAbortSignals(signals: readonly AbortSignal[]): {
  readonly signal: AbortSignal;
  readonly stop: () => void;
} {
  const controller = new AbortController();
  const onAbort = (): void => {
    if (!controller.signal.aborted) controller.abort();
  };
  const removals: (() => void)[] = [];
  if (signals.some((signal) => signal.aborted)) {
    controller.abort();
  } else {
    for (const signal of signals) {
      signal.addEventListener("abort", onAbort, { once: true });
      removals.push(() => signal.removeEventListener("abort", onAbort));
    }
  }
  return {
    signal: controller.signal,
    stop: () => {
      for (const remove of removals.splice(0)) remove();
    },
  };
}

function clearConflict(path: string): void {
  if (mergeInProgress(path)) git(path, ["merge", "--abort"]);
  git(path, ["reset", "--hard", "HEAD"]);
}

export async function recreateGateWorktree(
  projectPath: string,
  gate: string,
  base: string,
  home: string,
): Promise<string | undefined> {
  if (existsSync(gate) || isRegistered(projectPath, gate)) {
    await releaseFolder(home, gate);
    if (isRegistered(projectPath, gate)) {
      const removed = git(projectPath, ["worktree", "remove", "--force", gate]);
      if (!removed.ok) {
        rmSync(gate, { recursive: true, force: true });
        git(projectPath, ["worktree", "prune"]);
      }
    } else {
      rmSync(gate, { recursive: true, force: true });
    }
  }
  git(projectPath, ["worktree", "prune"]);
  mkdirSync(dirname(gate), { recursive: true });
  const add = git(projectPath, ["worktree", "add", "--detach", gate, base]);
  if (!add.ok) {
    return `cannot check out ${base} at ${gate}: ${add.err || add.out}`;
  }
  return undefined;
}

async function removeGate(
  projectPath: string,
  gate: string,
  home: string,
): Promise<void> {
  await releaseFolder(home, gate);
  if (isRegistered(projectPath, gate)) {
    const removed = git(projectPath, ["worktree", "remove", "--force", gate]);
    if (!removed.ok) {
      rmSync(gate, { recursive: true, force: true });
      git(projectPath, ["worktree", "prune"]);
    }
  } else {
    rmSync(gate, { recursive: true, force: true });
  }
}

function checkFailureText(reason: string, log: string): string {
  return `The check of the merged branch failed: ${reason}\n\nLog: ${log}\n\nFix the failure and continue.`;
}

/**
 * Whether the check link of a task's chain passed on just what the gate holds
 * and ran all that the settings ask for now, so the merge need not run it
 * again. The fixed steps always run it again.
 */
function passedOnThis(
  task: Task,
  context: MergeContext,
  settings: ResolvedProjectSettings,
  gate: string,
): boolean {
  if (task.chainRun === undefined || task.checked !== task.head || context.store === undefined) {
    return false;
  }
  const record = readCheckRecord(context.store, context.projectPath, task.id);
  if (record?.passed !== true || record.revision !== task.head) return false;
  if (!ranWhatIsAsked(record.plan, task, settings)) return false;
  const tree = treeOf(context.projectPath, record.commit);
  return tree !== undefined && tree === treeOf(gate, "HEAD");
}

/** The project's checks that a chain never ran, because they were added after its first check. */
function addedChecks(
  task: Task,
  context: MergeContext,
  settings: ResolvedProjectSettings,
): readonly CheckCommand[] {
  if (task.chainRun === undefined || context.store === undefined) return [];
  const record = readCheckRecord(context.store, context.projectPath, task.id);
  return checksAddedSince(record?.plan, task, settings);
}

function mergeCommands(
  entries: readonly MergeEntry[],
  context: MergeContext,
  settings: ResolvedProjectSettings,
): readonly CheckCommand[] {
  const commands: CheckCommand[] = [];
  const seen = new Set<string>();
  const add = (command: CheckCommand): void => {
    const run = typeof command === "string" ? command : command.run;
    if (seen.has(run)) return;
    seen.add(run);
    commands.push(command);
  };
  for (const entry of entries) {
    for (const command of taskCheckDefinitions(entry.task, settings)) add(command);
    for (const command of addedChecks(entry.task, context, settings)) add(command);
  }
  for (const command of settings.mergedCheck.commands) add(command);
  return commands;
}

function conflictText(files: readonly string[], heading: string): string {
  const list =
    files.length === 0 ? "" : ` in these files:\n${files.map((file) => `- ${file}`).join("\n")}`;
  return [
    `The task conflicts with the latest ${heading}${list}.`,
    "Merge the latest main into the task branch, resolve the conflict, and continue.",
  ].join("\n\n");
}

function writeLocalMain(
  projectPath: string,
  settings: ResolvedProjectSettings,
  base: string,
  head: string,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  if (currentBranch(projectPath) === settings.mainBranch) {
    const merged = git(projectPath, ["merge", "--ff-only", head]);
    if (!merged.ok) {
      return {
        ok: false,
        message: `cannot move "${settings.mainBranch}": ${merged.err || merged.out || "git failed"}`,
      };
    }
    return { ok: true };
  }
  const moved = git(projectPath, [
    "update-ref",
    baseRef(settings),
    head,
    base,
  ]);
  if (!moved.ok) {
    return {
      ok: false,
      message: `cannot move "${settings.mainBranch}": ${moved.err || moved.out || "git failed"}`,
    };
  }
  return { ok: true };
}

function pushMain(
  gate: string,
  settings: ResolvedProjectSettings,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  if (settings.remote === undefined) {
    return { ok: true };
  }
  const pushed = git(
    gate,
    ["push", settings.remote, `HEAD:refs/heads/${settings.mainBranch}`],
    { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
  );
  if (!pushed.ok) {
    return {
      ok: false,
      message: `cannot push "${settings.mainBranch}" to "${settings.remote}": ${
        pushed.err || pushed.out || "git push failed"
      }`,
    };
  }
  return { ok: true };
}

function followLocalMainAfterPush(
  projectPath: string,
  settings: ResolvedProjectSettings,
  head: string,
): void {
  const localMain = commitOf(projectPath, settings.mainBranch);
  if (localMain === undefined || localMain === head || !isAncestor(projectPath, localMain, head)) {
    return;
  }
  if (currentBranch(projectPath) === settings.mainBranch) {
    const status = git(projectPath, ["status", "--porcelain", "--untracked-files=no"]);
    if (status.ok && status.out.length === 0) {
      git(projectPath, ["merge", "--ff-only", head]);
    }
  } else {
    git(projectPath, ["update-ref", `refs/heads/${settings.mainBranch}`, head, localMain]);
  }
}

function uncommittedWorktree(
  projectPath: string,
  settings: ProjectSettings,
  taskId: string,
  store: Store | undefined,
): { readonly dirty: false } | { readonly dirty: true; readonly message: string } | { readonly error: string } {
  const path = worktreePath(projectPath, settings, taskId);
  if (!existsSync(path)) return { dirty: false };
  const status = uncommittedStatus(path, filesExecMade(store, projectPath, taskId));
  if (!status.ok) {
    return {
      error: `cannot read the task worktree status at ${path}: ${status.err || status.out || "git status failed"}`,
    };
  }
  if (status.out.length > 0) {
    return {
      dirty: true,
      message: "The task worktree has uncommitted changes. Commit them and continue.",
    };
  }
  return { dirty: false };
}

function waitHooksOf(entries: readonly MergeEntry[]): CheckWaitHooks | undefined {
  const hooks = entries.flatMap((entry) =>
    entry.request.wait === undefined ? [] : [entry.request.wait],
  );
  if (hooks.length === 0) return undefined;
  const onWait = hooks.some((hook) => hook.onWait !== undefined)
    ? (reason: string): void => {
        for (const hook of hooks) hook.onWait?.(reason);
      }
    : undefined;
  const onStart = hooks.some((hook) => hook.onStart !== undefined)
    ? (): void => {
        for (const hook of hooks) hook.onStart?.();
      }
    : undefined;
  return {
    ...(onWait === undefined ? {} : { onWait }),
    ...(onStart === undefined ? {} : { onStart }),
  };
}

async function attemptLand(
  entries: readonly MergeEntry[],
  settings: ResolvedProjectSettings,
  context: MergeContext,
  logName: string,
): Promise<AttemptResult> {
  const projectPath = context.projectPath;
  // Record the merge before any await after main moved: the gate removal can
  // yield to a reply, which must then see a done task rather than cancel it.
  const succeed = (head: string): AttemptResult => ({
    kind: "ok",
    results: entries.map((entry) => commitResult(entry.request, head)),
  });
  const resolved = resolveRemote(projectPath, settings);
  const gate = gateWorktreePath(projectPath, resolved, "merge-queue");
  const combined = combineAbortSignals(entries.map((entry) => entry.request.signal));
  const cancelledAttempt = (): AttemptResult => ({
    kind: "cancelled",
    cancelled: entries.flatMap((entry, index) =>
      entry.request.signal.aborted ? [index] : [],
    ),
  });
  let lastError = "";
  try {
    for (let round = 0; round < MAX_MERGE_ROUNDS; round += 1) {
      if (combined.signal.aborted) return cancelledAttempt();
      if (resolved.remote !== undefined) {
        const fetched = fetchRemote(projectPath, resolved);
        if (!fetched.ok) {
          return {
            kind: "error",
            message: `cannot fetch "${resolved.remote}": ${
              fetched.err || fetched.out || "git fetch failed"
            }`,
          };
        }
      }
      const ref = baseRef(resolved);
      const base = commitOf(projectPath, ref);
      if (base === undefined) {
        return {
          kind: "error",
          message:
            resolved.remote === undefined
              ? `the branch "${resolved.mainBranch}" does not exist`
              : `"${baseName(resolved)}" does not exist after the fetch`,
        };
      }
      const recreated = await recreateGateWorktree(projectPath, gate, base, context.home);
      if (recreated !== undefined) return { kind: "error", message: recreated };

      const pending: { readonly entry: MergeEntry; readonly index: number }[] = [];
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index];
        if (entry === undefined) continue;
        const changes = uncommittedWorktree(projectPath, resolved, entry.task.id, context.store);
        if ("error" in changes) return { kind: "error", message: changes.error };
        if (changes.dirty) {
          return { kind: "conflict", index, files: [], message: changes.message };
        }
        const record =
          context.store === undefined
            ? undefined
            : readCheckRecord(context.store, projectPath, entry.task.id);
        // A check of an older revision says nothing about the commits since.
        const work = record?.revision === entry.task.head ? record.work : [];
        const branchHead = commitOf(projectPath, workBranch(entry.task.id)) ?? entry.sha;
        const landed = (commit: string): boolean =>
          commit === base || isAncestor(projectPath, commit, base);
        const allMerged =
          work.length > 0
            ? work.every(landed)
            : branchHead.length > 0 && landed(branchHead);
        if (allMerged) {
          // Every recorded commit already reached main: a retry after main was
          // written, or the commits were merged by hand or another task.
          continue;
        }
        pending.push({ entry, index });
      }
      if (pending.length === 0) return succeed(base);

      for (const { entry, index } of pending) {
        const message = `Merge work/${entry.task.id} (${shortSha(entry.sha)})`;
        const merged = mergeCommit(gate, entry.sha, message);
        if (!merged.ok) {
          const files = conflictedFiles(gate);
          clearConflict(gate);
          if (files.length > 0 || merged.err.includes("CONFLICT") || merged.out.includes("CONFLICT")) {
            return {
              kind: "conflict",
              index,
              files,
              message: conflictText(files, baseName(resolved)),
            };
          }
          return {
            kind: "error",
            message: `cannot merge ${entry.sha}: ${merged.err || merged.out}`,
          };
        }
      }

      // A task accepted past its checks is always alone and runs none.
      const unchecked = entries.some((entry) => skipsChecks(entry.task));
      const unproven = entries.filter((entry) => !passedOnThis(entry.task, context, resolved, gate));
      const checkCommands = unchecked ? [] : mergeCommands(unproven, context, resolved);
      // With every check already passed on this content, nothing is left to prepare for.
      const proven = unproven.length === 0 && checkCommands.length === 0;
      const prepareCommands = unchecked || proven ? [] : resolved.prepare;
      const runsCommands =
        prepareCommands.length > 0 || checkCommands.length > 0;
      const checks = checkQueueOf(resolved);
      const onNode = checksWorkerNode(resolved) !== undefined && runsCommands;
      let heldCheckPlace = false;
      let commandCwd = gate;
      let commandRunner: ((payload: RunLinePayload) => Promise<CommandOutcome>) | undefined;
      let nodeRelease: (() => void) | undefined;
      if (onNode) {
        const mergedHead = headOf(gate);
        if (mergedHead === undefined) {
          return { kind: "error", message: "the merged candidate has no commit" };
        }
        const wait = waitHooksOf(entries);
        const ready = await acquireWorkerPlace({
          home: context.home,
          projectPath,
          settings: resolved,
          repository: gate,
          commit: mergedHead,
          kind: "merge",
          signal: combined.signal,
          ...(wait === undefined ? {} : { wait }),
          ...(context.timerClock === undefined ? {} : { timerClock: context.timerClock }),
          ...(context.nodes === undefined ? {} : { nodes: context.nodes }),
          ...(context.env === undefined ? {} : { env: context.env }),
        });
        if (ready.kind === "cancelled") return cancelledAttempt();
        if (ready.kind === "failed") return { kind: "error", message: ready.reason };
        if (ready.kind === "ready") {
          commandCwd = ready.place.tree;
          commandRunner = ready.place.run;
          nodeRelease = ready.release;
        }
      } else if (checks !== undefined && runsCommands) {
        const wait = waitHooksOf(entries);
        const acquired = await acquireCheckPlace({
          projectPath,
          queue: checks.queue,
          places: checks.places,
          kind: "merge",
          signal: combined.signal,
          ...(wait?.onWait === undefined ? {} : { onWait: wait.onWait }),
          ...(wait?.onStart === undefined ? {} : { onStart: wait.onStart }),
        });
        if (!acquired) return cancelledAttempt();
        heldCheckPlace = true;
      }
      try {
        const prepared = await runPrepareCommands({
          cwd: commandCwd,
          commands: prepareCommands,
          logDirectory: contextLogDirectory(context),
          logName: `${logName}-prepare`,
          timeoutSecs: resolved.commandTimeoutSecs,
          ...(resolved.stallSecs === undefined ? {} : { stallSecs: resolved.stallSecs }),
          ...(context.env === undefined ? {} : { env: context.env }),
          ...(context.timerClock === undefined ? {} : { timerClock: context.timerClock }),
          signal: combined.signal,
          readNothingAnswer: false,
          ...(commandRunner === undefined ? {} : { runner: commandRunner }),
        });
        if (combined.signal.aborted) return cancelledAttempt();
        if (prepared.kind === "failed") {
          const reason = prepared.reason ?? "prepare failed";
          return {
            kind: "error",
            message:
              prepared.log === undefined || prepared.log === ""
                ? reason
                : `${reason}; log: ${prepared.log}`,
          };
        }

        const check = await runCheckCommands({
          cwd: commandCwd,
          commands: checkCommands,
          logDirectory: contextLogDirectory(context),
          logName,
          timeoutSecs: resolved.commandTimeoutSecs,
          ...(resolved.stallSecs === undefined ? {} : { stallSecs: resolved.stallSecs }),
          rerun: resolved.check.rerun,
          ...(context.env === undefined ? {} : { env: context.env }),
          ...(context.timerClock === undefined ? {} : { timerClock: context.timerClock }),
          signal: combined.signal,
          ...(context.store === undefined ? {} : { store: context.store }),
          repository: projectPath,
          projectPath,
          taskId: entries[0]?.task.id ?? "merge",
          flakyTask: resolved.check.flakyTask,
          ...(context.clock === undefined ? {} : { now: context.clock }),
          ...(commandRunner === undefined ? {} : { runner: commandRunner }),
        });
        if (combined.signal.aborted) return cancelledAttempt();
        if (!check.passed) {
          return {
            kind: "check-failed",
            reason: check.reason || "the merged branch check failed",
            log: check.log,
          };
        }
      } finally {
        nodeRelease?.();
        if (heldCheckPlace) releaseCheckPlace(projectPath);
      }

      const cancelled: number[] = [];
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index];
        if (entry?.request.signal.aborted === true) cancelled.push(index);
      }
      if (cancelled.length > 0) {
        return { kind: "cancelled", cancelled };
      }

      const head = headOf(gate);
      if (head === undefined) {
        return { kind: "error", message: "the merged candidate has no commit" };
      }

      if (resolved.remote === undefined) {
        const written = writeLocalMain(projectPath, resolved, base, head);
        if (!written.ok) {
          const now = commitOf(projectPath, baseRef(resolved));
          if (now !== undefined && now !== base) {
            lastError = written.message;
            continue;
          }
          return { kind: "error", message: written.message };
        }
        return succeed(head);
      }

      const pushed = pushMain(gate, resolved);
      if (pushed.ok) {
        const outcome = succeed(head);
        followLocalMainAfterPush(projectPath, resolved, head);
        return outcome;
      }
      fetchRemote(projectPath, resolved);
      const now = commitOf(projectPath, baseRef(resolved));
      if (now !== undefined && (now === head || isAncestor(projectPath, head, now))) {
        const outcome = succeed(head);
        followLocalMainAfterPush(projectPath, resolved, head);
        return outcome;
      }
      if (now !== undefined && now !== base) {
        lastError = pushed.message;
        continue;
      }
      return { kind: "error", message: pushed.message };
    }
    return {
      kind: "error",
      message: `main moved ${MAX_MERGE_ROUNDS} times while the candidate was built; ${lastError}`,
    };
  } finally {
    combined.stop();
    await removeGate(projectPath, gate, context.home);
  }
}

function settle(request: MergeRequest, result: MergeRunResult): void {
  if (request.settled) return;
  request.settled = true;
  if (request.abortListener !== undefined) {
    request.signal.removeEventListener("abort", request.abortListener);
  }
  request.resolve(result);
}

function rejectRequest(request: MergeRequest, error: unknown): void {
  if (request.settled) return;
  request.settled = true;
  if (request.abortListener !== undefined) {
    request.signal.removeEventListener("abort", request.abortListener);
  }
  request.reject(error);
}

function mergeError(message: string): MergeError {
  return new MergeError(message);
}

function commitResult(request: MergeRequest, head: string): MergeRunResult {
  try {
    request.commit();
    return { ok: true };
  } catch (error) {
    if (error instanceof MergeCancelledError) {
      return { ok: false, conflict: messageOf(error) };
    }
    request.context.log?.(
      `task ${request.task.id}: merged, record failed at ${head}: ${messageOf(error)}`,
    );
    return { ok: true };
  }
}

async function processSingle(entry: MergeEntry): Promise<void> {
  const { request } = entry;
  if (request.signal.aborted) {
    settle(request, { ok: false, conflict: "cancelled" });
    return;
  }
  let attempt: AttemptResult;
  try {
    attempt = await trackAttempt(
      request.context,
      attemptLand(
        [entry],
        contextSettings(request.context),
        request.context,
        `merge-${entry.task.id}-r${request.task.head}`,
      ),
    );
  } catch (error) {
    rejectRequest(request, error);
    return;
  }
  if (attempt.kind === "ok") {
    settle(request, attempt.results[0] ?? { ok: true });
    return;
  }
  if (attempt.kind === "conflict") {
    settle(request, { ok: false, conflict: attempt.message });
    return;
  }
  if (attempt.kind === "check-failed") {
    settle(request, {
      ok: false,
      conflict: checkFailureText(attempt.reason, attempt.log),
    });
    return;
  }
  if (attempt.kind === "cancelled") {
    settle(request, { ok: false, conflict: "cancelled" });
    return;
  }
  rejectRequest(request, mergeError(attempt.message));
}

async function processBatch(entries: readonly MergeEntry[], batchSize: number): Promise<void> {
  if (entries.length === 1) {
    const only = entries[0];
    if (only !== undefined) await processSingle(only);
    return;
  }
  const leader = entries[0];
  if (leader === undefined) return;
  const context = leader.request.context;
  const settings = contextSettings(context);
  const logName = `merge-batch-${entries.length}-${leader.task.id}`;
  let attempt: AttemptResult;
  try {
    attempt = await trackAttempt(context, attemptLand(entries, settings, context, logName));
  } catch (error) {
    for (const entry of entries) rejectRequest(entry.request, error);
    return;
  }

  if (attempt.kind === "ok") {
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry === undefined) continue;
      settle(entry.request, attempt.results[index] ?? { ok: true });
    }
    return;
  }
  if (attempt.kind === "cancelled") {
    const cancelled = new Set(attempt.cancelled);
    const live: MergeEntry[] = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry === undefined) continue;
      if (cancelled.has(index)) settle(entry.request, { ok: false, conflict: "cancelled" });
      else live.push(entry);
    }
    if (live.length > 0) await processBatch(live.slice(0, batchSize), batchSize);
    return;
  }
  // A conflict or a failed check in a batch falls back to checking each task
  // alone. Only a task that fails alone goes back to work.
  if (attempt.kind === "conflict" || attempt.kind === "check-failed") {
    for (const entry of entries) {
      if (entry.request.signal.aborted) {
        settle(entry.request, { ok: false, conflict: "cancelled" });
        continue;
      }
      await processSingle(entry);
    }
    return;
  }
  const error = mergeError(attempt.message);
  for (const entry of entries) rejectRequest(entry.request, error);
}

interface QueueState {
  pending: MergeRequest[];
  running: boolean;
}

const queues = new Map<string, QueueState>();

/**
 * Submits one merge request to the project's merge queue. A batch collects the
 * requests already waiting when the turn starts, up to the configured count.
 */
function enqueue(request: MergeRequest, batchSize: number): void {
  const key = canonicalPath(request.context.projectPath);
  let state = queues.get(key);
  if (state === undefined) {
    state = { pending: [], running: false };
    queues.set(key, state);
  }
  state.pending.push(request);
  const onAbort = (): void => {
    const index = state.pending.indexOf(request);
    if (index >= 0) state.pending.splice(index, 1);
    settle(request, { ok: false, conflict: "cancelled" });
  };
  request.abortListener = onAbort;
  request.signal.addEventListener("abort", onAbort, { once: true });
  if (!state.running) {
    state.running = true;
    void runQueue(key, state, batchSize).catch(() => undefined);
  }
}

async function runQueue(key: string, state: QueueState, initialBatch: number): Promise<void> {
  // Let all merges started in the same turn join the batch before choosing it.
  await new Promise<void>((resolveTurn) => {
    const timer = setTimeout(resolveTurn, 0);
    void timer;
  });
  try {
    for (;;) {
      state.pending = state.pending.filter((request) => !request.settled);
      if (state.pending.length === 0) return;
      const first = state.pending.shift();
      if (first === undefined) return;
      if (first.signal.aborted) {
        settle(first, { ok: false, conflict: "cancelled" });
        continue;
      }
      const taken: MergeRequest[] = [first];
      try {
        const settings = contextSettings(first.context);
        const batchSize = Math.max(1, settings.mergedCheck.batch || initialBatch);
        const entries: MergeEntry[] = [];
        const firstEntry = await entryFor(first);
        if (firstEntry.kind === "failed") {
          settle(first, { ok: false, conflict: firstEntry.message, notApproved: firstEntry.notApproved });
          continue;
        }
        entries.push(firstEntry.entry);
        const alone = skipsChecks(first.task);
        while (!alone && entries.length < batchSize && state.pending.length > 0) {
          const following = state.pending[0];
          if (following !== undefined && skipsChecks(following.task)) break;
          const next = state.pending.shift();
          if (next === undefined) break;
          if (next.settled) continue;
          taken.push(next);
          if (next.signal.aborted) {
            settle(next, { ok: false, conflict: "cancelled" });
            continue;
          }
          const built = await entryFor(next);
          if (built.kind === "failed") {
            settle(next, { ok: false, conflict: built.message, notApproved: built.notApproved });
            continue;
          }
          entries.push(built.entry);
        }
        await processBatch(entries, batchSize);
      } catch (error) {
        for (const request of taken) rejectRequest(request, error);
      }
    }
  } finally {
    state.running = false;
    state.pending = state.pending.filter((request) => !request.settled);
    if (state.pending.length > 0) {
      const next = state.pending[0];
      if (next !== undefined) {
        state.running = true;
        void runQueue(
          key,
          state,
          Math.max(1, contextSettings(next.context).mergedCheck.batch),
        ).catch(() => undefined);
      } else {
        queues.delete(key);
      }
    } else {
      queues.delete(key);
    }
  }
}

async function entryFor(
  request: MergeRequest,
): Promise<{ readonly kind: "entry"; readonly entry: MergeEntry } | { readonly kind: "failed"; readonly message: string; readonly notApproved?: string | undefined }> {
  const task = request.task;
  if (request.signal.aborted) return { kind: "failed", message: "cancelled" };
  const unchecked = skipsChecks(task);
  // A chain that did not check its last commits is checked here, merged.
  const checkedHere = !unchecked && mergeCheckDecides(task);
  if ((task.checked !== task.head && !unchecked && !checkedHere) || task.head < 1) {
    return {
      kind: "failed",
      message: "The task cannot merge until its checks passed on the latest work.",
    };
  }
  const context = request.context;
  const now = commitOf(context.projectPath, workBranch(task.id));
  if (approvalIsStale(task, now)) {
    return { kind: "failed", message: "The approval was for another commit.", notApproved: now };
  }
  const record =
    context.store === undefined || checkedHere
      ? undefined
      : readCheckRecord(context.store, context.projectPath, task.id);
  let sha: string | undefined;
  if (record !== undefined) {
    if (record.revision !== task.head) {
      return {
        kind: "failed",
        message: "The task's checks did not pass on the revision to merge; run them again.",
      };
    }
    if (!record.passed && !unchecked) {
      return {
        kind: "failed",
        message: `The task's checks did not pass on the revision to merge: ${
          record.reason ?? "checks failed"
        }`,
      };
    }
    sha =
      record.commit.length > 0
        ? record.commit
        : commitOf(context.projectPath, workBranch(task.id));
  } else {
    sha = commitOf(context.projectPath, workBranch(task.id));
  }
  if (sha === undefined || sha.length === 0) {
    return {
      kind: "failed",
      message: "The task has no commit to merge.",
    };
  }
  return { kind: "entry", entry: { request, sha, task } };
}

/** The context a merger and check runner share for one project. */
export function mergeContextOf(options: {
  readonly projectPath: string;
  readonly projectId?: string | undefined;
  readonly settings?: ProjectSettings | undefined;
  readonly store?: Store | undefined;
  readonly logDirectory?: string | undefined;
  readonly home: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly clock?: (() => number) | undefined;
  readonly timerClock?: Clock | undefined;
  readonly log?: ((message: string) => void) | undefined;
  readonly attempts?: MergeAttempts | undefined;
  readonly nodes?: WorkerNodeHost | undefined;
}): MergeContext {
  return {
    projectPath: options.projectPath,
    ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
    settings: options.settings,
    ...(options.store === undefined ? {} : { store: options.store }),
    ...(options.logDirectory === undefined ? {} : { logDirectory: options.logDirectory }),
    home: options.home,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
    ...(options.log === undefined ? {} : { log: options.log }),
    attempts: options.attempts ?? createMergeAttempts(),
    ...(options.nodes === undefined ? {} : { nodes: options.nodes }),
  };
}

/** Creates a task merger for a project. */
export function createProjectMerger(context: MergeContext): TaskMerger {
  const attempts = context.attempts ?? createMergeAttempts();
  const requestContext = context.attempts === undefined ? { ...context, attempts } : context;
  return {
    merge(task, signal, commit, wait): Promise<MergeRunResult> {
      return new Promise<MergeRunResult>((resolve, reject) => {
        const request: MergeRequest = {
          task,
          signal,
          commit,
          context: requestContext,
          ...(wait === undefined ? {} : { wait }),
          resolve,
          reject,
          settled: false,
        };
        const batchSize = Math.max(1, contextSettings(requestContext).mergedCheck.batch);
        enqueue(request, batchSize);
      });
    },
  };
}

export { removeGate };
