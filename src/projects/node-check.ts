/**
 * One check run on a worker node (ADR 0002 D8): wait until the node's daemon
 * is connected, take a place, bring the commit to that place's tree, and run
 * the commands there. The node not answering does not fall back to the
 * server's machine.
 */

import { systemClock, type Clock } from "../platform/process-group.ts";
import {
  acquireCheckPlace,
  checksWorkerNode,
  giveCheckPlaceSlot,
  releaseCheckPlace,
  takeCheckPlaceSlot,
} from "./check-queue.ts";
import { type CommandOutcome, type RunLinePayload } from "./commands.ts";
import { noWorkerNodes, nodeProjectKey, type WorkerNodeHost, type WorkerNodeSession } from "./node-session.ts";
import type { CheckWaitHooks } from "../tasks/types.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import {
  workerNodeCouldNotTake,
  workerNodeDoesNotAnswer,
  workerNodeRefusal,
  WORKER_NODE_LOOK_AGAIN_MS,
} from "./worker-nodes.ts";
import { definedEnv } from "../platform/support.ts";

export interface NodeCheckTarget {
  readonly home: string;
  readonly projectPath: string;
  readonly settings: ProjectSettings;
  readonly repository: string;
  readonly commit: string;
  readonly kind: "task" | "merge";
  /** The queue a check entry or an exec link names; absent means the project's checks queue. */
  readonly queue?: string | undefined;
  readonly signal: AbortSignal;
  readonly wait?: CheckWaitHooks | undefined;
  readonly timerClock?: Clock | undefined;
  readonly nodes?: WorkerNodeHost | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** The tasks whose check or command step this place belongs to. */
  readonly taskId?: string | undefined;
  readonly taskIds?: readonly string[] | undefined;
  /** The commands that run in this place. */
  readonly commands?: readonly string[] | undefined;
}

export interface NodePlace {
  readonly tree: string;
  readonly run: (payload: RunLinePayload) => Promise<CommandOutcome>;
}

export type NodeCheckReady =
  | { readonly kind: "local" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "ready"; readonly place: NodePlace; readonly release: () => void };

function stringEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string> | undefined {
  const out = env === undefined ? {} : definedEnv(env);
  return Object.keys(out).length === 0 ? undefined : out;
}

/** Waits until the look-again time has passed or a node connected; false once `signal` aborted. */
export function lookAgain(clock: Clock, signal: AbortSignal, host: WorkerNodeHost): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  const done = new AbortController();
  return new Promise<boolean>((resolve) => {
    const settle = (again: boolean): void => {
      if (done.signal.aborted) return;
      done.abort();
      clock.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(again);
    };
    const timer = clock.setTimeout(() => settle(true), WORKER_NODE_LOOK_AGAIN_MS);
    const onAbort = (): void => settle(false);
    signal.addEventListener("abort", onAbort, { once: true });
    void host.changed?.(done.signal).then(() => settle(!signal.aborted));
  });
}

/**
 * Runs one shell line on the node and classifies it the same way a local line
 * is classified. The clock bounds the command and a stall; aborting ends the
 * node's process group.
 */
export async function runNodeCommand(
  session: WorkerNodeSession,
  nodeName: string,
  tree: string,
  payload: RunLinePayload,
): Promise<CommandOutcome> {
  const clock = payload.timerClock ?? systemClock;
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  payload.signal.addEventListener("abort", onAbort);
  let timedOut = false;
  let stalled = false;
  let collected = "";
  let chain: Promise<void> = Promise.resolve();
  const write = (text: string): void => {
    if (text.length === 0) return;
    collected += text;
    chain = chain.then(() => payload.logger.write(text)).then(() => undefined);
  };
  let stallTimer: unknown;
  const clearStall = (): void => {
    if (stallTimer === undefined) return;
    clock.clearTimeout(stallTimer);
    stallTimer = undefined;
  };
  const armStall = (): void => {
    if (payload.stallSecs === undefined) return;
    clearStall();
    stallTimer = clock.setTimeout(() => {
      stalled = true;
      controller.abort();
    }, payload.stallSecs * 1000);
  };
  let timeoutTimer: unknown;
  if (payload.timeoutSecs !== undefined) {
    timeoutTimer = clock.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, payload.timeoutSecs * 1000);
  }
  armStall();
  let result;
  try {
    result = await session.run({
      tree,
      line: payload.line,
      ...(stringEnv(payload.env) === undefined ? {} : { env: stringEnv(payload.env) }),
      signal: controller.signal,
      onOutput: (text) => {
        armStall();
        write(text);
      },
    });
  } finally {
    if (timeoutTimer !== undefined) clock.clearTimeout(timeoutTimer);
    clearStall();
    payload.signal.removeEventListener("abort", onAbort);
    await chain;
  }
  const log = payload.logger.path;
  const tail = collected.split("\n").filter((line) => line.length > 0).slice(-20);
  if (payload.signal.aborted && !timedOut && !stalled) {
    return {
      passed: false,
      reason: "cancelled",
      log,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: false,
      stalled: false,
      cancelled: true,
      tail,
      kind: "cancelled",
    };
  }
  if (timedOut) {
    return {
      passed: false,
      reason: `the command was stopped${
        payload.timeoutSecs === undefined ? "" : ` after ${payload.timeoutSecs}s`
      }`,
      log,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: true,
      stalled: false,
      cancelled: false,
      tail,
      kind: "timeout",
    };
  }
  if (stalled) {
    return {
      passed: false,
      reason: `check wrote nothing${
        payload.stallSecs === undefined ? "" : ` for ${payload.stallSecs}s`
      }${tail.length === 0 ? "" : `; last lines: ${tail.slice(-8).join("\n")}`}`,
      log,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: false,
      stalled: true,
      cancelled: false,
      tail,
      kind: "stall",
    };
  }
  if (result.spawnError !== undefined) {
    await payload.logger.write(`${result.spawnError}\n`);
    return {
      passed: false,
      reason: result.spawnError,
      log,
      exitCode: null,
      signal: null,
      timedOut: false,
      stalled: false,
      cancelled: false,
      tail: [result.spawnError],
      kind: "spawn",
    };
  }
  if (result.dropped) {
    const reason = workerNodeDoesNotAnswer(nodeName);
    return {
      passed: false,
      reason,
      log,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: false,
      stalled: false,
      cancelled: false,
      tail,
      kind: "signal",
    };
  }
  if (result.exitCode === 0) {
    return {
      passed: true,
      reason: "",
      log,
      exitCode: 0,
      signal: null,
      timedOut: false,
      stalled: false,
      cancelled: false,
      tail,
      kind: "pass",
    };
  }
  const reason =
    result.exitCode === null
      ? `the command was killed by ${result.signal ?? "a signal"}`
      : `the command exited ${result.exitCode}`;
  return {
    passed: false,
    reason,
    log,
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: false,
    stalled: false,
    cancelled: false,
    tail,
    kind: result.exitCode === null ? "signal" : "exit",
  };
}

