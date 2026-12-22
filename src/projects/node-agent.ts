/**
 * An agent link on a worker node (ADR 0002 D8): which node a queue names, and
 * the task's work ready there, and what the agent did back in the task's work
 * tree here, where the checks and the merge find it. The wait is the check's: a node that does not
 * answer holds the task, which says so, and nothing falls back to the
 * server's machine.
 */

import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentNode, AgentNodeFailure } from "../agents/adapter.ts";
import { readNodeSessionId } from "../agents/session-place.ts";
import { systemClock, type Clock } from "../platform/process-group.ts";
import { messageOf } from "../platform/support.ts";
import { askGit, moveTree, runGit, saveTreeState } from "../platform/tree-state.ts";
import type { ProjectSettings } from "../tasks/project-settings.ts";
import type { CommandOutcome, PrepareResult, RunLinePayload } from "./commands.ts";
import { commitOf } from "./git.ts";
import { lookAgain, runNodeCommand } from "./node-check.ts";
import { nodeTaskKey, nodeTasksKey, noWorkerNodes, type WorkerNodeAgents, type WorkerNodeHost } from "./node-session.ts";
import { resolveRemote } from "./worktree.ts";
import { unknownWorkerNodeReason, workerNodeCouldNotTake, workerNodeDoesNotAnswer } from "./worker-nodes.ts";

/** The only agent a worker node runs. */
export const NODE_AGENT = "pi";

export interface QueueNode {
  readonly queue: string;
  readonly name: string;
}

/** The worker node the agents of a queue run on, or undefined when that is the server's machine. */
export function agentQueueNode(settings: ProjectSettings, queue: string | undefined): QueueNode | undefined {
  const named = queue ?? settings.defaultQueue;
  const name = settings.queues[named]?.workerNode;
  return name === undefined ? undefined : { queue: named, name };
}

/** The one line when a queue of a worker node gave the task another agent. */
export function nodeRunsOnlyPi(at: QueueNode): string {
  return `queue "${at.queue}" names worker node "${at.name}", which runs only the agent ${NODE_AGENT}`;
}

/** A work tree of the server's machine an agent on a node works for. */
export interface WrittenTree {
  readonly path: string;
  readonly branch: string;
}

export interface TaskOnNode {
  readonly at: QueueNode;
  readonly projectPath: string;
  readonly settings: ProjectSettings;
  /** The task whose folder on the node the agent works in: a chain's links that write share the chain's. */
  readonly folder: string;
  /** The commit an agent that only reads is given, or the tree of one that may write. */
  readonly work: string | WrittenTree;
  /** The stored id of the session that is to go on, if one is. */
  readonly session: string | undefined;
  /** The tasks whose folders stay on the node, read as the work is brought. */
  readonly kept: () => readonly string[];
  readonly nodes: WorkerNodeHost | undefined;
  readonly clock?: Clock | undefined;
  readonly signal: AbortSignal;
  /** What the task waits for, while it waits. */
  readonly onWait: (reason: string) => void;
  /** Called once the node has the work. */
  readonly onStart: () => void;
  /** Runs the project's prepare commands in the node's tree. */
  readonly prepare: (tree: string, run: (payload: RunLinePayload) => Promise<CommandOutcome>, signal: AbortSignal) => Promise<PrepareResult>;
}

export type TaskOnNodeReady =
  | {
      readonly kind: "ready";
      readonly node: AgentNode;
      /** The node no longer has the session that was to go on. */
      readonly sessionLost: boolean;
    }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly reason: string };

/** The main branch as this repository has it, so an agent there can compare with it. */
function mainRefs(projectPath: string, settings: ProjectSettings): Readonly<Record<string, string>> {
  const { mainBranch, remote } = resolveRemote(projectPath, settings);
  const names = [`refs/heads/${mainBranch}`, ...(remote === undefined ? [] : [`refs/remotes/${remote}/${mainBranch}`])];
  return Object.fromEntries(
    names.flatMap((name) => {
      const commit = commitOf(projectPath, name);
      return commit === undefined ? [] : [[name, commit]];
    }),
  );
}

/** Whom this project's commits are by, as git is set up here. */
async function authorOf(projectPath: string): Promise<{ readonly name: string; readonly email: string } | undefined> {
  const [name, email] = await Promise.all([askGit(projectPath, ["config", "user.name"]), askGit(projectPath, ["config", "user.email"])]);
  return name === undefined || email === undefined ? undefined : { name, email };
}

/** The ref that keeps a node's work this machine could not put in the task's work tree. */
export function keptWorkRef(taskId: string): string {
  return `refs/operad/worker-node/${taskId}`;
}

export interface BringBack {
  readonly agents: WorkerNodeAgents;
  /** The node's name. */
  readonly name: string;
  readonly projectPath: string;
  /** The task whose folder and work tree it is. */
  readonly folder: string;
  readonly tree: WrittenTree;
  /** The tree on the node, and the state it was given. */
  readonly there: string;
  readonly given: string;
  readonly signal: AbortSignal | undefined;
}

/**
 * Puts what an agent did on a node in the task's work tree here: its commits
 * on the branch, and the files it left. A tree that changed here meanwhile is
 * not touched: the node's work is kept under a ref instead, and the failure
 * names it.
 */
