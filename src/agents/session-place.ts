/**
 * Which machine an agent's session is on. A session lives in files of the
 * machine its agent ran on, so a session of a worker node goes on only there:
 * its stored id names the node before the node's own id.
 */

const PREFIX = "worker-node:";

/** The stored id of a session that ran on a worker node. */
export function nodeSessionId(node: string, id: string): string {
  return `${PREFIX}${node}:${id}`;
}

/** The node and its own id of a stored session id, or undefined when the session is this machine's. */
export function readNodeSessionId(stored: string): { readonly node: string; readonly id: string } | undefined {
  if (!stored.startsWith(PREFIX)) return undefined;
  const end = stored.indexOf(":", PREFIX.length);
  if (end < 0) return undefined;
  return { node: stored.slice(PREFIX.length, end), id: stored.slice(end + 1) };
}

/** Whether a stored session can go on on `node`; undefined is this machine. */
export function sessionIsOn(stored: string, node: string | undefined): boolean {
  return readNodeSessionId(stored)?.node === node;
}
