/**
 * The projects module: project settings, worktrees, prepare commands, checks,
 * the merge queue and the check of the merged main branch (ADR 0002 D3, D5,
 * D9). It supplies the real check runner and merger to the tasks module.
 */

import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import type { MachineLoad } from "../platform/load.ts";
import { messageOf } from "../platform/support.ts";
import type { Clock } from "../platform/index.ts";
import type { Store } from "../store/index.ts";
import { TaskRuleError } from "../tasks/errors.ts";
import { GENERATED_WORK_BRIEF, openingChain } from "../tasks/chain.ts";
import { workTreeLink } from "../tasks/exec-link.ts";
import { ownLinkPosition, taskLinks, type TaskLink } from "../tasks/links.ts";
import {
  clearCheckWait,
  readCheckWait,
  saveCheckWait,
  type CheckWaitRecord,
} from "../tasks/check-wait.ts";
import { BRIEF_SEPARATOR, composeBrief } from "./brief.ts";
import type {
  CheckRunResult,
  CheckWaitHooks,
  OpenTaskInput,
  OpenTaskOptions,
  Task,
  TaskCheckRunner,
  TaskMerger,
  TaskRuleInput,
  Tasks,
  TasksOptions,
} from "../tasks/types.ts";
import { openTasks } from "../tasks/tasks.ts";
import {
  runCheckCommands,
  runPrepareCommands,
  taskCheckDefinitions,
  type CheckRunOutcome,
  type PrepareResult,
} from "./commands.ts";
import {
  listFlakyTests,
  listRerunCounts,
  searchTestFile,
  type FlakyRecord,
  type RerunCount,
} from "./flaky.ts";
import {
  currentLoad,
  isTimeoutOutcome,
  judgeCheck,
  waitForQuiet,
} from "./notcode.ts";
import { taskChangedFiles } from "./review.ts";
import { baseRef, commitOf, git, headOf, noMergeCommits, treeOf } from "./git.ts";
import { projectLogDirectoryFor } from "./log.ts";
import {
  acquireCheckPlace,
  checkQueueOf,
  checksWorkerNode,
  releaseCheckPlace,
  setCheckQueueForProject,
} from "./check-queue.ts";
import { execLogName, runExecLink } from "./exec-link.ts";
import { linkOutput } from "./work.ts";
import { checkPlanOf, type CheckPlan } from "./check-plan.ts";
import { filesExecMade, uncommittedStatus } from "./exec-record.ts";
import { acquireWorkerPlace } from "./node-check.ts";
import type { WorkerNodeHost } from "./node-session.ts";
import {
  createMergeAttempts,
  createProjectMerger,
  mergeContextOf,
  recreateGateWorktree,
  removeGate,
  type MergeAttempts,
  type MergeContext,
} from "./merge.ts";
import {
  loadProjectSettings,
  loadProjectSettingsSync,
  resolveProjectSettings,
  type ProjectSettings,
  type ResolvedProjectSettings,
} from "./settings.ts";
import {
  claimCheckRun,
  isLatestCheckRun,
  readCheckRecord,
  saveCheckRecord,
} from "./state.ts";
import {
  ensureWorktree,
  gateWorktreePath,
  resolveRemote,
  workBranch,
  worktreePath,
  type EnsureWorktreeOptions,
  type WorktreeResult,
} from "./worktree.ts";

/** Options shared by the low-level project runners. */
export interface ProjectRunnerOptions {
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
  readonly mergeAttempts?: MergeAttempts | undefined;
  /** Replaces ssh, so a test can use a fake worker node. */
  readonly nodes?: WorkerNodeHost | undefined;
}

function resolveContext(options: ProjectRunnerOptions): MergeContext {
  const settings = resolveRemote(
    options.projectPath,
    resolveProjectSettings(
      options.settings ?? loadProjectSettingsSync(options.projectPath),
    ),
  );
  return mergeContextOf({
    projectPath: options.projectPath,
    ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
    settings,
    ...(options.store === undefined ? {} : { store: options.store }),
    ...(options.logDirectory === undefined ? {} : { logDirectory: options.logDirectory }),
    home: options.home,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.mergeAttempts === undefined ? {} : { attempts: options.mergeAttempts }),
    ...(options.nodes === undefined ? {} : { nodes: options.nodes }),
  });
}

export interface ProjectCheckOptions extends ProjectRunnerOptions {
  readonly task: Task;
  readonly signal?: AbortSignal | undefined;
  /** Tells the task when its check waits for a place and when the command starts. */
  readonly wait?: CheckWaitHooks | undefined;
}

