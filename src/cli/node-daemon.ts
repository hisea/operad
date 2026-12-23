/**
 * A worker node's daemon (ADR 0002 D8): it dials the server, proves itself
 * with the node's key, says its version, keeps the connection with a
 * heartbeat and dials again after a drop, waiting longer after each failure up
 * to a minute. When the server runs another commit, it takes that commit's
 * files from the server over the same connection, puts them in its folder's
 * `current` and ends, for its service to start it again on them: it never
 * runs another version for work. The server's work comes on the stream: the
 * check commands, which `node-runs.ts` runs.
 *
 * It runs on a worker node, from an unpacked copy with no packages: it
 * imports only what Bun itself has and this repository's own files that do
 * the same (`test/cli/node-imports.test.ts`).
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  COMMIT,
  fingerprintOf,
  NODE_MISSED_HEARTBEATS,
  NODE_PATHS,
  NODE_SESSION_HEADER,
  nodeProofText,
  randomId,
  serverAddressProblem,
  serverProofText,
  signText,
  verifyText,
  type Challenge,
} from "../connection/node-crypto.ts";
import { COMMIT_FILE } from "../connection/node-version.ts";
import { LockTimeoutError, withLockFile } from "../platform/file-lock.ts";
import { nodeAgentVersions, type NodeAgentVersions } from "./node-agents.ts";
import { NodeRuns, type WaitedRun } from "./node-runs.ts";

/** The longest wait between two tries. */
export const BACKOFF_MAX_MS = 60_000;

/** The first wait after a failure; each failure in a row doubles it. */
export const BACKOFF_FIRST_MS = 1_000;

/** How long dialling may take before it counts as a failure. */
export const OPEN_TIMEOUT_MS = 30_000;

/** The exit code of a daemon that took a new version and must be started again on it. */
export const RESTART_EXIT_CODE = 75;

/** The node's settings, `node.json` in the daemon's folder (`node.schema.json`). */
export interface NodeConfig {
  /** The server's address: https on the tailnet, or http at 127.0.0.1 for tests. */
  readonly server: string;
  /** The node's name, as the server knows it. */
  readonly node: string;
  /** The server's public key, pinned when the node joined. */
  readonly serverKey: string;
}

/** The file names in the daemon's folder. */
export const NODE_FILES = {
  config: "node.json",
  key: "node-key.pem",
  current: "current",
} as const;

/** The timers the daemon runs on; a test fires them. */
export interface DaemonClock {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const daemonSystemClock: DaemonClock = {
  setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

export interface DaemonOptions {
  /** What this node has of the agents; a test says, so that no program of its machine is asked. */
  readonly agentVersions?: typeof nodeAgentVersions | undefined;
  readonly dir: string;
  readonly config: NodeConfig;
  readonly privatePem: string;
  /** The commit this daemon runs; undefined when it cannot tell, which never matches the server's. */
  readonly commit: string | undefined;
  readonly clock?: DaemonClock | undefined;
  readonly log: (line: string) => void;
  /** Ends the daemon. */
  readonly signal?: AbortSignal | undefined;
  /** Runs once the folder is this daemon's alone; "moved" ends it, for another service to run the folder. */
  readonly first?: (() => Promise<"go" | "moved">) | undefined;
}

export type DaemonEnd =
  | { readonly kind: "update"; readonly commit: string }
  | { readonly kind: "stopped" }
  | { readonly kind: "moved" };

/** The wait after `failures` failures in a row. */
export function backoffMs(failures: number): number {
  return Math.min(BACKOFF_FIRST_MS * 2 ** Math.max(0, failures), BACKOFF_MAX_MS);
}

/** A connection the server accepted. */
export interface Connection {
  readonly session: string;
  /** The commit the server runs. */
  readonly commit: string;
  readonly heartbeatMs: number;
  /** The runs the server still waits for, with how much of each it got. */
  readonly waited: readonly WaitedRun[];
  /** The server's lines after its welcome. */
  readonly lines: AsyncIterator<Record<string, unknown>>;
  /** Ends the connection. */
  close(): void;
}

/** A failure a person must act on, not a passing one. */
export class NodeRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NodeRefusal";
  }
}

