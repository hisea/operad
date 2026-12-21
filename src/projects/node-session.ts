/**
 * What a check asks of a worker node (ADR 0002 D8). The node's daemon dials
 * the server and does the work over that connection
 * (`src/connection/node-work.ts`); everything about it sits behind
 * `WorkerNodeHost`, so a test can use a fake node.
 */

import { createHash } from "node:crypto";
import { canonicalPath } from "./git.ts";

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

/** The worker nodes the server knows. A test replaces the whole host. */
export interface WorkerNodeHost {
  /** The names of the nodes that joined. */
  known(): readonly string[];
  open(name: string): WorkerNodeSession;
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
