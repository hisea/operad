/**
 * What a check asks of a worker node (ADR 0002 D8). The node's daemon dials
 * the server and does the work over that connection
 * (`src/connection/node-work.ts`); everything about it sits behind
 * `WorkerNodeHost`, so a test can use a fake node.
 */

import { createHash } from "node:crypto";
import type { AgentNodeRequest, AgentNodeRun } from "../agents/adapter.ts";
import { canonicalPath } from "../platform/support.ts";

/** A stable folder name for one project on a worker node. */
export function nodeProjectKey(projectPath: string): string {
  return createHash("sha256").update(canonicalPath(projectPath)).digest("hex").slice(0, 16);
}

/** Whether the node is connected and runs the server's version, so it may be given work. */
export type NodeProbe = { readonly ok: true } | { readonly ok: false; readonly kind: "unreachable" };

export interface BringRequest {
  readonly projectKey: string;
  readonly place: number;
  /** The local git directory that holds `commit`. */
  readonly repository: string;
  readonly commit: string;
  readonly signal: AbortSignal;
}

export type BringResult =
  | { readonly ok: true; readonly tree: string }
  | {
      readonly ok: false;
      readonly kind: "unreachable" | "failed";
      readonly detail: string;
    };

export interface NodeRunRequest {
  /** The tree a bring returned. */
  readonly tree: string;
  readonly line: string;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly signal: AbortSignal;
  readonly onOutput: (text: string) => void;
}

export interface NodeRunResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  /** The node lost the run: its daemon ended while the command ran. */
  readonly dropped: boolean;
  readonly spawnError?: string | undefined;
}

/**
 * What a check asks one worker node to do. `run` streams output; a dropped
 * connection does not end it, the node sends the rest when it is back.
 * Aborting `signal` ends the command's processes on the node.
 */
export interface WorkerNodeSession {
  probe(signal: AbortSignal): Promise<NodeProbe>;
  bring(request: BringRequest): Promise<BringResult>;
  run(request: NodeRunRequest): Promise<NodeRunResult>;
}

/** The folder name of a project's tasks on a worker node; apart from its checks' so neither holds the other up. */
export function nodeTasksKey(projectPath: string): string {
  return createHash("sha256").update(`${canonicalPath(projectPath)}\nagents`).digest("hex").slice(0, 16);
}

/** The folder name of one task on a worker node. */
export function nodeTaskKey(taskId: string): string {
  return createHash("sha256").update(taskId).digest("hex").slice(0, 16);
}

export interface TaskBringRequest {
  readonly projectKey: string;
  /** The task's folder, from `nodeTaskKey`. */
  readonly task: string;
  /** The node's own id of the session that is to go on, if one is. */
  readonly session?: string | undefined;
  /** The local git directory that holds `commit`. */
  readonly repository: string;
  /** What the task's tree holds: a commit, or with `branch` the state of a work tree (`src/platform/tree-state.ts`). */
  readonly commit: string;
  /** The branch the agent works on, when it may write; without one its tree is only read. */
  readonly branch?: string | undefined;
  /** Other refs the agent may name, such as the main branch, by their full names. */
  readonly refs?: Readonly<Record<string, string>> | undefined;
  /** Whom the agent's commits are by. */
  readonly author?: { readonly name: string; readonly email: string } | undefined;
  readonly signal: AbortSignal;
}

export type TaskBringResult =
  | {
      readonly ok: true;
      readonly tree: string;
      /** The project's prepare commands have not run in this tree since it was made or changed. */
      readonly unprepared: boolean;
      /** The node no longer has the session the bring named. */
      readonly sessionLost: boolean;
    }
  | { readonly ok: false; readonly kind: "unreachable" | "failed"; readonly detail: string };

export interface NodeAgentRequest extends AgentNodeRequest {
  /** The tree a bring of the task returned. */
  readonly tree: string;
}

export interface TreeTakeRequest {
  readonly projectKey: string;
  /** The tree a bring of the task returned, with the branch it was given. */
  readonly tree: string;
  readonly branch: string;
  /** The state the bring gave: what it reaches is not sent. */
  readonly given: string;
  readonly signal: AbortSignal;
  /** Gives up when the connection drops, instead of waiting for the node to be back. */
  readonly once: boolean;
  /** The objects the server lacks, as one git pack in parts. */
  readonly onPack: (bytes: Uint8Array) => void;
}

export type TreeTakeResult =
  | { readonly ok: true; readonly state: string }
  | {
      readonly ok: false;
      /** The node lost the request or does not answer; its tree still holds the work. */
      readonly lost: boolean;
      readonly detail: string;
    };

/**
 * What the agent links of a project ask of one worker node: each task has a
 * folder of its own there, with its work tree and its agent's sessions, which
 * stays until the task ends.
 */
export interface WorkerNodeAgents {
  /** Whether the node is connected and runs the server's version. */
  ready(): boolean;
  bring(request: TaskBringRequest): Promise<TaskBringResult>;
  /** Runs the agent in the tree with the node's own sign-in. */
  run(request: NodeAgentRequest): AgentNodeRun;
  /** Says that the project's prepare commands ran in the tree. */
  prepared(tree: string): void;
  /** Says that the server holds what a take gave: the node may remove it with the folder. */
  taken(tree: string, state: string): void;
  /** Ends what still runs in the tree and gives the state the agent left it in. */
  take(request: TreeTakeRequest): Promise<TreeTakeResult>;
  /** Names every task of the project whose folder stays; the node removes the others. */
  keep(projectKey: string, tasks: readonly string[]): void;
}

/** The worker nodes the server knows. A test replaces the whole host. */
export interface WorkerNodeHost {
  /** The names of the nodes that joined. */
  known(): readonly string[];
  open(name: string): WorkerNodeSession;
  /** The node as agent links use it; a host without it has no node that answers one. */
  agents?(name: string): WorkerNodeAgents;
  /** Calls `listener` with the name of each node that connects from now on. */
  onConnected?(listener: (name: string) => void): void;
  /** Settles when a node connects, or when `signal` aborts. */
  changed?(signal: AbortSignal): Promise<void>;
}

/** The host when no worker node can connect: none is known and none answers. */
export const noWorkerNodes: WorkerNodeHost = {
  known: () => [],
  open: () => ({
    probe: () => Promise.resolve({ ok: false, kind: "unreachable" }),
    bring: () => Promise.resolve({ ok: false, kind: "unreachable", detail: "no worker node is connected" }),
    run: () => Promise.resolve({ exitCode: null, signal: null, dropped: true }),
  }),
};
