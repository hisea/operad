/**
 * The keys of the worker nodes that joined (ADR 0002 D11), their join codes,
 * and the server's own key. The server stores only a node's public key, with
 * its name; the private key never leaves the node. A join code works once and
 * for ten minutes, and only lets a node register its key once. The server's
 * key is a file of mode 600 in the home, made the first time it is needed.
 */

import { createHash, randomInt } from "node:crypto";
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store/index.ts";
import { fingerprintOf, isPublicKey, makeKeyPair, NODE_NAME, publicKeyOf } from "./node-crypto.ts";

export const NODE_KEY_OBJECT_TYPE = "worker-node-key";
export const JOIN_CODE_OBJECT_TYPE = "worker-node-join-code";

export const NODE_JOINED_CAUSE = "connection:worker-node-joined";
export const NODE_REMOVED_CAUSE = "connection:worker-node-removed";
export const NODE_SEEN_CAUSE = "connection:worker-node-seen";
export const JOIN_CODE_CREATED_CAUSE = "connection:worker-node-join-code-created";
export const JOIN_CODE_USED_CAUSE = "connection:worker-node-join-code-used";

/** How long a join code works. */
export const JOIN_CODE_TTL_MS = 10 * 60_000;

/** How often a connected node's last sight is written to the store. */
export const NODE_SEEN_INTERVAL_MS = 60_000;

/** The server key's file in the home. */
export const SERVER_KEY_FILE = "worker-server-key.pem";

/** The letters of a join code: no 0, O, 1, I or L, which a person misreads. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A node that joined, as the store keeps it. */
export interface NodeKey {
  readonly node: string;
  readonly publicKey: string;
  readonly fingerprint: string;
  readonly joinedAt: number;
  readonly lastSeenAt?: number;
}

/** The server's key: its private key in PEM, its public key and its fingerprint. */
export interface ServerKey {
  readonly privatePem: string;
  readonly publicKey: string;
  readonly fingerprint: string;
}

/** A join that is refused, with the line a person reads. */
export class JoinRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JoinRefusal";
  }
}

function codeHash(code: string): string {
  const plain = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return createHash("sha256").update(plain, "utf8").digest("hex");
}

function keyOf(id: string, data: Readonly<Record<string, unknown>>): NodeKey | undefined {
  const { publicKey, joinedAt, lastSeenAt } = data;
  if (!isPublicKey(publicKey) || typeof joinedAt !== "number") return undefined;
  return {
    node: id,
    publicKey,
    fingerprint: fingerprintOf(publicKey),
    joinedAt,
    ...(typeof lastSeenAt === "number" ? { lastSeenAt } : {}),
  };
}

/** The node's key, or undefined when no node of the name joined or it was removed. */
export function nodeKey(store: Store, node: string): NodeKey | undefined {
  const object = store.get(NODE_KEY_OBJECT_TYPE, node);
  return object === undefined ? undefined : keyOf(object.id, object.data);
}