function base(server: string): string {
  return server.replace(/\/+$/, "");
}

/** What the server said it refused with, or its status. */
export async function messageOfResponse(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && "message" in parsed && typeof parsed.message === "string") return parsed.message;
  } catch {
    // Not JSON: say the status.
  }
  return `the server answered ${response.status}`;
}

async function* jsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let held = "";
  for await (const chunk of body) {
    held += decoder.decode(chunk, { stream: true });
    let end = held.indexOf("\n");
    while (end >= 0) {
      const line = held.slice(0, end).trim();
      held = held.slice(end + 1);
      end = held.indexOf("\n");
      if (line.length === 0) continue;
      const value: unknown = JSON.parse(line);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) yield value as Record<string, unknown>;
    }
  }
}

/**
 * Dials the server once: checks that it is the server the node joined, by its
 * signature of a fresh nonce with the pinned key, then answers its challenge
 * with the node's key. Throws when anything fails.
 */
export async function openConnection(
  config: NodeConfig,
  privatePem: string,
  commit: string | undefined,
  opening?: AbortSignal,
  agents?: NodeAgentVersions,
): Promise<Connection> {
  const problem = serverAddressProblem(config.server);
  if (problem !== undefined) throw new NodeRefusal(problem);
  const abort = new AbortController();
  const give = (): void => abort.abort();
  opening?.addEventListener("abort", give, { once: true });
  try {
    return await dial(config, privatePem, commit, abort, agents);
  } finally {
    opening?.removeEventListener("abort", give);
  }
}

async function dial(
  config: NodeConfig,
  privatePem: string,
  commit: string | undefined,
  abort: AbortController,
  agents: NodeAgentVersions | undefined,
): Promise<Connection> {
  const url = base(config.server);
  const nonce = randomId();
  const asked = await fetch(`${url}${NODE_PATHS.challenge}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ node: config.node, nonce }),
    signal: abort.signal,
  });
  if (!asked.ok) throw new Error(await messageOfResponse(asked));
  const answer: unknown = await asked.json();
  const challenge = (answer as { challenge?: Partial<Challenge> } | null)?.challenge;
  const signature = (answer as { signature?: unknown } | null)?.signature;
  if (
    challenge === undefined ||
    typeof challenge.nonce !== "string" ||
    typeof challenge.server !== "string" ||
    typeof challenge.time !== "number" ||
    typeof signature !== "string"
  ) {
    throw new Error("the server's challenge is not one this node reads");
  }
  const made: Challenge = { nonce: challenge.nonce, server: challenge.server, time: challenge.time };
  if (made.server !== fingerprintOf(config.serverKey) || !verifyText(config.serverKey, serverProofText(nonce, made), signature)) {
    throw new NodeRefusal(`the server at ${config.server} is not the server this node joined: its key does not match ${fingerprintOf(config.serverKey)}`);
  }
  const response = await fetch(`${url}${NODE_PATHS.connect}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ node: config.node, nonce: made.nonce, signature: signText(privatePem, nodeProofText(config.node, made)), commit: commit ?? "unknown", ...(agents === undefined ? {} : { agents }) }),
    signal: abort.signal,
  });
  // A server that does not know the node's key (it was removed) will not take its work again.
  if (response.status === 401) throw new NodeRefusal(await messageOfResponse(response));
  if (!response.ok || response.body === null) throw new Error(await messageOfResponse(response));
  const lines = jsonLines(response.body);
  const first = await lines.next();
  const welcome = first.done === true ? undefined : first.value;
  if (welcome?.type !== "welcome" || typeof welcome.session !== "string" || typeof welcome.commit !== "string" || typeof welcome.heartbeatMs !== "number") {
    abort.abort();
    throw new Error("the server did not welcome the node");
  }
  const waited = Array.isArray(welcome.runs)
    ? welcome.runs.flatMap((one: unknown): WaitedRun[] => {
        const run = one as { id?: unknown; from?: unknown } | null;
        return typeof run?.id === "string" && typeof run.from === "number" ? [{ id: run.id, from: run.from }] : [];
      })
    : [];
  return {
    session: welcome.session,
    commit: welcome.commit,
    heartbeatMs: welcome.heartbeatMs,
    waited,
    lines,
    close: () => abort.abort(),
  };
}