async function openReadyNode(
  target: NodeCheckTarget,
  name: string,
  session: WorkerNodeSession,
): Promise<
  | { readonly kind: "wait"; readonly reason: string }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "ready"; readonly tree: string; readonly slot: number; readonly token?: number | undefined }
> {
  const probe = await session.probe(target.signal);
  if (target.signal.aborted) return { kind: "cancelled" };
  if (!probe.ok) return { kind: "wait", reason: workerNodeDoesNotAnswer(name) };
  const checks = checksWorkerNode(target.settings, target.queue);
  if (checks === undefined) return { kind: "failed", reason: workerNodeDoesNotAnswer(name) };
  let token: number | undefined;
  const acquired = await acquireCheckPlace({
    projectPath: target.projectPath,
    queue: checks.queue,
    places: checks.places,
    kind: target.kind,
    signal: target.signal,
    line: checks.line,
    ...(target.taskId === undefined ? {} : { taskId: target.taskId }),
    ...(target.taskIds === undefined ? {} : { taskIds: target.taskIds }),
    ...(target.commands === undefined ? {} : { commands: target.commands }),
    onAcquired: (granted) => {
      token = granted;
    },
    ...(target.wait?.onWait === undefined ? {} : { onWait: target.wait.onWait }),
    ...(target.wait?.onStart === undefined ? {} : { onStart: target.wait.onStart }),
  });
  if (!acquired) return { kind: "cancelled" };
  const slot = takeCheckPlaceSlot(target.projectPath, checks.places, checks.line);
  const brought = await session.bring({
    // Two queues hand out the same place numbers, so each has its own trees.
    projectKey: nodeProjectKey(
      checks.line === undefined ? target.projectPath : `${target.projectPath}#${checks.line}`,
    ),
    place: slot,
    repository: target.repository,
    commit: target.commit,
    signal: target.signal,
  });
  if (!brought.ok) {
    giveCheckPlaceSlot(target.projectPath, slot, checks.places, checks.line);
    releaseCheckPlace(target.projectPath, checks.line, token);
    if (target.signal.aborted || brought.detail === "cancelled") return { kind: "cancelled" };
    if (brought.kind === "unreachable") return { kind: "wait", reason: workerNodeDoesNotAnswer(name) };
    return { kind: "failed", reason: workerNodeCouldNotTake(name) };
  }
  return { kind: "ready", tree: brought.tree, slot, ...(token === undefined ? {} : { token }) };
}

/**
 * Prepares one place on the worker node the queue names. Returns
 * `local` when the queue names no worker node, so the caller runs as today.
 * The caller must call `release` when the commands end, however they end.
 */
export async function acquireWorkerPlace(target: NodeCheckTarget): Promise<NodeCheckReady> {
  const checks = checksWorkerNode(target.settings, target.queue);
  if (checks === undefined) return { kind: "local" };
  const clock = target.timerClock ?? systemClock;
  const host = target.nodes ?? noWorkerNodes;
  const name = checks.name;
  for (;;) {
    if (target.signal.aborted) return { kind: "cancelled" };
    const refusal = workerNodeRefusal(target.settings, host.known());
    if (refusal !== undefined) {
      target.wait?.onWait?.(refusal);
      const again = await lookAgain(clock, target.signal, host);
      if (!again) return { kind: "cancelled" };
      continue;
    }
    const session = host.open(name);
    const ready = await openReadyNode(target, name, session);
    if (ready.kind === "wait") {
      target.wait?.onWait?.(ready.reason);
      const again = await lookAgain(clock, target.signal, host);
      if (!again) return { kind: "cancelled" };
      continue;
    }
    if (ready.kind !== "ready") return ready;
    const held = checks;
    const slot = ready.slot;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      giveCheckPlaceSlot(target.projectPath, slot, held.places, held.line);
      releaseCheckPlace(target.projectPath, held.line, ready.token);
    };
    const place: NodePlace = {
      tree: ready.tree,
      run: (payload) => runNodeCommand(session, name, ready.tree, payload),
    };
    return { kind: "ready", place, release };
  }
}
