/**
 * The keys of worker nodes and of the server (ADR 0002 D11): Ed25519 key
 * pairs, their fingerprints, and the texts each side signs when a node's
 * daemon connects. A node proves itself as ssh does: it signs a fresh
 * challenge of the server's, and the server signs the node's nonce first, so
 * the node knows it reached the server it joined.
 *
 * This file is read by the daemon on a worker node, which has no packages
 * installed: it imports only what Bun itself has.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";

/** A key pair: the private key as PKCS #8 PEM, the public key as its 32 raw bytes in base64url. */
export interface KeyPair {
  readonly privatePem: string;
  readonly publicKey: string;
}

/** A challenge of the server's: used once, and refused once it is old. */
export interface Challenge {
  /** 32 random bytes, base64url. */
  readonly nonce: string;
  /** The fingerprint of the server's key: a challenge of one server is worth nothing at another. */
  readonly server: string;
  /** When the server made it, in its own milliseconds. */
  readonly time: number;
}

/** A fresh Ed25519 key pair. */
export function makeKeyPair(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("the new key has no public part");
  return { privatePem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(), publicKey: jwk.x };
}

/** The public key of a private key in PEM. */
export function publicKeyOf(privatePem: string): string {
  const jwk = createPublicKey(createPrivateKey(privatePem)).export({ format: "jwk" });
  if (jwk.crv !== "Ed25519" || typeof jwk.x !== "string") throw new Error("the key is not an Ed25519 key");
  return jwk.x;
}

/** Whether a text is a public key this file reads: 32 bytes in base64url. */
export function isPublicKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) && Buffer.from(value, "base64url").length === 32;
}

/** The fingerprint a person compares, as ssh shows one: `SHA256:` and the hash of the raw key in base64 without padding. */
export function fingerprintOf(publicKey: string): string {
  const hash = createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("base64");
  return `SHA256:${hash.replace(/=+$/, "")}`;
}

/** 32 random bytes in base64url, for a nonce or a session. */
export function randomId(): string {
  return randomBytes(32).toString("base64url");
}

/** The signature of a text with a private key in PEM, in base64url. */
export function signText(privatePem: string, text: string): string {
  return sign(null, Buffer.from(text, "utf8"), createPrivateKey(privatePem)).toString("base64url");
}

/** Whether `signature` is the public key's signature of the text; false for anything malformed. */
export function verifyText(publicKey: string, text: string, signature: string): boolean {
  if (!isPublicKey(publicKey) || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
    return verify(null, Buffer.from(text, "utf8"), key, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

/** What the server signs: the node's nonce bound to the challenge it answers with. */
export function serverProofText(nodeNonce: string, challenge: Challenge): string {
  return ["operad-worker-server-v1", nodeNonce, challenge.nonce, challenge.server, String(challenge.time)].join("\n");
}

/** What a node signs: its name bound to the server's challenge. */
export function nodeProofText(node: string, challenge: Challenge): string {
  return ["operad-worker-node-v1", node, challenge.nonce, challenge.server, String(challenge.time)].join("\n");
}

/** A worker node's name: what a queue names it by. */
export const NODE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/** The paths of the worker node endpoint on the server's port. */
export const NODE_PATHS = {
  identity: "/worker-node/identity",
  join: "/worker-node/join",
  challenge: "/worker-node/challenge",
  connect: "/worker-node/connect",
  heartbeat: "/worker-node/heartbeat",
  source: "/worker-node/source",
  pack: "/worker-node/pack",
  brought: "/worker-node/brought",
  output: "/worker-node/output",
  exit: "/worker-node/exit",
  held: "/worker-node/held",
} as const;

/** The header that names a connected node's session on its heartbeats and its code request. */
export const NODE_SESSION_HEADER = "x-operad-node-session";

/** How often a daemon sends a heartbeat and the server writes to the stream. */
export const NODE_HEARTBEAT_MS = 15_000;

/** A side that hears nothing from the other for this many heartbeats counts the connection gone. */
export const NODE_MISSED_HEARTBEATS = 3;

/** A commit's name, as a version: forty hex digits. */
export const COMMIT = /^[0-9a-f]{40}$/;

/**
 * Whether a daemon may talk to this address: https (the server's tailnet
 * address), or plain http only at this machine's loopback, for tests. Any
 * other plain http address is refused, with the line a person reads.
 */
export function serverAddressProblem(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `"${url}" is not an address`;
  }
  if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") {
    return "the server's address has no user, password, query or fragment";
  }
  if (parsed.protocol === "https:") return undefined;
  if (parsed.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(parsed.hostname)) return undefined;
  return "give the server's https address on the tailnet (https://<name>.<tailnet>.ts.net); plain http is refused";
}