function failedCheck(
  reason: string,
  log = "",
  outcome: CheckRunOutcome["outcome"] = undefined,
): CheckRunOutcome {
  return {
    passed: false,
    reason,
    log,
    rerun: false,
    note: undefined,
    passedOnRerun: [],
    failedBy: new Map(),
    outcome,
    reruns: 0,
  };
}

function passedCheck(log = "", changed?: boolean): CheckRunOutcome {
  return {
    passed: true,
    reason: "",
    ...(changed === undefined ? {} : { changed }),
    log,
    rerun: false,
    note: undefined,
    passedOnRerun: [],
    failedBy: new Map(),
    outcome: undefined,
    reruns: 0,
  };
}

/** Runs a task's checks on its branch commit in a fresh gate worktree. */
async function clearCheckGates(
  projectPath: string,
  parentGate: string,
  home: string,
  keepRunId: string,
): Promise<void> {
  let entries: string[] = [];
  try {
    entries = readdirSync(parentGate);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith("run-")) continue;
    if (entry === `run-${keepRunId}`) continue;
    await removeGate(projectPath, join(parentGate, entry), home);
  }
  try {
    rmdirSync(parentGate);
  } catch {
    // Another run still holds its own folder under this task's gate folder.
  }
}

export async function runProjectChecks(
  options: ProjectCheckOptions,
): Promise<CheckRunOutcome> {
  const task = options.task;
  // A read-only task works in another task's worktree: with no branch of its
  // own there is nothing to check.
  if (
    (task.review !== undefined || task.treeOf !== undefined) &&
    commitOf(options.projectPath, `refs/heads/${workBranch(task.id)}`) === undefined
  ) {
    return passedCheck("", false);
  }
  const context = resolveContext(options);
  const settings = resolveProjectSettings(
    context.settings ?? loadProjectSettingsSync(options.projectPath),
  );
  const logDirectory = projectLogDirectoryFor(options);
  const now = options.clock ?? Date.now;
  const runId = randomUUID();
  if (context.store !== undefined) {
    claimCheckRun(context.store, options.projectPath, task.id, runId, now());
  }
  const saveRecord = (record: {
    readonly revision: number;
    readonly commit: string;
    readonly passed: boolean;
    readonly work?: readonly string[] | undefined;
    readonly changedTree?: boolean | undefined;
    readonly reason?: string | undefined;
    readonly log?: string | undefined;
    readonly plan?: CheckPlan | undefined;
  }): void => {
    if (options.signal?.aborted === true) return;
    if (
      context.store === undefined ||
      !isLatestCheckRun(context.store, options.projectPath, task.id, runId)
    ) {
      return;
    }
    saveCheckRecord(context.store, options.projectPath, {
      taskId: task.id,
      repository: options.projectPath,
      revision: record.revision,
      commit: record.commit,
      passed: record.passed,
      work: record.work ?? [],
      changedTree: record.changedTree === true,
      ...(record.reason === undefined ? {} : { reason: record.reason }),
      ...(record.log === undefined ? {} : { log: record.log }),
      ...(record.plan === undefined ? {} : { plan: record.plan }),
      at: now(),
    });
  };
  const ensured = ensureWorktree({
    projectPath: options.projectPath,
    settings,
    taskId: task.id,
    fetch: true,
    mergeMain: false,
  });
  if (ensured.kind !== "ready") {
    const reason = ensured.message;
    saveRecord({ revision: task.head, commit: "", passed: false, reason });
    return failedCheck(reason);
  }
  const commit = headOf(ensured.path) ?? commitOf(options.projectPath, workBranch(task.id));
  if (task.changed === false) {
    saveRecord({ revision: task.head, commit: commit ?? "", passed: true });
    return passedCheck();
  }
  if (task.rules.checks.length === 0) {
    // A task with no checks need not say it changed nothing: look. The
    // diff is from where the branch left main, so main moving on is no change.
    const main = commitOf(options.projectPath, baseRef(settings));
    const status = git(ensured.path, ["status", "--porcelain", "--untracked-files=normal"]);
    const unchanged =
      main !== undefined &&
      commit !== undefined &&
      git(options.projectPath, ["diff", "--quiet", `${main}...${commit}`]).ok &&
      status.ok &&
      status.out.length === 0;
    if (unchanged) {
      saveRecord({ revision: task.head, commit, passed: true });
      return passedCheck("", false);
    }
    if (task.review !== undefined || task.treeOf !== undefined) {
      const reason = "a review changed files; it may only read";
      saveRecord({ revision: task.head, commit: commit ?? "", passed: false, reason });
      return failedCheck(reason);
    }
  }
  if (commit === undefined) {
    const reason = "the task branch has no commit to check";
    saveRecord({ revision: task.head, commit: "", passed: false, reason });
    return failedCheck(reason);
  }
  const onNode = checksWorkerNode(settings) !== undefined;
  const parentGate = onNode
    ? undefined
    : gateWorktreePath(options.projectPath, settings, `task-${task.id}`);
  const gate = parentGate === undefined ? undefined : join(parentGate, `run-${runId}`);
  if (parentGate !== undefined && gate !== undefined) {
    await clearCheckGates(options.projectPath, parentGate, context.home, runId);
    const recreated = await recreateGateWorktree(
      options.projectPath,
      gate,
      commit,
      context.home,
    );
    if (recreated !== undefined) {
      saveRecord({ revision: task.head, commit, passed: false, reason: recreated });
      return failedCheck(recreated);
    }
  }
  const signal = options.signal ?? new AbortController().signal;
  try {
    const checkCommands = taskCheckDefinitions(task, settings);
    const checks = checkQueueOf(settings);
    const store = context.store;
    const open = taskLinks(task).find((link) => link.state === "open");
    const logName =
      (open === undefined ? undefined : execLogName(task, open)) ??
      `task-${task.id}-r${task.head}-check`;
    const aborted = (): boolean => signal.aborted;
    const checkRoot = gate ?? ensured.path;
    const runAttempt = async (): Promise<{
      readonly outcome: CheckRunOutcome;
      readonly load: MachineLoad;
    }> => {
      let nodeRelease: (() => void) | undefined;
      let commandCwd = gate;
      let commandRunner:
        | ((payload: import("./commands.ts").RunLinePayload) => Promise<import("./commands.ts").CommandOutcome>)
        | undefined;
      if (onNode) {
        const ready = await acquireWorkerPlace({
          home: context.home,
          projectPath: options.projectPath,
          settings,
          repository: options.projectPath,
          commit,
          kind: "task",
          signal,
          ...(options.wait === undefined ? {} : { wait: options.wait }),
          ...(context.timerClock === undefined ? {} : { timerClock: context.timerClock }),
          ...(options.nodes === undefined ? {} : { nodes: options.nodes }),
          ...(context.env === undefined ? {} : { env: context.env }),
        });
        if (ready.kind === "cancelled") {
          return { outcome: failedCheck("cancelled"), load: currentLoad() };
        }
        if (ready.kind === "failed") {
          return { outcome: failedCheck(ready.reason), load: currentLoad() };
        }
        if (ready.kind === "ready") {
          commandCwd = ready.place.tree;
          commandRunner = ready.place.run;
          nodeRelease = ready.release;
        }
      }
      let heldCheckPlace = false;
      if (!onNode && checks !== undefined) {
        const acquired = await acquireCheckPlace({
          projectPath: options.projectPath,
          queue: checks.queue,
          places: checks.places,
          kind: "task",
          signal,
          ...(options.wait?.onWait === undefined ? {} : { onWait: options.wait.onWait }),
          ...(options.wait?.onStart === undefined ? {} : { onStart: options.wait.onStart }),
        });
        if (!acquired) {
          nodeRelease?.();
          return { outcome: failedCheck("cancelled"), load: currentLoad() };
        }
        heldCheckPlace = true;
      }
      try {
        const cwd = commandCwd ?? gate;
        if (cwd === undefined) {
          return {
            outcome: failedCheck("the task branch has no tree to check"),
            load: currentLoad(),
          };
        }
        const prepared = await runPrepareCommands({
          cwd,
          commands: settings.prepare,
          logDirectory,
          logName: `${logName}-prepare`,
          timeoutSecs: settings.commandTimeoutSecs,
          ...(settings.stallSecs === undefined ? {} : { stallSecs: settings.stallSecs }),
          ...(context.env === undefined ? {} : { env: context.env }),
          ...(context.timerClock === undefined ? {} : { timerClock: context.timerClock }),
          signal,
          readNothingAnswer: false,
          ...(commandRunner === undefined ? {} : { runner: commandRunner }),
        });
        if (prepared.kind === "failed") {
          return {
            outcome: failedCheck(prepared.reason ?? "prepare failed", prepared.log ?? ""),
            load: currentLoad(),
          };
        }
        const result = await runCheckCommands({
          cwd,
          commands: checkCommands,
          logDirectory,
          logName,
          timeoutSecs: settings.commandTimeoutSecs,
          ...(settings.stallSecs === undefined ? {} : { stallSecs: settings.stallSecs }),
          rerun: settings.check.rerun,
          ...(context.env === undefined ? {} : { env: context.env }),
          ...(context.timerClock === undefined ? {} : { timerClock: context.timerClock }),
          signal,
          ...(store === undefined ? {} : { store }),
          repository: options.projectPath,
          projectPath: options.projectPath,
          taskId: task.id,
          flakyTask: settings.check.flakyTask,
          ...(context.clock === undefined ? {} : { now: context.clock }),
          ...(commandRunner === undefined ? {} : { runner: commandRunner }),
        });
        return { outcome: result, load: currentLoad() };
      } finally {
        nodeRelease?.();
        if (heldCheckPlace) releaseCheckPlace(options.projectPath);
      }
    };

    const changedFiles = (): readonly string[] =>
      taskChangedFiles(options.projectPath, settings, task.id);
    const judge = (result: CheckRunOutcome, load: MachineLoad) => {
      const failure = result.failure;
      const testName = failure?.testNames[0] ?? failure?.testFailures[0]?.name;
      const withFile: CheckRunOutcome =
        failure === undefined || failure.testFile !== undefined || testName === undefined
          ? result
          : {
              ...result,
              failure: { ...failure, testFile: searchTestFile(checkRoot, testName) },
            };
      return judgeCheck({
        outcome: withFile,
        changedFiles: changedFiles(),
        root: checkRoot,
        load,
        ...(settings.check.flakyLoadLimit === undefined
          ? {}
          : { flakyLoadLimit: settings.check.flakyLoadLimit }),
      });
    };
    const waitQuiet = (): Promise<boolean> =>
      waitForQuiet({
        ...(settings.check.loadLimit === undefined
          ? {}
          : { loadLimit: settings.check.loadLimit }),
        ...(context.timerClock === undefined ? {} : { clock: context.timerClock }),
        signal,
      });
    const settleSecond = (
      second: CheckRunOutcome,
      secondLoad: MachineLoad,
      record: CheckWaitRecord,
    ): CheckRunOutcome => {
      if (second.passed) return second;
      const verdict = judge(second, secondLoad);
      const repeatedTimeout =
        record.mode === "not-code" && isTimeoutOutcome(second);
      if (verdict.action === "pass") return second;
      if (verdict.action === "code" && !repeatedTimeout) return second;
      const reason = `check failed 2 times: ${second.reason}`;
      return { ...second, passed: false, reason, waitForPerson: true };
    };

    const savedWait = store === undefined ? undefined : readCheckWait(store, task.id);
    const resumeWait =
      savedWait !== undefined &&
      savedWait.repository === options.projectPath &&
      savedWait.revision === task.head
        ? savedWait
        : undefined;
    if (store !== undefined && savedWait !== undefined && resumeWait === undefined) {
      clearCheckWait(store, task.id);
    }

    let outcome: CheckRunOutcome;
    if (resumeWait !== undefined) {
      const quiet = await waitQuiet();
      if (!quiet || aborted()) {
        outcome = failedCheck("cancelled");
      } else {
        const second = await runAttempt();
        if (aborted()) {
          outcome = failedCheck("cancelled");
        } else {
          if (store !== undefined) clearCheckWait(store, task.id);
          outcome = settleSecond(second.outcome, second.load, resumeWait);
        }
      }
    } else {
      const first = await runAttempt();
      if (
        first.outcome.passed ||
        aborted() ||
        first.outcome.reason === "cancelled"
      ) {
        outcome = first.outcome;
      } else {
        const verdict = judge(first.outcome, first.load);
        if (verdict.action === "wait-code" || verdict.action === "wait-untouched") {
          const record: CheckWaitRecord = {
            taskId: task.id,
            repository: options.projectPath,
            revision: task.head,
            mode: verdict.action === "wait-untouched" ? "untouched" : "not-code",
            failure: verdict.failure,
            ...(verdict.testName === undefined ? {} : { testName: verdict.testName }),
          };
          if (store !== undefined) saveCheckWait(store, record);
          const quiet = await waitQuiet();
          if (!quiet || aborted()) {
            outcome = failedCheck("cancelled");
          } else {
            const second = await runAttempt();
            if (aborted()) {
              outcome = failedCheck("cancelled");
            } else {
              if (store !== undefined) clearCheckWait(store, task.id);
              outcome = settleSecond(second.outcome, second.load, record);
            }
          }
        } else {
          outcome = first.outcome;
        }
      }
    }
    let work: readonly string[] = [];
    let changedTree = false;
    if (outcome.passed) {
      const main = commitOf(options.projectPath, baseRef(settings));
      if (main !== undefined) {
        work = noMergeCommits(options.projectPath, main, commit);
        const checkedTree = treeOf(options.projectPath, commit);
        const mainTree = treeOf(options.projectPath, main);
        changedTree =
          checkedTree !== undefined &&
          mainTree !== undefined &&
          checkedTree !== mainTree;
      }
    }
    const liveStatus = uncommittedStatus(
      ensured.path,
      filesExecMade(store, options.projectPath, task.id),
    );
    const worktreeDirty = !liveStatus.ok || liveStatus.out.length > 0;
    const changedNothing =
      outcome.passed && work.length === 0 && !changedTree && !worktreeDirty;
    saveRecord({
      revision: task.head,
      commit,
      passed: outcome.passed,
      work,
      changedTree,
      ...(outcome.passed ? {} : { reason: outcome.reason }),
      log: outcome.log,
      plan: checkPlanOf(
        task,
        settings,
        store === undefined ? undefined : readCheckRecord(store, options.projectPath, task.id)?.plan,
      ),
    });
    return changedNothing ? { ...outcome, changed: false } : outcome;
  } finally {
    if (gate !== undefined) {
      await removeGate(options.projectPath, gate, context.home);
    }
    if (parentGate !== undefined) {
      try {
        rmdirSync(parentGate);
      } catch {
        // A newer run of this task still holds its own gate under the folder.
      }
    }
  }
}

