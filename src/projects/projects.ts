/**
 * The projects module: project settings, worktrees, prepare commands, checks,
 * the merge queue and the check of the merged main branch (ADR 0002 D3, D5,
 * D9). It supplies the real check runner and merger to the tasks module.
 */

import { join } from "node:path";
import { messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";
import { TaskRuleError } from "../tasks/errors.ts";
import type {
  CheckRunResult,
  OpenTaskInput,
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
  type FlakyRecord,
  type RerunCount,
} from "./flaky.ts";
import {
  createProjectMerger,
  mergeContextOf,
  recreateGateWorktree,
  type MergeContext,
} from "./merge.ts";
import {
  loadProjectSettings,
  loadProjectSettingsSync,
  type ProjectSettings,
} from "./settings.ts";
import { saveCheckRecord } from "./state.ts";
import {
  ensureWorktree,
  gateWorktreePath,
  resolveRemote,
  worktreePath,
  type EnsureWorktreeOptions,
  type WorktreeResult,
} from "./worktree.ts";

/** Where a project's check and prepare logs go unless the caller names another folder. */
export function projectLogDirectory(projectPath: string): string {
  return join(projectPath, ".operad", "logs");
}

/** Options shared by the low-level project runners. */
export interface ProjectRunnerOptions {
  readonly projectPath: string;
  readonly settings?: ProjectSettings | undefined;
  readonly store?: Store | undefined;
  readonly logDirectory?: string | undefined;
  readonly home?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly clock?: (() => number) | undefined;
}

function resolveContext(options: ProjectRunnerOptions): MergeContext {
  const settings = resolveRemote(
    options.projectPath,
    options.settings ?? loadProjectSettingsSync(options.projectPath),
  );
  return mergeContextOf({
    projectPath: options.projectPath,
    settings,
    ...(options.store === undefined ? {} : { store: options.store }),
    logDirectory: options.logDirectory ?? projectLogDirectory(options.projectPath),
    ...(options.home === undefined ? {} : { home: options.home }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
}

export interface ProjectCheckOptions extends ProjectRunnerOptions {
  readonly task: Task;
  readonly signal?: AbortSignal | undefined;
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

function passedCheck(log = ""): CheckRunOutcome {
  return {
    passed: true,
    reason: "",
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
export async function runProjectChecks(
  options: ProjectCheckOptions,
): Promise<CheckRunOutcome> {
  const task = options.task;
  const context = resolveContext(options);
  const settings = context.settings ?? loadProjectSettingsSync(options.projectPath);
  const logDirectory = context.logDirectory ?? projectLogDirectory(options.projectPath);
  const ensured = ensureWorktree({
    projectPath: options.projectPath,
    settings,
    taskId: task.id,
    fetch: true,
    mergeMain: false,
  });
  if (ensured.kind !== "ready") {
    const reason = ensured.message;
    if (context.store !== undefined) {
      saveCheckRecord(context.store, options.projectPath, {
        taskId: task.id,
        repository: options.projectPath,
        revision: task.head,
        commit: "",
        passed: false,
        reason,
        at: (options.clock ?? Date.now)(),
      });
    }
    return failedCheck(reason);
  }
  const commit = gitHead(ensured.path) ?? commitOfBranch(options.projectPath, task.id);
  if (task.changed === false) {
    if (context.store !== undefined) {
      saveCheckRecord(context.store, options.projectPath, {
        taskId: task.id,
        repository: options.projectPath,
        revision: task.head,
        commit: commit ?? "",
        passed: true,
        at: (options.clock ?? Date.now)(),
      });
    }
    return passedCheck();
  }
  if (task.rules.checks.length === 0) {
    const reason = "a task that changes code needs at least one check";
    if (context.store !== undefined) {
      saveCheckRecord(context.store, options.projectPath, {
        taskId: task.id,
        repository: options.projectPath,
        revision: task.head,
        commit: commit ?? "",
        passed: false,
        reason,
        at: (options.clock ?? Date.now)(),
      });
    }
    return failedCheck(reason);
  }
  if (commit === undefined) {
    const reason = "the task branch has no commit to check";
    if (context.store !== undefined) {
      saveCheckRecord(context.store, options.projectPath, {
        taskId: task.id,
        repository: options.projectPath,
        revision: task.head,
        commit: "",
        passed: false,
        reason,
        at: (options.clock ?? Date.now)(),
      });
    }
    return failedCheck(reason);
  }
  const gate = gateWorktreePath(options.projectPath, settings, task.id);
  const recreated = await recreateGateWorktree(
    options.projectPath,
    gate,
    commit,
    context.home,
  );
  if (recreated !== undefined) {
    if (context.store !== undefined) {
      saveCheckRecord(context.store, options.projectPath, {
        taskId: task.id,
        repository: options.projectPath,
        revision: task.head,
        commit,
        passed: false,
        reason: recreated,
        at: (options.clock ?? Date.now)(),
      });
    }
    return failedCheck(recreated);
  }
  const prepared = await runPrepareCommands({
    cwd: gate,
    commands: settings.prepare,
    logDirectory,
    logName: `task-${task.id}-r${task.head}-check-prepare`,
    timeoutSecs: settings.commandTimeoutSecs,
    ...(settings.stallSecs === undefined ? {} : { stallSecs: settings.stallSecs }),
    ...(context.env === undefined ? {} : { env: context.env }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  let outcome: CheckRunOutcome;
  if (prepared.kind === "failed") {
    outcome = failedCheck(prepared.reason ?? "prepare failed", prepared.log ?? "");
  } else {
    outcome = await runCheckCommands({
      cwd: gate,
      commands: taskCheckDefinitions(task, settings),
      logDirectory,
      logName: `task-${task.id}-r${task.head}-check`,
      timeoutSecs: settings.commandTimeoutSecs,
      ...(settings.stallSecs === undefined ? {} : { stallSecs: settings.stallSecs }),
      rerun: settings.check.rerun,
      ...(context.env === undefined ? {} : { env: context.env }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(context.store === undefined ? {} : { store: context.store }),
      repository: options.projectPath,
      projectPath: options.projectPath,
      taskId: task.id,
      flakyTask: settings.check.flakyTask,
      ...(context.clock === undefined ? {} : { now: context.clock }),
    });
  }
  if (context.store !== undefined) {
    saveCheckRecord(context.store, options.projectPath, {
      taskId: task.id,
      repository: options.projectPath,
      revision: task.head,
      commit,
      passed: outcome.passed,
      reason: outcome.passed ? undefined : outcome.reason,
      log: outcome.log,
      at: (options.clock ?? Date.now)(),
    });
  }
  return outcome;
}

function gitHead(path: string): string | undefined {
  try {
    const result = Bun.spawnSync({
      cmd: ["git", "-C", path, "rev-parse", "HEAD"],
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) return undefined;
    const out = result.stdout.toString().trim();
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

function commitOfBranch(projectPath: string, taskId: string): string | undefined {
  try {
    const result = Bun.spawnSync({
      cmd: ["git", "-C", projectPath, "rev-parse", "--verify", `work/${taskId}^{commit}`],
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) return undefined;
    const out = result.stdout.toString().trim();
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/** Creates the real check runner for a project. */
export function createProjectCheckRunner(options: ProjectRunnerOptions): TaskCheckRunner {
  const context = resolveContext(options);
  return {
    async run(task: Task, signal?: AbortSignal): Promise<CheckRunResult> {
      const outcome = await runProjectChecks({
        projectPath: context.projectPath,
        settings: context.settings,
        ...(context.store === undefined ? {} : { store: context.store }),
        logDirectory: context.logDirectory,
        ...(context.home === undefined ? {} : { home: context.home }),
        ...(context.env === undefined ? {} : { env: context.env }),
        ...(context.clock === undefined ? {} : { clock: context.clock }),
        task,
        ...(signal === undefined ? {} : { signal }),
      });
      return {
        passed: outcome.passed,
        ...(outcome.passed ? {} : { reason: outcome.reason }),
      };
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
  if (task.state !== "working" || task.step !== "prepare") {
    return { task, kind: "skipped" };
  }
  const run = task.prepareRun;
  const context = resolveContext(options);
  const settings = context.settings ?? loadProjectSettingsSync(options.projectPath);
  const logDirectory = context.logDirectory ?? projectLogDirectory(options.projectPath);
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
  const result: PrepareResult = await runPrepareCommands({
    cwd: ensured.path,
    commands: settings.prepare,
    logDirectory,
    logName: `task-${taskId}-prepare-r${run}`,
    timeoutSecs: settings.commandTimeoutSecs,
    ...(settings.stallSecs === undefined ? {} : { stallSecs: settings.stallSecs }),
    ...(context.env === undefined ? {} : { env: context.env }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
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

/** Opens a task with the project's defaults, enforcing at least one check for code. */
export function openProjectTask(
  tasks: Tasks,
  input: ProjectTaskInput,
  settings: ProjectSettings,
): Task {
  const given = input.rules ?? {};
  const queue = given.queue ?? settings.defaultQueue;
  const checks =
    given.checks !== undefined
      ? given.checks
      : settings.checks.map((command) => (typeof command === "string" ? command : command.run));
  if (input.owner.type === "project" && checks.length === 0) {
    throw new TaskRuleError("a task that changes code needs at least one check");
  }
  const rules: TaskRuleInput = {
    queue,
    checks,
    doneBy: given.doneBy ?? settings.doneBy,
    ...(given.after === undefined ? {} : { after: given.after }),
    ...(given.start === undefined ? {} : { start: given.start }),
    ...(given.openerAuthorised === undefined
      ? {}
      : { openerAuthorised: given.openerAuthorised }),
  };
  return tasks.open({
    ...(input.id === undefined ? {} : { id: input.id }),
    owner: input.owner,
    opener: input.opener,
    message: input.message,
    rules,
  });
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
  readonly home?: string | undefined;
  readonly logDirectory?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly clock?: (() => number) | undefined;
  readonly maxCheckFailures?: number | undefined;
  readonly queuePlaces?: Readonly<Record<string, number>> | undefined;
}

/** The projects module for one project folder, with its tasks module wired in. */
export interface Projects {
  readonly projectPath: string;
  readonly store: Store;
  readonly tasks: Tasks;
  readonly checkRunner: TaskCheckRunner;
  readonly merger: TaskMerger;
  settings(): ProjectSettings;
  reloadSettings(): Promise<ProjectSettings>;
  openTask(input: ProjectTaskInput): Task;
  ensureWorktree(taskId: string, options?: Partial<EnsureWorktreeOptions>): WorktreeResult;
  worktreePath(taskId: string): string;
  prepare(taskId: string, signal?: AbortSignal): Promise<Task>;
  runPrepare(taskId: string, signal?: AbortSignal): Promise<ProjectPrepareOutcome>;
  prepareTask(taskId: string, signal?: AbortSignal): Promise<ProjectPrepareOutcome>;
  runChecks(taskId: string): Promise<Task>;
  runMerge(taskId: string): Promise<Task>;
  flakyTests(): readonly FlakyRecord[];
  rerunCounts(): readonly RerunCount[];
}

/** Opens the projects module for one project folder. */
export function openProjects(options: ProjectsOptions): Projects {
  const projectPath = options.projectPath ?? options.path ?? options.project ?? options.root;
  if (projectPath === undefined) throw new TaskRuleError("openProjects needs a projectPath");
  let settings = options.settings ?? loadProjectSettingsSync(projectPath);
  const logDirectory = options.logDirectory ?? projectLogDirectory(projectPath);
  const context: MergeContext = {
    projectPath,
    get settings() {
      return settings;
    },
    store: options.store,
    logDirectory,
    ...(options.home === undefined ? {} : { home: options.home }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  };
  const checkRunner: TaskCheckRunner = {
    async run(task: Task, signal?: AbortSignal): Promise<CheckRunResult> {
      const outcome = await runProjectChecks({
        projectPath,
        settings,
        store: options.store,
        logDirectory,
        ...(options.home === undefined ? {} : { home: options.home }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.clock === undefined ? {} : { clock: options.clock }),
        task,
        ...(signal === undefined ? {} : { signal }),
      });
      return {
        passed: outcome.passed,
        ...(outcome.passed ? {} : { reason: outcome.reason }),
      };
    },
  };
  const merger = createProjectMerger(context);
  const runnerOptions: ProjectRunnerOptions = {
    projectPath,
    settings,
    store: options.store,
    logDirectory,
    ...(options.home === undefined ? {} : { home: options.home }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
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
    queuePlaces,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.maxCheckFailures === undefined
      ? {}
      : { maxCheckFailures: options.maxCheckFailures }),
  };
  const tasks = options.tasks ?? openTasks(taskOptions);
  return {
    projectPath,
    store: options.store,
    tasks,
    checkRunner,
    merger,
    settings: () => settings,
    async reloadSettings() {
      settings = await loadProjectSettings(projectPath);
      return settings;
    },
    openTask(input) {
      return openProjectTask(tasks, input, settings);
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
