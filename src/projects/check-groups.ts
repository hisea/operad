/**
 * A check whose entries name queues (ADR 0002 D8): each entry runs in its own
 * queue's place, on that queue's machine. Entries of different queues run side
 * by side, except on the server's machine: entries there share the task's one
 * tree and run one after another, also when their queues differ. On a worker
 * node each place has a tree of its own, so entries there run side by side, also
 * for two queues that name the same node. The check passes only
 * when every entry passed, and keeps one log: when more than one queue takes
 * part, each line starts with the number of its entry.
 */

import { rm } from "node:fs/promises";
import type { Clock } from "../platform/process-group.ts";
import type { CheckCommand, FailedRerun, ProjectSettings } from "../tasks/project-settings.ts";
import type { CheckWaitHooks } from "../tasks/types.ts";
import {
  acquireCheckPlace,
  checkQueueOf,
  checksWorkerNode,
  releaseCheckPlace,
} from "./check-queue.ts";
import {
  runCheckCommands,
  runPrepareCommands,
  type CheckRunOutcome,
  type CommandOutcome,
  type RunChecksOptions,
  type RunLinePayload,
} from "./commands.ts";
import { createProjectLogger, type CapLogOptions, type ProjectLogger } from "./log.ts";
import { acquireWorkerPlace } from "./node-check.ts";
import type { WorkerNodeHost } from "./node-session.ts";

/** The queue an entry names, absent for a plain command line. */
export function queueOfCheck(command: CheckCommand): string | undefined {
  return typeof command === "string" ? undefined : command.queue;
}

/**
 * The entries of several lists as one list, each distinct entry once. An entry is
 * its command with its queue, whatever its rerun rule: the same command in another queue is
 * another entry and runs in its own place; the same command twice in one list is
 * two entries.
 */
export function distinctChecks(lists: readonly (readonly CheckCommand[])[]): CheckCommand[] {
  const commands: CheckCommand[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    const counted = new Map<string, number>();
    for (const command of list) {
      const identity =
        typeof command === "string"
          ? JSON.stringify([command, null])
          : JSON.stringify([command.run, command.queue ?? null]);
      const occurrence = counted.get(identity) ?? 0;
      counted.set(identity, occurrence + 1);
      const key = `${identity}#${occurrence}`;
      if (seen.has(key)) continue;
      seen.add(key);
      commands.push(command);
    }
  }
  return commands;
}

/** The entries that share one queue, with each entry's number (from 1) in the whole check. */
export interface CheckGroup {
  /** The queue's name; absent when the project has no checks queue and the entries name none. */
  readonly queue: string | undefined;
  readonly commands: readonly CheckCommand[];
  readonly numbers: readonly number[];
}

/**
 * Sorts the entries by queue, in order of first appearance; an entry that
 * names none goes to the project's checks queue. With no entries there is one
 * group with no commands, so the prepare commands still run in a place.
 */
export function groupChecks(
  commands: readonly CheckCommand[],
  settings: Pick<ProjectSettings, "checksQueue">,
): readonly CheckGroup[] {
  if (commands.length === 0) {
    return [{ queue: settings.checksQueue, commands: [], numbers: [] }];
  }
  const order: (string | undefined)[] = [];
  const found = new Map<string | undefined, { commands: CheckCommand[]; numbers: number[] }>();
  commands.forEach((command, index) => {
    const queue = queueOfCheck(command) ?? settings.checksQueue;
    let group = found.get(queue);
    if (group === undefined) {
      group = { commands: [], numbers: [] };
      found.set(queue, group);
      order.push(queue);
    }
    group.commands.push(command);
    group.numbers.push(index + 1);
  });
  return order.map((queue) => {
    const group = found.get(queue);
    return { queue, commands: group?.commands ?? [], numbers: group?.numbers ?? [] };
  });
}

/**
 * One wait hook pair for each group. While any group waits the check says
 * why, even when another group has started; it starts for the task only when
 * no group waits.
 */
export function groupWaitHooks(
  hooks: CheckWaitHooks | undefined,
  count: number,
): readonly CheckWaitHooks[] {
  if (hooks === undefined || count <= 1) return Array.from({ length: count }, () => hooks ?? {});
  const reasons = new Map<number, string>();
  return Array.from({ length: count }, (_, index) => ({
    onWait: (reason: string) => {
      reasons.delete(index);
      reasons.set(index, reason);
      hooks.onWait?.(reason);
    },
    onStart: () => {
      hooks.onBegun?.();
      reasons.delete(index);
      const left = [...reasons.values()].pop();
      if (left === undefined) hooks.onStart?.();
      else hooks.onWait?.(left);
    },
  }));
}

