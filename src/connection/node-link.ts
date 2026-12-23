/**
 * The worker node endpoint (ADR 0002 D8, D11): where a worker node's daemon
 * dials in, on the server's own port, under `/worker-node/`.
 *
 * The transport is plain HTTP streams, the same the apps' event streams use,
 * because the tailnet's proxy (`tailnet/proxy.ts`) forwards a request and
 * streams its answer but does not forward a WebSocket upgrade. A connection is
 * one long `POST connect` whose answer is a stream of JSON lines from the
 * server; the daemon's side is short `POST heartbeat`s that name the session
 * the stream opened. The session is a random id that lives only in this
 * process and in the daemon's memory and dies with the stream: it is not a
 * token, and nothing stores it.
 *
 * A node proves itself on each connection, as ssh does: it asks for a
 * challenge with a nonce of its own, the server answers with a challenge
 * (nonce, its key's fingerprint, its time) signed together with that nonce,
 * and the node signs the challenge with its key. A challenge works once and
 * for a minute. A node's key allows nothing but this endpoint: no MCP, no
 * resource of the apps.
 *
 * Work for the node (the check commands, `node-work.ts`) goes as lines on the
 * stream, and the node answers with short requests on its session.
 */

import { NODE_AGENTS } from "../agents/adapter.ts";
import { randomId, serverProofText, nodeProofText, signText, verifyText, isPublicKey, NODE_HEARTBEAT_MS, NODE_MISSED_HEARTBEATS, NODE_PATHS, NODE_SESSION_HEADER, type Challenge } from "./node-crypto.ts";
import { dropExpiredJoinCodes, JOIN_CODE_TTL_MS, JoinRefusal, listNodeKeys, markNodeSeen, nodeKey, NODE_KEY_OBJECT_TYPE, NODE_REMOVED_CAUSE, useJoinCode, type ServerKey } from "./node-keys.ts";
import { packagedServer } from "../platform/packaged.ts";
import type { Clock } from "../platform/process-group.ts";
import type { WorkerNodeHost } from "../projects/node-session.ts";
import { createNodeWork, WORK_PATHS } from "./node-work.ts";
import { messageOf } from "../platform/support.ts";
import type { Store } from "../store/index.ts";

/** How long a challenge may be answered. */
export const CHALLENGE_TTL_MS = 60_000;

/** At most this many challenges wait for an answer; the oldest goes first. */
const CHALLENGES_KEPT = 256;

/** The largest body a node sends. */
const BODY_LIMIT = 16 * 1024;

/** The version the server runs and where its code is, so a node can take the same code. */
export interface ServerVersion {
  readonly commit: string;
  /** The server's own source folder, a git work tree that holds the commit. */
  readonly root: string;
}

/** What the server knows of one node that joined. */
export interface NodeState {
  readonly node: string;
  readonly fingerprint: string;
  readonly joinedAt: number;
  readonly online: boolean;
  /** The commit the node's daemon runs, while it is connected. */
  readonly version?: string;
  /** Whether the node runs the server's version, so it may be given work. */
  readonly ready: boolean;
  readonly lastSeenAt?: number;
}

export interface NodeLinkOptions {
  readonly store: Store;
  readonly key: ServerKey;
  /** Undefined when the server cannot say which commit it runs: nodes then cannot connect. */
  readonly version: ServerVersion | undefined;
  readonly clock: Clock;
  readonly now: () => number;
  readonly log: (line: string) => void;
  readonly heartbeatMs?: number | undefined;
  /** The tar of the commit; defaults to `git archive`. */
  readonly archive?: ((version: ServerVersion) => ReadableStream<Uint8Array>) | undefined;
}

export interface NodeLink {
  /** Answers a request under `/worker-node/`. */
  answer(request: Request, keepOpen: () => void): Promise<Response>;
  /** Every node that joined, with whether it is connected now. */
  nodes(): readonly NodeState[];
  /** The nodes as the checks reach them: their work goes over their connections. */
  readonly host: WorkerNodeHost;
  /** Calls `listener` when a node connects, goes away or is seen. */
  watch(listener: () => void): () => void;
  /** Ends every connection. */
  stop(): void;
}