/** Runs the commands a task stands at: its exec link in the work tree, or its project's check. */
async function runTaskCommands(options: ProjectCheckOptions): Promise<CheckRunResult> {
  if (workTreeLink(options.task) !== undefined) {
    const settings = resolveProjectSettings(
      options.settings ?? loadProjectSettingsSync(options.projectPath),
    );
    return runExecLink({
      ...options,
      settings,
      signal: options.signal ?? new AbortController().signal,
    });
  }
  const outcome = await runProjectChecks(options);
  return {
    passed: outcome.passed,
    ...(outcome.changed === false ? { changed: false } : {}),
    ...(outcome.passed ? {} : { reason: outcome.reason }),
    ...(outcome.waitForPerson === true ? { waitForPerson: true } : {}),
  };
}

/** Creates the real check runner for a project. */
export function createProjectCheckRunner(options: ProjectRunnerOptions): TaskCheckRunner {
  const context = resolveContext(options);
  return {
    run(task: Task, signal?: AbortSignal, wait?: CheckWaitHooks): Promise<CheckRunResult> {
      return runTaskCommands({
        projectPath: context.projectPath,
        settings: context.settings,
        ...(context.projectId === undefined ? {} : { projectId: context.projectId }),
        ...(context.store === undefined ? {} : { store: context.store }),
        ...(context.logDirectory === undefined ? {} : { logDirectory: context.logDirectory }),
        home: context.home,
        ...(context.env === undefined ? {} : { env: context.env }),
        ...(context.clock === undefined ? {} : { clock: context.clock }),
        ...(context.timerClock === undefined ? {} : { timerClock: context.timerClock }),
        ...(context.nodes === undefined ? {} : { nodes: context.nodes }),
        task,
        ...(signal === undefined ? {} : { signal }),
        ...(wait === undefined ? {} : { wait }),
      });
    },
  };
}