export async function bringBack(from: BringBack): Promise<AgentNodeFailure | undefined> {
  const { agents, name, projectPath, tree, given, signal } = from;
  const folder = mkdtempSync(join(tmpdir(), "operad-pack-"));
  try {
    const pack = join(folder, "pack");
    const file = openSync(pack, "w");
    let size = 0;
    const taken = await agents
      .take({
        projectKey: nodeTasksKey(projectPath),
        tree: from.there,
        branch: tree.branch,
        given,
        signal: signal ?? new AbortController().signal,
        once: signal === undefined,
        onPack: (bytes) => {
          size += bytes.length;
          writeSync(file, bytes);
        },
      })
      .finally(() => closeSync(file));
    if (!taken.ok) {
      const message = taken.lost ? taken.detail : `worker node "${name}" could not give the work back: ${taken.detail}`;
      return { message, retryable: taken.lost };
    }
    if (taken.state === given) return undefined;
    if (size > 0) await runGit(projectPath, ["index-pack", "--stdin"], { input: Bun.file(pack) });
    // Every object is here before any file or branch changes.
    await runGit(projectPath, ["rev-list", "--objects", "--quiet", taken.state, "--not", given]);
    if ((await moveTree(tree.path, taken.state, { from: given })) !== "other") {
      agents.taken(from.there, taken.state);
      return undefined;
    }
    const kept = keptWorkRef(from.folder);
    await runGit(projectPath, ["update-ref", kept, taken.state]);
    agents.taken(from.there, taken.state);
    return {
      message: `the task's files changed on the server's machine while the agent worked on worker node "${name}"; what it did there is kept in git as ${kept}`,
      retryable: false,
    };
  } catch (error) {
    return { message: `could not take the work of worker node "${name}": ${messageOf(error)}`, retryable: false };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Waits until the node is connected, then has it take the work into the task's own folder and prepares it there. */
export async function openTaskOnNode(target: TaskOnNode): Promise<TaskOnNodeReady> {
  const host = target.nodes ?? noWorkerNodes;
  const clock = target.clock ?? systemClock;
  const { name, queue } = target.at;
  const { work, projectPath, folder } = target;
  const projectKey = nodeTasksKey(projectPath);
  for (;;) {
    if (target.signal.aborted) return { kind: "cancelled" };
    const node = host.agents?.(name);
    if (!host.known().includes(name)) {
      target.onWait(unknownWorkerNodeReason(queue, name));
    } else if (node === undefined || !node.ready()) {
      target.onWait(workerNodeDoesNotAnswer(name));
    } else {
      node.keep(projectKey, target.kept().map(nodeTaskKey));
      const given = typeof work === "string" ? work : await saveTreeState(work.path);
      const author = await authorOf(projectPath);
      const brought = await node.bring({
        projectKey,
        task: nodeTaskKey(folder),
        repository: projectPath,
        commit: given,
        refs: mainRefs(projectPath, target.settings),
        ...(typeof work === "string" ? {} : { branch: work.branch }),
        ...(author === undefined ? {} : { author }),
        ...(target.session === undefined ? {} : { session: readNodeSessionId(target.session)?.id }),
        signal: target.signal,
      });
      if (brought.ok) {
        const { tree, sessionLost } = brought;
        target.onStart();
        const prepared = brought.unprepared
          ? await target.prepare(tree, (payload) => runNodeCommand(host.open(name), name, tree, payload), target.signal)
          : undefined;
        if (target.signal.aborted) return { kind: "cancelled" };
        if (prepared === undefined || prepared.kind !== "failed") {
          if (prepared !== undefined) node.prepared(tree);
          return {
            kind: "ready",
            node: {
              name,
              run: (request) => node.run({ ...request, tree }),
              ...(typeof work === "string"
                ? {}
                : {
                    bringBack: (signal: AbortSignal | undefined) =>
                      bringBack({ agents: node, name, projectPath, folder, tree: work, there: tree, given, signal }),
                  }),
            },
            sessionLost,
          };
        }
        const reason = prepared.reason ?? "prepare failed";
        // The node lost the command, as when its daemon ended: it runs again once the node is back.
        if (!reason.endsWith(workerNodeDoesNotAnswer(name))) return { kind: "failed", reason };
      } else if (target.signal.aborted) {
        return { kind: "cancelled" };
      } else if (brought.kind === "failed") return { kind: "failed", reason: workerNodeCouldNotTake(name) };
      target.onWait(workerNodeDoesNotAnswer(name));
    }
    if (!(await lookAgain(clock, target.signal, host))) return { kind: "cancelled" };
  }
}

/** Tells every worker node the settings name which tasks' folders stay, so those of ended tasks go. */
export function keepOnNodes(
  nodes: WorkerNodeHost | undefined,
  settings: ProjectSettings,
  projectPath: string,
  kept: () => readonly string[],
): void {
  const names = new Set(Object.values(settings.queues).flatMap((queue) => (queue.workerNode === undefined ? [] : [queue.workerNode])));
  if (nodes?.agents === undefined || names.size === 0) return;
  const tasks = kept().map(nodeTaskKey);
  for (const name of names) nodes.agents(name).keep(nodeTasksKey(projectPath), tasks);
}