/** Whether a path is the worker node endpoint's. */
export function isNodePath(pathname: string): boolean {
  return pathname.startsWith("/worker-node/");
}

interface Session {
  readonly id: string;
  readonly node: string;
  readonly commit: string;
  readonly connectedAt: number;
  lastSeenAt: number;
  timer: unknown;
  ping: unknown;
  send(message: Record<string, unknown>): void;
  close(): void;
}

function refuse(status: number, message: string): Response {
  return Response.json({ message }, { status, headers: { "cache-control": "no-store" } });
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | undefined> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > BODY_LIMIT) return undefined;
  const text = await request.text();
  if (text.length > BODY_LIMIT) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** What a node says it has, for the log: ", with claude 2.1.355 and pi 1.10.0". */
export function agentsSaid(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const said = NODE_AGENTS.flatMap((agent) => {
    const version: unknown = Reflect.get(value, agent);
    return typeof version === "string" && /^[\w.+-]{1,40}$/.test(version) ? [`${agent} ${version}`] : [];
  });
  return said.length === 0 ? ", with no agent" : `, with ${said.join(" and ")}`;
}

/** What a packaged server holds that a node does not take: it has its own Bun, and needs no packages. */
const NOT_FOR_NODES = ["./bun", "./node_modules", "./src/connection/tailnet/native"] as const;

/**
 * The server's code as a tar: its commit from a source checkout, and from a
 * server the desktop app carries, which has no git, its own folder.
 */