/** A group's log: its own file for reading back what a command wrote, and its lines tagged into the shared log. */
export interface EntryLogger extends ProjectLogger {
  /** Marks the lines that follow as the output of this entry. */
  setEntry(number: number): void;
  /** Writes the line left open, if any, waits for every write to the shared log, and throws the first that failed. */
  flush(): Promise<void>;
  /** Waits for every write to the shared log, whether or not it failed. */
  drain(): Promise<void>;
  /** How many writes to the shared log have not settled; a settled one is not kept. */
  pendingWrites(): number;
}

/** The most characters of a line without an end the shared log holds back; past it the part is written out. */
export const MAX_OPEN_LINE = 16_384;

export function entryLogger(shared: ProjectLogger, own: ProjectLogger): EntryLogger {
  let tag = "";
  let open = "";
  // Only the writes still running: each leaves the set when it settles.
  const writes = new Set<Promise<unknown>>();
  let failure: { readonly error: unknown } | undefined;
  const put = (text: string): void => {
    const write: Promise<unknown> = shared
      .write(text)
      .catch((error: unknown) => {
        failure ??= { error };
      })
      .finally(() => {
        writes.delete(write);
      });
    writes.add(write);
  };
  const drain = async (): Promise<void> => {
    // A write may start while another is awaited: look until none is left.
    while (writes.size > 0) await Promise.all([...writes]);
  };
  return {
    path: own.path,
    async write(text) {
      await own.write(text);
      const lines = (open + text).split("\n");
      open = lines.pop() ?? "";
      while (open.length >= MAX_OPEN_LINE) {
        lines.push(open.slice(0, MAX_OPEN_LINE));
        open = open.slice(MAX_OPEN_LINE);
      }
      if (lines.length > 0) put(lines.map((line) => `${tag}${line}\n`).join(""));
      return own.path;
    },
    cap: () => own.cap(),
    ...(own.writtenBytes === undefined ? {} : { writtenBytes: () => own.writtenBytes?.() ?? 0 }),
    ...(own.readFrom === undefined ? {} : { readFrom: (offset: number) => own.readFrom?.(offset) ?? Promise.resolve("") }),
    setEntry(number) {
      if (open.length > 0) {
        put(`${tag}${open}\n`);
        open = "";
      }
      tag = `[${number}] `;
    },
    async flush() {
      if (open.length > 0) {
        const line = `${tag}${open}\n`;
        open = "";
        put(line);
      }
      await drain();
      if (failure !== undefined) throw failure.error;
    },
    drain,
    pendingWrites: () => writes.size,
  };
}

export interface PlacedChecksOptions {
  readonly settings: ProjectSettings;
  readonly home: string;
  readonly projectPath: string;
  /** The folder the worker node fetches the commit from. */
  readonly repository: string;
  /** The commit a worker node checks out. */
  readonly commit: string | undefined;
  readonly kind: "task" | "merge";
  /** Whether each group takes a place in its queue (and a worker node's tree); false runs here without one. */
  readonly takesPlace: boolean;
  /** Every task whose check runs in this placed check, such as a merge batch. */
  readonly taskIds?: readonly string[] | undefined;
  /** The tree entries run in on this machine. */
  readonly localTree: string | undefined;
  readonly commands: readonly CheckCommand[];
  readonly prepare: readonly string[];
  readonly signal: AbortSignal;
  readonly wait?: CheckWaitHooks | undefined;
  readonly timerClock?: Clock | undefined;
  readonly nodes?: WorkerNodeHost | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly logDirectory: string;
  readonly logName: string;
  readonly logCap?: CapLogOptions | undefined;
  readonly timeoutSecs: number;
  readonly stallSecs?: number | undefined;
  /** The rest of what `runCheckCommands` takes. */
  readonly check: Omit<
    RunChecksOptions,
    | "cwd"
    | "commands"
    | "logDirectory"
    | "logName"
    | "logCap"
    | "signal"
    | "runner"
    | "logger"
    | "onCommand"
    | "timeoutSecs"
    | "stallSecs"
    | "env"
    | "timerClock"
  >;
}

export type PlacedChecksResult =
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "prepare-failed"; readonly reason: string; readonly log: string }
  | { readonly kind: "ran"; readonly outcome: CheckRunOutcome };

function cancelled(result: PlacedChecksResult): boolean {
  return (
    result.kind === "cancelled" ||
    (result.kind === "ran" && !result.outcome.passed && result.outcome.reason === "cancelled")
  );
}

function passedResult(result: PlacedChecksResult): boolean {
  return result.kind === "ran" && result.outcome.passed;
}