/**
 * Takes the server's commit over the connection and puts it in the folder's
 * `current`, keeping the one before as `previous`. The running daemon has
 * read all its code by now, so its own files may move.
 */
export async function takeVersion(dir: string, config: NodeConfig, connection: Connection): Promise<void> {
  const commit = connection.commit;
  if (!COMMIT.test(commit)) throw new Error(`the server's version "${commit}" is not a commit`);
  const response = await fetch(`${base(config.server)}${NODE_PATHS.source}?commit=${commit}`, {
    headers: { [NODE_SESSION_HEADER]: connection.session },
  });
  if (!response.ok) throw new Error(await messageOfResponse(response));
  const tar = join(dir, `next-${commit}.tar`);
  const next = join(dir, "next");
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  try {
    writeFileSync(tar, new Uint8Array(await response.arrayBuffer()));
    const unpacked = Bun.spawnSync({ cmd: ["tar", "-xf", tar, "-C", next], stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    if (unpacked.exitCode !== 0) throw new Error(`tar could not unpack the server's version: ${unpacked.stderr.toString().trim()}`);
    writeFileSync(join(next, COMMIT_FILE), `${commit}\n`);
    const current = join(dir, NODE_FILES.current);
    const previous = join(dir, "previous");
    rmSync(previous, { recursive: true, force: true });
    if (existsSync(current)) renameSync(current, previous);
    renameSync(next, current);
  } finally {
    rmSync(tar, { force: true });
    rmSync(next, { recursive: true, force: true });
  }
}

/** Reads the daemon's folder: its settings and its key. */
export function readNodeFolder(dir: string): { readonly config: NodeConfig; readonly privatePem: string } {
  const raw: unknown = JSON.parse(readFileSync(join(dir, NODE_FILES.config), "utf8"));
  const { server, node, serverKey } = (raw ?? {}) as Partial<Record<string, unknown>>;
  if (typeof server !== "string" || typeof node !== "string" || typeof serverKey !== "string") {
    throw new NodeRefusal(`${join(dir, NODE_FILES.config)} needs "server", "node" and "serverKey"`);
  }
  return { config: { server, node, serverKey }, privatePem: readFileSync(join(dir, NODE_FILES.key), "utf8") };
}

function wait(clock: DaemonClock, ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const timer = clock.setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = (): void => {
      clock.clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Keeps one connection: a heartbeat out, and a watch that ends it when the server says nothing for too long. */
async function stayConnected(options: DaemonOptions, connection: Connection, clock: DaemonClock, runs: NodeRuns): Promise<void> {
  let heartbeat: unknown;
  let watch: unknown;
  const url = base(options.config.server);
  const armWatch = (): void => {
    if (watch !== undefined) clock.clearTimeout(watch);
    watch = clock.setTimeout(() => {
      options.log("the server said nothing for too long");
      connection.close();
    }, connection.heartbeatMs * NODE_MISSED_HEARTBEATS);
  };
  const beat = (): void => {
    heartbeat = clock.setTimeout(() => {
      void fetch(`${url}${NODE_PATHS.heartbeat}`, { method: "POST", headers: { [NODE_SESSION_HEADER]: connection.session } }).then(
        async (response) => {
          if (response.ok) {
            beat();
            return;
          }
          options.log(`the server refused the heartbeat: ${await messageOfResponse(response)}`);
          connection.close();
        },
        () => connection.close(),
      );
    }, connection.heartbeatMs);
  };
  const stop = (): void => connection.close();
  options.signal?.addEventListener("abort", stop, { once: true });
  armWatch();
  beat();
  try {
    for (;;) {
      const next = await connection.lines.next();
      if (next.done === true) return;
      armWatch();
      // A ping only keeps the connection; work goes to the runs.
      if (next.value.type !== "ping") runs.handle(next.value);
    }
  } catch {
    // The connection was closed or dropped.
  } finally {
    options.signal?.removeEventListener("abort", stop);
    if (heartbeat !== undefined) clock.clearTimeout(heartbeat);
    if (watch !== undefined) clock.clearTimeout(watch);
    connection.close();
  }
}

function why(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs until stopped, or until it took the server's version (then its
 * service starts it again on that version).
 */
export async function runDaemon(options: DaemonOptions): Promise<DaemonEnd> {
  try {
    // One daemon to a folder: a second would end the first one's runs and remove its files.
    return await withLockFile(join(options.dir, "daemon.lock"), () => runAlone(options), { timeoutMs: 0, label: "node", onLog: options.log });
  } catch (error) {
    if (error instanceof LockTimeoutError) throw new Error(`a daemon already runs from ${options.dir}`);
    throw error;
  }
}

async function runAlone(options: DaemonOptions): Promise<DaemonEnd> {
  const runs = new NodeRuns({ dir: options.dir, server: base(options.config.server), log: options.log });
  await runs.sweep();
  if ((await options.first?.()) === "moved") return { kind: "moved" };
  try {
    return await connectLoop(options, runs);
  } finally {
    // The daemon ends: nothing it started runs on without it.
    await runs.stopAll();
  }
}

async function connectLoop(options: DaemonOptions, runs: NodeRuns): Promise<DaemonEnd> {
  const clock = options.clock ?? daemonSystemClock;
  const { config, log } = options;
  let failures = 0;
  const stopped = (): boolean => options.signal?.aborted === true;
  while (!stopped()) {
    try {
      const opening = new AbortController();
      const stopOpening = (): void => opening.abort();
      options.signal?.addEventListener("abort", stopOpening, { once: true });
      const timer = clock.setTimeout(stopOpening, OPEN_TIMEOUT_MS);
      let connection: Connection;
      try {
        const agents = await (options.agentVersions ?? nodeAgentVersions)(options.dir, opening.signal);
        connection = await openConnection(config, options.privatePem, options.commit, opening.signal, agents);
      } finally {
        clock.clearTimeout(timer);
        options.signal?.removeEventListener("abort", stopOpening);
      }
      failures = 0;
      if (connection.commit !== options.commit) {
        log(`the server runs version ${connection.commit.slice(0, 12)}, this node ${options.commit?.slice(0, 12) ?? "an unknown one"}: taking the server's`);
        try {
          await takeVersion(options.dir, config, connection);
        } finally {
          connection.close();
        }
        log(`took version ${connection.commit.slice(0, 12)}; starting again on it`);
        return { kind: "update", commit: connection.commit };
      }
      log(`connected to ${config.server} as ${config.node}, version ${connection.commit.slice(0, 12)}`);
      runs.attach(connection.session, connection.waited);
      try {
        await stayConnected(options, connection, clock, runs);
      } finally {
        runs.detach();
      }
      if (stopped()) break;
      log("the connection to the server dropped");
    } catch (error) {
      if (stopped()) break;
      const reason = why(error);
      log(
        error instanceof NodeRefusal
          ? reason
          : `cannot reach the server at ${config.server} (is the tailnet up on this machine?): ${reason}`,
      );
      // The server refused this node: nothing it runs will be taken, so nothing runs on for it.
      if (error instanceof NodeRefusal) {
        const left = runs.running();
        if (left > 0) log(`stopping ${left} run(s) the server will not take`);
        await runs.stopAll();
      }
      failures += 1;
    }
    const ms = backoffMs(failures - 1);
    log(`trying again in ${Math.round(ms / 1000)}s`);
    await wait(clock, ms, options.signal);
  }
  return { kind: "stopped" };
}