export function codeArchive(version: ServerVersion): ReadableStream<Uint8Array> {
  const cmd =
    packagedServer(version.root) === undefined
      ? ["git", "-C", version.root, "archive", "--format=tar", version.commit]
      : ["tar", "-cf", "-", ...NOT_FOR_NODES.map((name) => `--exclude=${name}`), "-C", version.root, "."];
  const child = Bun.spawn({
    cmd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  return child.stdout;
}

export function startNodeLink(options: NodeLinkOptions): NodeLink {
  const { store, key, clock, now, log } = options;
  const heartbeatMs = options.heartbeatMs ?? NODE_HEARTBEAT_MS;
  const archive = options.archive ?? codeArchive;
  const challenges = new Map<string, { readonly node: string; readonly challenge: Challenge }>();
  const sessions = new Map<string, Session>();
  const byNode = new Map<string, Session>();
  const ready = (node: string): boolean => {
    const session = byNode.get(node);
    return session !== undefined && options.version !== undefined && session.commit === options.version.commit;
  };
  const watchers = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...watchers]) {
      try {
        listener();
      } catch {
        // A watcher that fails does not stop the connection.
      }
    }
  };
  const work = createNodeWork(
    {
      send: (node, message) => {
        const session = byNode.get(node);
        if (session === undefined) return false;
        session.send(message);
        return true;
      },
      ready,
      known: () => listNodeKeys(store).map((known) => known.node),
    },
    log,
  );

  const end = (session: Session, why: string): void => {
    if (sessions.get(session.id) !== session) return;
    sessions.delete(session.id);
    if (byNode.get(session.node) === session) {
      // Still the node's session: a removed node is told to stop its runs on it before it closes.
      work.disconnected(session.node, why === "removed");
      byNode.delete(session.node);
    }
    if (session.timer !== undefined) clock.clearTimeout(session.timer);
    if (session.ping !== undefined) clock.clearTimeout(session.ping);
    if (nodeKey(store, session.node) !== undefined) markNodeSeen(store, session.node, session.lastSeenAt, true);
    log(`worker node ${session.node}: offline (${why})`);
    session.close();
    notify();
  };

  const armWatch = (session: Session): void => {
    if (session.timer !== undefined) clock.clearTimeout(session.timer);
    session.timer = clock.setTimeout(() => end(session, "no heartbeat"), heartbeatMs * NODE_MISSED_HEARTBEATS);
  };

  // Join codes that expired go at start and then once per code lifetime, so the store keeps no dead ones.
  let sweepTimer: unknown;
  const sweepCodes = (): void => {
    dropExpiredJoinCodes(store, now());
    sweepTimer = clock.setTimeout(sweepCodes, JOIN_CODE_TTL_MS);
  };
  sweepCodes();

  const stopWatch = store.watch((fact) => {
    if (fact.object?.type !== NODE_KEY_OBJECT_TYPE || fact.cause !== NODE_REMOVED_CAUSE) return;
    const session = byNode.get(fact.object.id);
    if (session !== undefined) end(session, "removed");
    // A node removed while away: the server stops waiting for its runs; the node ends them once it is refused.
    else work.disconnected(fact.object.id, true);
  });

  const challenge = async (request: Request): Promise<Response> => {
    const body = await bodyOf(request);
    const node = body?.node;
    const nodeNonce = body?.nonce;
    if (typeof node !== "string" || typeof nodeNonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(nodeNonce)) {
      return refuse(400, "a challenge needs the node's name and a nonce");
    }
    const made: Challenge = { nonce: randomId(), server: key.fingerprint, time: now() };
    challenges.set(made.nonce, { node, challenge: made });
    for (const old of challenges.keys()) {
      if (challenges.size <= CHALLENGES_KEPT) break;
      challenges.delete(old);
    }
    // Whether the node is known is not said here: the same answer goes to every name.
    return Response.json({ challenge: made, signature: signText(key.privatePem, serverProofText(nodeNonce, made)) });
  };

  const connect = async (request: Request, keepOpen: () => void): Promise<Response> => {
    const body = await bodyOf(request);
    const node = body?.node;
    const nonce = body?.nonce;
    const signature = body?.signature;
    const commit = body?.commit;
    if (typeof node !== "string" || typeof nonce !== "string" || typeof signature !== "string" || typeof commit !== "string") {
      return refuse(400, "a connection needs the node's name, the challenge, its signature and the node's version");
    }
    const asked = challenges.get(nonce);
    // A challenge works once, whatever the answer.
    challenges.delete(nonce);
    if (asked === undefined || asked.node !== node) return refuse(401, "the challenge is not known or was used already");
    if (now() - asked.challenge.time > CHALLENGE_TTL_MS || now() < asked.challenge.time) {
      return refuse(401, "the challenge is too old");
    }
    const known = nodeKey(store, node);
    if (known === undefined || !verifyText(known.publicKey, nodeProofText(node, asked.challenge), signature)) {
      return refuse(401, "the node is not known or its signature does not hold");
    }
    if (options.version === undefined) return refuse(503, "the server cannot say which version it runs");
    const serverCommit = options.version.commit;
    keepOpen();
    const encoder = new TextEncoder();
    let session: Session | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true;
        const send = (message: unknown): void => {
          if (open) controller.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
        };
        const made: Session = {
          id: randomId(),
          node,
          commit,
          connectedAt: now(),
          lastSeenAt: now(),
          timer: undefined,
          ping: undefined,
          send,
          close() {
            if (!open) return;
            open = false;
            try {
              controller.close();
            } catch {
              // The node went away and the stream is closed already.
            }
          },
        };
        session = made;
        const earlier = byNode.get(node);
        if (earlier !== undefined) end(earlier, "connected again");
        sessions.set(made.id, made);
        byNode.set(node, made);
        markNodeSeen(store, node, made.lastSeenAt, true);
        armWatch(made);
        const ping = (): void => {
          made.ping = clock.setTimeout(() => {
            send({ type: "ping" });
            ping();
          }, heartbeatMs);
        };
        ping();
        log(`worker node ${node}: online, version ${commit.slice(0, 12)}${commit === serverCommit ? "" : ` (the server runs ${serverCommit.slice(0, 12)})`}${agentsSaid(body?.agents)}`);
        // A node on another version is never sent work: it takes the server's version and starts again.
        const current = commit === serverCommit;
        send({ type: "welcome", session: made.id, commit: serverCommit, heartbeatMs, runs: current ? work.runsOf(node) : [] });
        if (current) work.connected(node);
        notify();
      },
      cancel() {
        if (session !== undefined) end(session, "disconnected");
      },
    });
    request.signal.addEventListener("abort", () => {
      if (session !== undefined) end(session, "disconnected");
    }, { once: true });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
  };

  const sessionOf = (request: Request): Session | undefined => {
    const id = request.headers.get(NODE_SESSION_HEADER);
    return id === null ? undefined : sessions.get(id);
  };

  const heartbeat = (request: Request): Response => {
    const session = sessionOf(request);
    if (session === undefined) return refuse(404, "the connection is gone; connect again");
    session.lastSeenAt = now();
    markNodeSeen(store, session.node, session.lastSeenAt);
    armWatch(session);
    notify();
    return new Response(null, { status: 204 });
  };

  const source = (request: Request): Response => {
    const session = sessionOf(request);
    if (session === undefined) return refuse(404, "the connection is gone; connect again");
    const version = options.version;
    const wanted = new URL(request.url).searchParams.get("commit");
    if (version === undefined || wanted !== version.commit) return refuse(404, "only the server's own version is given");
    log(`worker node ${session.node}: takes version ${version.commit.slice(0, 12)}`);
    return new Response(archive(version), { headers: { "content-type": "application/x-tar", "cache-control": "no-store" } });
  };

  const join = async (request: Request): Promise<Response> => {
    const body = await bodyOf(request);
    const code = body?.code;
    const publicKey = body?.publicKey;
    if (typeof code !== "string" || !isPublicKey(publicKey)) return refuse(400, "joining needs the join code and the node's public key");
    try {
      const joined = useJoinCode(store, code, publicKey, now());
      log(`worker node ${joined.node}: joined with key ${joined.fingerprint}`);
      return Response.json({ node: joined.node, serverKey: key.publicKey });
    } catch (error) {
      if (error instanceof JoinRefusal) return refuse(403, error.message);
      throw error;
    }
  };

  return {
    async answer(request, keepOpen) {
      const url = new URL(request.url);
      try {
        if (url.pathname === NODE_PATHS.identity && request.method === "GET") return Response.json({ serverKey: key.publicKey });
        if (request.method === "GET" && url.pathname === NODE_PATHS.source) return source(request);
        if (request.method !== "POST") return refuse(405, "this address takes POST");
        if (url.pathname === NODE_PATHS.join) return await join(request);
        if (url.pathname === NODE_PATHS.challenge) return await challenge(request);
        if (url.pathname === NODE_PATHS.connect) return await connect(request, keepOpen);
        if (url.pathname === NODE_PATHS.heartbeat) return heartbeat(request);
        if ((Object.values(WORK_PATHS) as string[]).includes(url.pathname)) {
          const session = sessionOf(request);
          if (session === undefined) return refuse(404, "the connection is gone; connect again");
          const answered = await work.answer(url.pathname, session.node, request);
          if (answered !== undefined) return answered;
        }
        return refuse(404, "there is nothing at this address");
      } catch (error) {
        log(`worker node request ${url.pathname} failed: ${messageOf(error)}`);
        return refuse(500, "the request failed");
      }
    },
    nodes() {
      return listNodeKeys(store).map((known) => {
        const session = byNode.get(known.node);
        const lastSeenAt = session?.lastSeenAt ?? known.lastSeenAt;
        return {
          node: known.node,
          fingerprint: known.fingerprint,
          joinedAt: known.joinedAt,
          online: session !== undefined,
          ready: ready(known.node),
          ...(session === undefined ? {} : { version: session.commit }),
          ...(lastSeenAt === undefined ? {} : { lastSeenAt }),
        };
      });
    },
    host: work.host,
    watch(listener) {
      watchers.add(listener);
      return () => void watchers.delete(listener);
    },
    stop() {
      stopWatch();
      clock.clearTimeout(sweepTimer);
      work.stop();
      for (const session of [...sessions.values()]) end(session, "the server stops");
    },
  };
}