/** Creates the real merger for a project. */
export function createProjectMergerFor(options: ProjectRunnerOptions): TaskMerger {
  return createProjectMerger(resolveContext(options));
}

export { createProjectMerger };

export interface ProjectPrepareOutcome {
  readonly task: Task;
  readonly kind: "ready" | "nothing" | "failed" | "conflict" | "skipped";
  readonly answer?: string | undefined;
  readonly reason?: string | undefined;
  readonly log?: string | undefined;
  readonly worktree?: string | undefined;
}

/** Runs prepare commands for a task in its worktree and advances the task. */
export async function runProjectPrepare(
  tasks: Tasks,
  taskId: string,
  options: ProjectRunnerOptions & { readonly signal?: AbortSignal | undefined },
): Promise<ProjectPrepareOutcome> {
  let task = tasks.get(taskId);
  if (task === undefined) throw new TaskRuleError(`there is no task "${taskId}"`);
  if (task.state === "queued") {
    task = tasks.start(taskId, { prepare: true });
  }
  if (
    task.state === "working" &&
    task.step === "work" &&
    task.prepareAgain === true
  ) {
    task = tasks.restartPrepare(taskId);
  }
  if (task.state !== "working" || task.step !== "prepare") {
    return { task, kind: "skipped" };
  }
  const aborted = (): boolean => options.signal?.aborted === true;
  if (aborted()) return { task, kind: "skipped" };
  const run = task.prepareRun;
  const context = resolveContext(options);
  const settings = resolveProjectSettings(
    context.settings ?? loadProjectSettingsSync(options.projectPath),
  );
  const logDirectory = projectLogDirectoryFor(options);
  const ensured = ensureWorktree({
    projectPath: options.projectPath,
    settings,
    taskId,
    fetch: true,
    mergeMain: true,
  });
  if (ensured.kind === "conflict") {
    const next = tasks.prepareConflicted(taskId, ensured.message, run);
    return {
      task: next,
      kind: "conflict",
      reason: ensured.message,
      worktree: ensured.path,
    };
  }
  if (ensured.kind === "failed") {
    const reason = ensured.message;
    const next = tasks.prepareFailed(taskId, reason, run);
    return { task: next, kind: "failed", reason };
  }
  const firstPrepare = task.head === 0 && task.prepareRun === 1;
  const result: PrepareResult = await runPrepareCommands({
    cwd: ensured.path,
    commands: settings.prepare,
    logDirectory,
    logName: `task-${taskId}-prepare-r${run}`,
    timeoutSecs: settings.commandTimeoutSecs,
    ...(settings.stallSecs === undefined ? {} : { stallSecs: settings.stallSecs }),
    ...(context.env === undefined ? {} : { env: context.env }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    readNothingAnswer: firstPrepare,
  });
  if (aborted()) {
    return { task: tasks.get(taskId) ?? task, kind: "skipped", worktree: ensured.path };
  }
  if (result.kind === "nothing") {
    if (task.head > 0) {
      const next = tasks.finishPrepare(taskId, run);
      return {
        task: next,
        kind: "ready",
        log: result.log,
        worktree: ensured.path,
      };
    }
    const answer = result.answer ?? "nothing to do";
    const next = tasks.prepareNothingToDo(taskId, answer, run);
    return {
      task: next,
      kind: "nothing",
      answer,
      log: result.log,
      worktree: ensured.path,
    };
  }
  if (result.kind === "failed") {
    const reason = result.reason ?? "prepare failed";
    const next = tasks.prepareFailed(taskId, reason, run);
    return {
      task: next,
      kind: "failed",
      reason,
      log: result.log,
      worktree: ensured.path,
    };
  }
  const next = tasks.finishPrepare(taskId, run);
  return { task: next, kind: "ready", log: result.log, worktree: ensured.path };
}

/** Input for opening a task on a project, with settings defaults filled. */
export type ProjectTaskInput = Omit<OpenTaskInput, "rules"> & {
  readonly rules?: Partial<TaskRuleInput> & {
    readonly queue?: string | undefined;
    readonly checks?: readonly string[] | undefined;
  };
};

/** Opens a task with the project's defaults. */
export function openProjectTask(
  tasks: Tasks,
  input: ProjectTaskInput,
  settings: ProjectSettings,
  options: OpenTaskOptions = {},
): Task {
  const full = resolveProjectSettings(settings);
  const given = input.rules ?? {};
  const queue = given.queue ?? full.defaultQueue;
  // A review changes nothing: no checks, and it is done with its last message.
  const review = input.review !== undefined || input.treeOf !== undefined;
  const checks = review
    ? []
    : given.checks !== undefined
      ? given.checks
      : full.checks.map((command) => (typeof command === "string" ? command : command.run));
  // With no check nothing speaks for code, so it waits to be accepted (D9).
  const unchecked = input.owner.type === "project" && checks.length === 0;
  const rules: TaskRuleInput = {
    queue,
    checks,
    doneBy: review ? "checks" : unchecked ? "accept" : (given.doneBy ?? full.doneBy),
    ...(given.after === undefined ? {} : { after: given.after }),
    ...(given.start === undefined ? {} : { start: given.start }),
    openerAuthorised: given.openerAuthorised ?? full.openerMayAccept === true,
  };
  return tasks.open(
    {
      ...(input.id === undefined ? {} : { id: input.id }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.brief === undefined ? {} : { brief: input.brief }),
      ...(input.openerText === undefined ? {} : { openerText: input.openerText }),
      ...(input.review === undefined ? {} : { review: input.review }),
      ...(input.treeOf === undefined ? {} : { treeOf: input.treeOf }),
      ...(input.reviewAutomatic === true ? { reviewAutomatic: true } : {}),
      ...(input.reviewSeries === undefined ? {} : { reviewSeries: input.reviewSeries }),
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.kind === undefined ? {} : { kind: input.kind }),
      ...(input.then === undefined ? {} : { then: input.then }),
      owner: input.owner,
      opener: input.opener,
      message: input.message,
      ...(input.sender === undefined ? {} : { sender: input.sender }),
      rules,
    },
    options,
  );
}