/** One outcome for the groups that all passed, with the shared log. */
function passedTogether(results: readonly CheckRunOutcome[], log: string): CheckRunOutcome {
  const notes = results.flatMap((result) => (result.note === undefined ? [] : [result.note]));
  const failedBy = new Map<string, FailedRerun>();
  for (const result of results) for (const [name, rule] of result.failedBy) failedBy.set(name, rule);
  const last = results[results.length - 1];
  return {
    passed: true,
    reason: "",
    log,
    rerun: results.some((result) => result.rerun),
    note: notes.length === 0 ? undefined : notes.join("; "),
    passedOnRerun: results.flatMap((result) => [...result.passedOnRerun]),
    failedBy,
    outcome: last?.outcome,
    reruns: results.reduce((total, result) => total + result.reruns, 0),
  };
}

/**
 * Runs the prepare commands and the entries of a check, each group in its own
 * queue's place on its own machine. Entries on different machines run side by
 * side; entries on this machine run one after another. Never runs a group of a worker node's queue
 * on this machine. Gives the places back however they end.
 */
export async function runPlacedChecks(options: PlacedChecksOptions): Promise<PlacedChecksResult> {
  const groups = groupChecks(options.commands, options.settings);
  const many = groups.length > 1;
  const hooks = groupWaitHooks(options.wait, groups.length);
  const stop = new AbortController();
  // One signal for the groups: it aborts with the caller's, or when one group fails.
  const signal = stop.signal;
  const onCallerAbort = (): void => stop.abort();
  if (options.signal.aborted) stop.abort();
  else options.signal.addEventListener("abort", onCallerAbort, { once: true });
  const shared = await createProjectLogger(options.logDirectory, options.logName, options.logCap);
  const sharedPrepare = many
    ? await createProjectLogger(options.logDirectory, `${options.logName}-prepare`, options.logCap)
    : undefined;
  const ownFiles: string[] = [];
  // Entries on the server's machine share its one tree, so they take turns on it
  // even when their queues differ. A worker node gives each place its own tree,
  // so entries there do not wait for each other.
  let localTurn: Promise<void> = Promise.resolve();

  const runGroup = async (group: CheckGroup, index: number): Promise<PlacedChecksResult> => {
    const queue = checkQueueOf(options.settings, group.queue);
    const onNode = options.takesPlace && checksWorkerNode(options.settings, group.queue) !== undefined;
    const groupHooks = hooks[index] ?? {};
    let release: (() => void) | undefined;
    let placeToken: number | undefined;
    const commandLines = group.commands.map((command) => (typeof command === "string" ? command : command.run));
    let cwd = options.localTree;
    let runner: ((payload: RunLinePayload) => Promise<CommandOutcome>) | undefined;
    let local = true;
    if (onNode) {
      if (options.commit === undefined) {
        return { kind: "failed", reason: "the merged candidate has no commit" };
      }
      const ready = await acquireWorkerPlace({
        home: options.home,
        projectPath: options.projectPath,
        settings: options.settings,
        repository: options.repository,
        commit: options.commit,
        kind: options.kind,
        ...(group.queue === undefined ? {} : { queue: group.queue }),
        signal,
        wait: groupHooks,
        ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
        ...(options.nodes === undefined ? {} : { nodes: options.nodes }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.check.taskId === undefined ? {} : { taskId: options.check.taskId }),
        taskIds: options.taskIds ?? (options.check.taskId === undefined ? [] : [options.check.taskId]),
        commands: commandLines,
      });
      if (ready.kind === "cancelled") return { kind: "cancelled" };
      if (ready.kind === "failed") return { kind: "failed", reason: ready.reason };
      if (ready.kind === "ready") {
        cwd = ready.place.tree;
        runner = ready.place.run;
        release = ready.release;
        local = false;
      }
    } else if (queue !== undefined && options.takesPlace) {
      const held = await acquireCheckPlace({
        projectPath: options.projectPath,
        queue: queue.queue,
        places: queue.places,
        line: queue.line,
        kind: options.kind,
        signal,
        ...(options.check.taskId === undefined ? {} : { taskId: options.check.taskId }),
        taskIds: options.taskIds ?? (options.check.taskId === undefined ? [] : [options.check.taskId]),
        commands: commandLines,
        onAcquired: (token) => {
          placeToken = token;
        },
        ...(groupHooks.onWait === undefined ? {} : { onWait: groupHooks.onWait }),
        ...(groupHooks.onStart === undefined ? {} : { onStart: groupHooks.onStart }),
      });
      if (!held) return { kind: "cancelled" };
      release = () => releaseCheckPlace(options.projectPath, queue.line, placeToken);
    }
    let turnDone: (() => void) | undefined;
    let prepareLogger: EntryLogger | undefined;
    let checkLogger: EntryLogger | undefined;
    try {
      if (local && many) {
        const before = localTurn;
        localTurn = new Promise<void>((resolve) => {
          turnDone = resolve;
        });
        await before;
        if (signal.aborted) return { kind: "cancelled" };
      }
      if (cwd === undefined) {
        return { kind: "failed", reason: "the task branch has no tree to check" };
      }
      // One queue: its entries run one after another, each under its own heading as
      // before, so the check keeps the one log as it is and its lines need no number.
      if (many && sharedPrepare !== undefined) {
        const ownPrepare = await createProjectLogger(
          options.logDirectory,
          `${options.logName}-prepare-e${index + 1}`,
          options.logCap,
        );
        const ownCheck = await createProjectLogger(
          options.logDirectory,
          `${options.logName}-e${index + 1}`,
          options.logCap,
        );
        ownFiles.push(ownPrepare.path, ownCheck.path);
        prepareLogger = entryLogger(sharedPrepare, ownPrepare);
        checkLogger = entryLogger(shared, ownCheck);
        prepareLogger.setEntry(group.numbers[0] ?? index + 1);
      }
      const prepared = await runPrepareCommands({
        cwd,
        commands: options.prepare,
        logDirectory: options.logDirectory,
        logName: `${options.logName}-prepare`,
        timeoutSecs: options.timeoutSecs,
        ...(options.stallSecs === undefined ? {} : { stallSecs: options.stallSecs }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
        signal,
        readNothingAnswer: false,
        ...(prepareLogger === undefined ? {} : { logger: prepareLogger }),
        ...(runner === undefined ? {} : { runner }),
      });
      await prepareLogger?.flush();
      if (prepared.kind === "failed") {
        if (signal.aborted) return { kind: "cancelled" };
        return {
          kind: "prepare-failed",
          reason: prepared.reason ?? "prepare failed",
          log: many ? (sharedPrepare?.path ?? prepared.log ?? "") : (prepared.log ?? ""),
        };
      }
      const outcome = await runCheckCommands({
        ...options.check,
        cwd,
        commands: group.commands,
        logDirectory: options.logDirectory,
        logName: options.logName,
        ...(options.logCap === undefined ? {} : { logCap: options.logCap }),
        timeoutSecs: options.timeoutSecs,
        ...(options.stallSecs === undefined ? {} : { stallSecs: options.stallSecs }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
        signal,
        logger: checkLogger ?? shared,
        ...(checkLogger === undefined
          ? {}
          : {
              onCommand: (position: number) =>
                checkLogger?.setEntry(group.numbers[position] ?? position + 1),
            }),
        ...(runner === undefined ? {} : { runner }),
      });
      await checkLogger?.flush();
      return { kind: "ran", outcome: many ? { ...outcome, log: shared.path } : outcome };
    } finally {
      // Whatever ended the group, its writes to the shared log are done before it is let go.
      await Promise.all([prepareLogger?.drain(), checkLogger?.drain()]);
      turnDone?.();
      release?.();
    }
  };

  // A group that throws stops the others, and every group is waited for before the
  // check returns, so nothing is still running when its caller removes the tree.
  let thrown: { readonly error: unknown } | undefined;
  let results: PlacedChecksResult[];
  try {
    results = await Promise.all(
      groups.map(async (group, index): Promise<PlacedChecksResult> => {
        try {
          const result = await runGroup(group, index);
          // The check has failed; the groups still waiting or running are of no use.
          if (!passedResult(result) && !cancelled(result)) stop.abort();
          return result;
        } catch (error) {
          thrown ??= { error };
          stop.abort();
          return { kind: "cancelled" };
        }
      }),
    );
  } finally {
    options.signal.removeEventListener("abort", onCallerAbort);
    stop.abort();
    for (const path of ownFiles) await rm(path, { force: true });
  }
  if (thrown !== undefined) throw thrown.error;
  await shared.cap();
  await sharedPrepare?.cap();
  if (options.signal.aborted) return { kind: "cancelled" };
  const failure = results.find((result) => !passedResult(result) && !cancelled(result));
  if (failure !== undefined) return failure;
  if (results.some((result) => !passedResult(result))) return { kind: "cancelled" };
  const outcomes = results.flatMap((result) => (result.kind === "ran" ? [result.outcome] : []));
  const [only] = outcomes;
  if (outcomes.length === 1 && only !== undefined) return { kind: "ran", outcome: only };
  return { kind: "ran", outcome: passedTogether(outcomes, shared.path) };
}
