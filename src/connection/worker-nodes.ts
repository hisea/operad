// The worker nodes a client reads: the state the server keeps of each node
// that joined, in the form GET /v1/worker-nodes gives and the queues answer uses.

import { listNodeKeys } from "./node-keys.ts";
import type { NodeState } from "./node-link.ts";
import type { Store } from "../store/index.ts";

type Json = Record<string, unknown>;

/** Every node that joined, from the node link when there is one. */
export function workerNodesOf(
  store: Store,
  workerNodes?: (() => readonly NodeState[]) | undefined,
): readonly NodeState[] {
  if (workerNodes !== undefined) return workerNodes();
  return listNodeKeys(store).map((key) => ({
    node: key.node,
    fingerprint: key.fingerprint,
    joinedAt: key.joinedAt,
    online: false,
    ready: false,
    ...(key.lastSeenAt === undefined ? {} : { lastSeenAt: key.lastSeenAt }),
  }));
}

/** One node as the HTTP interface shows it. */
export function workerNodeJson(state: NodeState): Json {
  return {
    name: state.node,
    fingerprint: state.fingerprint,
    joinedAt: state.joinedAt,
    online: state.online,
    ready: state.ready,
    ...(state.online && state.version !== undefined ? { version: state.version } : {}),
    ...(state.lastSeenAt === undefined ? {} : { lastSeenAt: state.lastSeenAt }),
  };
}