export interface ProjectsOptions {
  readonly store: Store;
  readonly projectPath?: string | undefined;
  readonly path?: string | undefined;
  readonly project?: string | undefined;
  readonly root?: string | undefined;
  readonly projectId?: string | undefined;
  /** An already opened tasks module; otherwise one is opened with these runners. */
  readonly tasks?: Tasks | undefined;
  readonly settings?: ProjectSettings | undefined;
  readonly home: string;
  readonly logDirectory?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly clock?: (() => number) | undefined;
  readonly timerClock?: Clock | undefined;
  readonly log?: ((message: string) => void) | undefined;
  readonly mergeAttempts?: MergeAttempts | undefined;
  readonly maxCheckFailures?: number | undefined;
  readonly queuePlaces?: Readonly<Record<string, number>> | undefined;
  readonly agents?: TasksOptions["agents"] | undefined;
  readonly agentsSettings?: TasksOptions["agentsSettings"] | undefined;
  readonly agentSettings?: TasksOptions["agentSettings"] | undefined;
  readonly agentLimiter?: TasksOptions["agentLimiter"] | undefined;
  readonly limiter?: TasksOptions["limiter"] | undefined;
  /** Replaces ssh, so a test can use a fake worker node. */
  readonly nodes?: WorkerNodeHost | undefined;
}

