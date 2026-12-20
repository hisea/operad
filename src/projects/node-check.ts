/**
 * One check run on a worker node (ADR 0002 D8): wait until the node answers,
 * take a place, bring the commit to that place's tree, and run the commands
 * there. The node not answering does not fall back to the server's machine.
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
import { nodeProjectKey, pgidOfTree, sshNodeHost, type WorkerNodeHost, type WorkerNodeSession } from "./node-session.ts";
import type { CheckWaitHooks } from "../tasks/types.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import {
  readWorkerNodes,
  workerNodeCouldNotTake,
  workerNodeDoesNotAnswer,
  workerNodeHasNoBun,
  workerNodeHasNoFolder,
  workerNodeNamed,
  workerNodeRefusal,
  WORKER_NODE_LOOK_AGAIN_MS,
  type WorkerNode,
} from "./worker-nodes.ts";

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
  if (env === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) out[name] = value;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

function lookAgain(clock: Clock, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = clock.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, WORKER_NODE_LOOK_AGAIN_MS);
    const onAbort = (): void => {
      clock.clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function probeReason(name: string, kind: "unreachable" | "folder" | "bun"): string {
  if (kind === "folder") return workerNodeHasNoFolder(name);
  if (kind === "bun") return workerNodeHasNoBun(name);
  return workerNodeDoesNotAnswer(name);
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
  node: WorkerNode,
  session: WorkerNodeSession,
): Promise<
  | { readonly kind: "wait"; readonly reason: string }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "ready"; readonly tree: string; readonly slot: number }
> {
  const probe = await session.probe(target.signal);
  if (target.signal.aborted) return { kind: "cancelled" };
  if (!probe.ok) return { kind: "wait", reason: probeReason(node.name, probe.kind) };
  const checks = checksWorkerNode(target.settings, target.queue);
  if (checks === undefined) return { kind: "failed", reason: workerNodeDoesNotAnswer(node.name) };
  const acquired = await acquireCheckPlace({
    projectPath: target.projectPath,
    queue: checks.queue,
    places: checks.places,
    kind: target.kind,
    signal: target.signal,
    line: checks.line,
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
    releaseCheckPlace(target.projectPath, checks.line);
    if (target.signal.aborted || brought.detail === "cancelled") return { kind: "cancelled" };
    if (brought.kind === "unreachable" || brought.kind === "folder" || brought.kind === "bun") {
      return { kind: "wait", reason: probeReason(node.name, brought.kind) };
    }
    return { kind: "failed", reason: workerNodeCouldNotTake(node.name) };
  }
  return { kind: "ready", tree: brought.tree, slot };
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
  const host = target.nodes ?? sshNodeHost();
  for (;;) {
    if (target.signal.aborted) return { kind: "cancelled" };
    const read = await readWorkerNodes(target.home);
    const refusal = workerNodeRefusal(target.settings, read);
    if (refusal !== undefined) {
      target.wait?.onWait?.(refusal);
      const again = await lookAgain(clock, target.signal);
      if (!again) return { kind: "cancelled" };
      continue;
    }
    const node = read.ok ? workerNodeNamed(read.settings, checks.name) : undefined;
    if (node === undefined) {
      target.wait?.onWait?.(workerNodeDoesNotAnswer(checks.name));
      const again = await lookAgain(clock, target.signal);
      if (!again) return { kind: "cancelled" };
      continue;
    }
    const session = host.open(node);
    const ready = await openReadyNode(target, node, session);
    if (ready.kind === "wait") {
      target.wait?.onWait?.(ready.reason);
      const again = await lookAgain(clock, target.signal);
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
      releaseCheckPlace(target.projectPath, held.line);
    };
    const place: NodePlace = {
      tree: ready.tree,
      run: (payload) => runNodeCommand(session, node.name, ready.tree, payload),
    };
    return { kind: "ready", place, release };
  }
}

/** The tree's process-group file, for a test that looks a run up on the node. */
export function placeGroupFile(tree: string): string {
  return pgidOfTree(tree);
}