/** Every node that joined, by name. */
export function listNodeKeys(store: Store): readonly NodeKey[] {
  const keys: NodeKey[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(NODE_KEY_OBJECT_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
    for (const object of page.objects) {
      const key = keyOf(object.id, object.data);
      if (key !== undefined) keys.push(key);
    }
    if (page.next === undefined) return keys.sort((left, right) => left.node.localeCompare(right.node));
    cursor = page.next;
  }
}

/** Removes a node's key: it can no longer connect, and its open connection drops (`node-link.ts`). */
export function removeNodeKey(store: Store, node: string): NodeKey | undefined {
  const key = nodeKey(store, node);
  if (key === undefined) return undefined;
  store.remove(NODE_KEY_OBJECT_TYPE, node, NODE_REMOVED_CAUSE);
  return key;
}

/** Records when a node was last seen, at most once per interval unless `force`. */
export function markNodeSeen(store: Store, node: string, now: number, force = false): void {
  store.update(
    NODE_KEY_OBJECT_TYPE,
    node,
    (data) => {
      if (keyOf(node, data) === undefined) return undefined;
      const { lastSeenAt } = data;
      if (!force && typeof lastSeenAt === "number" && now - lastSeenAt < NODE_SEEN_INTERVAL_MS) return undefined;
      return { ...data, lastSeenAt: now };
    },
    NODE_SEEN_CAUSE,
  );
}

/**
 * Makes a join code for a node of this name, shown once: `ABCDE-FGHJK`. Only
 * its hash is stored. A name that already has a key is refused: a person
 * removes the node in the apps first.
 */
export function createJoinCode(store: Store, node: string, now: number): { readonly code: string; readonly expiresAt: number } {
  if (!NODE_NAME.test(node)) {
    throw new JoinRefusal(`"${node}" is not a worker node's name: letters, digits, ".", "_" and "-", at most 63`);
  }
  if (nodeKey(store, node) !== undefined) {
    throw new JoinRefusal(`a worker node named "${node}" has joined; remove it in the app's Settings first`);
  }
  let letters = "";
  for (let index = 0; index < 10; index += 1) letters += CODE_LETTERS[randomInt(CODE_LETTERS.length)];
  const code = `${letters.slice(0, 5)}-${letters.slice(5)}`;
  const expiresAt = now + JOIN_CODE_TTL_MS;
  store.put(JOIN_CODE_OBJECT_TYPE, codeHash(code), { node, createdAt: now, expiresAt }, JOIN_CODE_CREATED_CAUSE);
  return { code, expiresAt };
}

/**
 * Uses a join code: it is taken away whatever happens next, so it works at
 * most once. A code that is unknown, used or expired is refused; so is a
 * name that has a key by now. Registers the node's public key under the name
 * the code was made for.
 */
export function useJoinCode(store: Store, code: string, publicKey: string, now: number): NodeKey {
  const id = codeHash(code);
  const object = store.get(JOIN_CODE_OBJECT_TYPE, id);
  if (object === undefined) throw new JoinRefusal("the join code is not known or was used already");
  store.remove(JOIN_CODE_OBJECT_TYPE, id, JOIN_CODE_USED_CAUSE);
  const { node, expiresAt } = object.data;
  if (typeof node !== "string" || typeof expiresAt !== "number") throw new JoinRefusal("the join code is not known or was used already");
  if (now > expiresAt) throw new JoinRefusal("the join code has expired; make a new one on the server's machine");
  if (!isPublicKey(publicKey)) throw new JoinRefusal("the node's public key is not an Ed25519 key");
  if (nodeKey(store, node) !== undefined) {
    throw new JoinRefusal(`a worker node named "${node}" has joined; remove it in the app's Settings first`);
  }
  store.insert(NODE_KEY_OBJECT_TYPE, node, { publicKey, joinedAt: now }, NODE_JOINED_CAUSE);
  return { node, publicKey, fingerprint: fingerprintOf(publicKey), joinedAt: now };
}

/** Takes away the join codes that have expired. */
export function dropExpiredJoinCodes(store: Store, now: number): void {
  let cursor: string | undefined;
  for (;;) {
    const page = store.list(JOIN_CODE_OBJECT_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
    for (const object of page.objects) {
      const { expiresAt } = object.data;
      if (typeof expiresAt !== "number" || now > expiresAt) store.remove(JOIN_CODE_OBJECT_TYPE, object.id, JOIN_CODE_USED_CAUSE);
    }
    if (page.next === undefined) return;
    cursor = page.next;
  }
}

function serverKeyFrom(privatePem: string): ServerKey {
  const publicKey = publicKeyOf(privatePem);
  return { privatePem, publicKey, fingerprint: fingerprintOf(publicKey) };
}

/**
 * The server's key, from `worker-server-key.pem` in the home; made there, of
 * mode 600, when it is missing. A second process that makes it at the same
 * moment reads the first one's.
 */
export function loadServerKey(home: string): ServerKey {
  const path = join(home, SERVER_KEY_FILE);
  try {
    return serverKeyFrom(readFileSync(path, "utf8"));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  const made = makeKeyPair();
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return serverKeyFrom(readFileSync(path, "utf8"));
    throw error;
  }
  try {
    writeSync(fd, made.privatePem);
  } finally {
    closeSync(fd);
  }
  return serverKeyFrom(made.privatePem);
}