/** The projects module for one project folder, with its tasks module wired in. */
export interface Projects {
  readonly projectPath: string;
  readonly store: Store;
  readonly tasks: Tasks;
  readonly checkRunner: TaskCheckRunner;
  readonly merger: TaskMerger;
  settings(): ResolvedProjectSettings;
  /** Uses already validated settings for opens, prepares, checks and merges after this call. */
  applySettings(settings: ResolvedProjectSettings): void;
  reloadSettings(): Promise<ResolvedProjectSettings>;
  openTask(input: ProjectTaskInput, options?: OpenTaskOptions): Task;
  ensureWorktree(taskId: string, options?: Partial<EnsureWorktreeOptions>): WorktreeResult;
  worktreePath(taskId: string): string;
  prepare(taskId: string, signal?: AbortSignal): Promise<Task>;
  runPrepare(taskId: string, signal?: AbortSignal): Promise<ProjectPrepareOutcome>;
  prepareTask(taskId: string, signal?: AbortSignal): Promise<ProjectPrepareOutcome>;
  runChecks(taskId: string): Promise<Task>;
  runMerge(taskId: string): Promise<Task>;
  /** The end of what an exec link's commands wrote, while they run and after. */
  linkOutput(task: Task, link: TaskLink): string | undefined;
  flakyTests(): readonly FlakyRecord[];
  rerunCounts(): readonly RerunCount[];
}

/** Opens the projects module for one project folder. */
export function openProjects(options: ProjectsOptions): Projects {
  const projectPath = options.projectPath ?? options.path ?? options.project ?? options.root;
  if (projectPath === undefined) throw new TaskRuleError("openProjects needs a projectPath");
  let settings = resolveProjectSettings(
    options.settings ?? loadProjectSettingsSync(projectPath),
  );
  const logDirectory = options.logDirectory;
  const context: MergeContext = {
    projectPath,
    ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
    get settings() {
      return settings;
    },
    store: options.store,
    ...(logDirectory === undefined ? {} : { logDirectory }),
    home: options.home,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
    ...(options.log === undefined ? {} : { log: options.log }),
    attempts: options.mergeAttempts ?? createMergeAttempts(),
    ...(options.nodes === undefined ? {} : { nodes: options.nodes }),
  };
  const checkRunner: TaskCheckRunner = {
    run(task: Task, signal?: AbortSignal, wait?: CheckWaitHooks): Promise<CheckRunResult> {
      return runTaskCommands({
        projectPath,
        ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
        settings,
        store: options.store,
        ...(logDirectory === undefined ? {} : { logDirectory }),
        home: options.home,
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.clock === undefined ? {} : { clock: options.clock }),
        ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
        ...(options.nodes === undefined ? {} : { nodes: options.nodes }),
        task,
        ...(signal === undefined ? {} : { signal }),
        ...(wait === undefined ? {} : { wait }),
      });
    },
  };
  const merger = createProjectMerger(context);
  const runnerOptions: ProjectRunnerOptions = {
    projectPath,
    ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
    settings,
    store: options.store,
    ...(logDirectory === undefined ? {} : { logDirectory }),
    home: options.home,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
  };
  const queuePlaces =
    options.queuePlaces ??
    Object.fromEntries(
      Object.entries(settings.queues).map(([name, queue]) => [name, queue.places]),
    );
  const taskOptions: TasksOptions = {
    store: options.store,
    checks: checkRunner,
    merge: merger,
    projectSettings: settings,
    queuePlaces,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.maxCheckFailures === undefined
      ? {}
      : { maxCheckFailures: options.maxCheckFailures }),
    ...(options.agents === undefined ? {} : { agents: options.agents }),
    ...(options.agentsSettings === undefined
      ? {}
      : { agentsSettings: options.agentsSettings }),
    ...(options.agentSettings === undefined
      ? {}
      : { agentSettings: options.agentSettings }),
    ...(options.agentLimiter === undefined
      ? {}
      : { agentLimiter: options.agentLimiter }),
    ...(options.limiter === undefined ? {} : { limiter: options.limiter }),
  };
  const tasks = options.tasks ?? openTasks(taskOptions);
  return {
    projectPath,
    store: options.store,
    tasks,
    checkRunner,
    merger,
    settings: () => settings,
    applySettings(next) {
      settings = resolveProjectSettings(next);
      setCheckQueueForProject(projectPath, settings);
      if (options.tasks === undefined) tasks.setProjectSettings(undefined, settings);
    },
    async reloadSettings() {
      settings = resolveProjectSettings(await loadProjectSettings(projectPath));
      setCheckQueueForProject(projectPath, settings);
      if (options.tasks === undefined) tasks.setProjectSettings(undefined, settings);
      return settings;
    },
    openTask(input, openOptions) {
      const kind = input.review === undefined ? "work" : "review";
      const chain = input.review === undefined && input.treeOf === undefined
        ? openingChain(settings, input.kind, input.rules?.queue ?? settings.defaultQueue, input.then) : undefined;
      // The task is in the queue of its own link and starts from its brief.
      const work = settings.kinds === undefined || chain === undefined
        ? undefined : (chain[ownLinkPosition(chain)] ?? chain.find((link) => link.doer === "agent"));
      const workBrief = work?.brief === GENERATED_WORK_BRIEF ? undefined : work?.brief;
      const briefName = input.treeOf !== undefined ? input.brief : workBrief;
      const brief = briefName !== undefined
        ? { message: `${input.message}${BRIEF_SEPARATOR}${readFileSync(join(projectPath, ".operad", "brief", briefName), "utf8")}`, brief: `.operad/brief/${briefName}` }
        : composeBrief(projectPath, kind, input.message);
      return openProjectTask(
        tasks,
        {
          ...input,
          ...(work?.queue === undefined || input.rules?.queue !== undefined ? {} : { rules: { ...input.rules, queue: work.queue } }),
          message: brief.message,
          brief: brief.brief,
          openerText: input.message,
        },
        settings,
        openOptions,
      );
    },
    ensureWorktree(taskId, overrides = {}) {
      return ensureWorktree({
        projectPath,
        settings,
        taskId,
        ...overrides,
      });
    },
    worktreePath(taskId) {
      return worktreePath(projectPath, settings, taskId);
    },
    async prepare(taskId, signal) {
      const outcome = await runProjectPrepare(tasks, taskId, {
        ...runnerOptions,
        settings,
        ...(signal === undefined ? {} : { signal }),
      });
      return outcome.task;
    },
    async runPrepare(taskId, signal) {
      return runProjectPrepare(tasks, taskId, {
        ...runnerOptions,
        settings,
        ...(signal === undefined ? {} : { signal }),
      });
    },
    async prepareTask(taskId, signal) {
      return runProjectPrepare(tasks, taskId, {
        ...runnerOptions,
        settings,
        ...(signal === undefined ? {} : { signal }),
      });
    },
    async runChecks(taskId) {
      return tasks.runChecks(taskId);
    },
    async runMerge(taskId) {
      return tasks.runMerge(taskId);
    },
    linkOutput(task, link) {
      return linkOutput({ projectPath, projectId: options.projectId, logDirectory, home: options.home }, task, link);
    },
    flakyTests() {
      return listFlakyTests(options.store, projectPath);
    },
    rerunCounts() {
      return listRerunCounts(options.store);
    },
  };
}

export function projectErrorText(error: unknown): string {
  return messageOf(error);
}

/** Older name of openProjectTask. */
export const openTask = openProjectTask;

/** Alias of runProjectChecks. */
export const runProjectCheck = runProjectChecks;

/** Opens just the tasks module wired to a project. */
export function projectTasks(options: ProjectsOptions): Tasks {
  return openProjects(options).tasks;
}

export const projectCheckRunner = createProjectCheckRunner;
export const projectMerger = createProjectMergerFor;
export const openProject = openProjects;
