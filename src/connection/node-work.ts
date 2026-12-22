/**
 * The check commands and agents a worker node's daemon runs for the server
 * (ADR 0002 D8), over the connection the daemon dialled (`node-link.ts`).
 *
 * The server sends work on the connection's stream: `bring` (a commit to a
 * place's or a task's tree), `run` (a shell line in that tree, with its
 * environment), `agent` (claude or pi in a task's tree, with its input), `input` (a
 * line for a running agent, numbered, so one sent twice is taken once),
 * `take` (what an agent left in a task's tree), `prepared` (the project's
 * prepare commands ran in it), `taken` (the server holds what a take gave),
 * `keep` (the tasks whose folders stay) and `stop`. The daemon answers with short requests on the same session:
 *
 * - `pack`: the git objects of the commit that the node lacks. The daemon
 *   names the commits it has; the server packs the commit without what those
 *   reach (`git pack-objects --revs`), as the `git push` of the earlier ssh
 *   path did. The node keeps the history, so a check that asks git works as
 *   it does here, and a later commit sends only what is new. A tar of the
 *   tree would send every file every time and leave the check no git.
 * - `brought`: the tree is ready, or why not.
 * - `output`: bytes of the run's output from an offset. The daemon writes
 *   them to a file first; after a dropped connection it sends from where the
 *   server says it got to, so nothing is run twice and nothing is lost.
 * - `exit`: how the line ended, with the output's length, or that the node
 *   lost the run.
 * - `held`: a folder the server no longer names stays, as it holds work the
 *   server did not get, or has no record of what the server holds of it.
 *
 * A `take` is answered as a run is: its output is a git pack of what the
 * server lacks and its end names the tree's state, so after a dropped
 * connection it too goes on where it was.
 *
 * When a node connects, the server names the runs it still waits for, with
 * how much of each it got; the daemon stops every other run it has. So a run
 * the server stopped while the node was away, or one of a server that
 * restarted, ends on the node too.
 */

import { findGit } from "../platform/git-program.ts";
import { messageOf } from "../platform/support.ts";
import { workerNodeDoesNotAnswer } from "../projects/worker-nodes.ts";
import type {
  NodeRunRequest,
  NodeRunResult,
  TaskBringRequest,
  TaskBringResult,
  WorkerNodeAgents,
  WorkerNodeHost,
  WorkerNodeSession,
} from "../projects/node-session.ts";
import { NODE_PATHS, randomId } from "./node-crypto.ts";

/** The largest body of the daemon's work requests: a part of output in base64, with room. */
export const WORK_BODY_LIMIT = 512 * 1024;

/** How the work reaches the connections. */
export interface WorkLink {
  /** Sends a line on the node's connection; false when it is not connected. */
  send(node: string, message: Record<string, unknown>): boolean;
  /** Whether the node is connected on the server's version. */
  ready(node: string): boolean;
  /** The nodes that joined. */
  known(): readonly string[];
}

/** What the server waits for from one node: the runs it started there and the brings that go on. */
export interface WaitedRun {
  readonly id: string;
  /** How many bytes of the run's output the server got. */
  readonly from: number;
}

export interface NodeWork {
  readonly host: WorkerNodeHost;
  /** The runs to name in a node's welcome. */
  runsOf(node: string): readonly WaitedRun[];
  /** A node connected: a check waiting for it looks again. */
  connected(node: string): void;
  /**
   * A node's connection ends: its brings fail; its runs wait for it, unless
   * it was removed: then each is stopped on the node, while the connection
   * still carries the line, and fails here.
   */
  disconnected(node: string, removed: boolean): void;
  /** Answers one of the daemon's work requests, or undefined when the path is not one. */
  answer(path: string, node: string, request: Request): Promise<Response | undefined>;
  /** Stops every run, telling the nodes. */
  stop(): void;
}

/** The paths of the daemon's work requests. */
export const WORK_PATHS = {
  pack: NODE_PATHS.pack,
  brought: NODE_PATHS.brought,
  output: NODE_PATHS.output,
  exit: NODE_PATHS.exit,
  held: NODE_PATHS.held,
} as const;

interface WorkEnd extends NodeRunResult {
  /** The state a `take` ended with. */
  readonly state?: string | undefined;
}

interface RunWork {
  readonly kind: "run";
  /** The lines an agent was sent after its start; all go again when the node is back, which leaves out what it has. */
  readonly inputs: string[];
  readonly id: string;
  readonly node: string;
  received: number;
  readonly onBytes: (bytes: Uint8Array) => void;
  /** Whether it fails when the connection drops, instead of waiting for the node. */
  readonly once: boolean;
  readonly resolve: (result: WorkEnd) => void;
}

interface BringWork {
  readonly kind: "bring";
  readonly id: string;
  readonly node: string;
  readonly repository: string;
  /** The commits the node is to have. */
  readonly commits: readonly string[];
  readonly resolve: (result: TaskBringResult) => void;
}

type Work = RunWork | BringWork;

const SHA = /^[0-9a-f]{40}$/;

function json(status: number, value: Record<string, unknown>): Response {
  return Response.json(value, { status, headers: { "cache-control": "no-store" } });
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | undefined> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > WORK_BODY_LIMIT) return undefined;
  const text = await request.text();
  if (text.length > WORK_BODY_LIMIT) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The commits of `haves` this repository holds, so a pack may leave out what they reach. */
function heldCommits(git: string, repository: string, haves: readonly string[]): readonly string[] {
  const wanted = haves.filter((one) => SHA.test(one));
  if (wanted.length === 0) return [];
  const done = Bun.spawnSync({
    cmd: [git, "-C", repository, "cat-file", "--batch-check=%(objectname) %(objecttype)"],
    stdin: Buffer.from(`${wanted.join("\n")}\n`),
    stdout: "pipe",
    stderr: "ignore",
  });
  if (done.exitCode !== 0) return [];
  return done.stdout
    .toString()
    .split("\n")
    .flatMap((line) => {
      const [sha, type] = line.split(" ");
      return sha !== undefined && type === "commit" && SHA.test(sha) ? [sha] : [];
    });
}

/** The objects of `commits` that what `haves` reach does not hold, as one pack. */
function packOf(repository: string, commits: readonly string[], haves: readonly string[]): ReadableStream<Uint8Array> | string {
  const git = findGit();
  if (git === undefined) return "git is not installed on the server's machine";
  const held = heldCommits(git, repository, haves);
  const child = Bun.spawn({
    cmd: [git, "-C", repository, "-c", "core.fsmonitor=false", "pack-objects", "--revs", "--stdout", "-q"],
    stdin: Buffer.from([...commits, ...held.map((one) => `^${one}`)].map((line) => `${line}\n`).join("")),
    stdout: "pipe",
    stderr: "ignore",
  });
  return child.stdout;
}

export function createNodeWork(link: WorkLink, log: (line: string) => void): NodeWork {
  const works = new Map<string, Work>();
  let waiters: (() => void)[] = [];
  const listeners: ((node: string) => void)[] = [];

  const take = (id: unknown, node: string): Work | undefined => {
    if (typeof id !== "string") return undefined;
    const work = works.get(id);
    return work?.node === node ? work : undefined;
  };

  /** Ends one piece of work once: it leaves the map and stops listening for an abort. */
  const settler = <T>(id: string, signal: AbortSignal, onAbort: () => void, resolve: (result: T) => void) =>
    (result: T): void => {
      if (works.get(id) === undefined) return;
      works.delete(id);
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };

  const bring = (
    node: string,
    request: Pick<TaskBringRequest, "projectKey" | "repository" | "commit" | "signal">,
    where: { readonly place: number } | Pick<TaskBringRequest, "task" | "session" | "branch" | "refs" | "author">,
  ): Promise<TaskBringResult> =>
    new Promise((resolve) => {
      if (request.signal.aborted) {
        resolve({ ok: false, kind: "failed", detail: "cancelled" });
        return;
      }
      const id = randomId();
      const onAbort = (): void => finish({ ok: false, kind: "failed", detail: "cancelled" });
      const finish = settler<TaskBringResult>(id, request.signal, onAbort, resolve);
      const commits = [request.commit, ...("task" in where ? Object.values(where.refs ?? {}) : [])];
      works.set(id, { kind: "bring", id, node, repository: request.repository, commits, resolve: finish });
      request.signal.addEventListener("abort", onAbort, { once: true });
      const sent = link.ready(node) && link.send(node, {
        type: "bring",
        id,
        project: request.projectKey,
        ...where,
        commit: request.commit,
      });
      if (!sent) finish({ ok: false, kind: "unreachable", detail: "the worker node is not connected" });
    });

  /** Has the node start something and waits for its end; `send` reaches its stdin. */
  const start = (
    node: string,
    request: { readonly signal: AbortSignal; readonly once?: boolean; readonly onBytes: (bytes: Uint8Array) => void },
    message: Readonly<Record<string, unknown>>,
  ): { readonly ended: Promise<WorkEnd>; send(line: string): void } => {
    const id = randomId();
    const inputs: string[] = [];
    const ended = new Promise<WorkEnd>((resolve) => {
      if (request.signal.aborted) {
        resolve({ exitCode: null, signal: null, dropped: false });
        return;
      }
      const onAbort = (): void => {
        // The node stops it now, or when it is back: it is no longer among the runs the server waits for.
        link.send(node, { type: "stop", id });
        finish({ exitCode: null, signal: null, dropped: false });
      };
      const finish = settler<WorkEnd>(id, request.signal, onAbort, resolve);
      works.set(id, {
        kind: "run",
        inputs,
        id,
        node,
        received: 0,
        onBytes: request.onBytes,
        once: request.once === true,
        resolve: finish,
      });
      request.signal.addEventListener("abort", onAbort, { once: true });
      const sent = link.ready(node) && link.send(node, { ...message, id });
      if (!sent) finish({ exitCode: null, signal: null, dropped: true });
    });
    return {
      ended,
      send: (line) => {
        if (!works.has(id)) return;
        inputs.push(line);
        link.send(node, { type: "input", id, at: inputs.length - 1, line });
      },
    };
  };

  /** As `start`, for output that is text: a character that two parts share is given whole. */
  const startText = (
    node: string,
    request: Pick<NodeRunRequest, "signal" | "onOutput">,
    message: Readonly<Record<string, unknown>>,
  ): { readonly ended: Promise<NodeRunResult>; send(line: string): void } => {
    const decoder = new TextDecoder();
    const give = (text: string): void => {
      if (text.length > 0) request.onOutput(text);
    };
    const started = start(node, { signal: request.signal, onBytes: (bytes) => give(decoder.decode(bytes, { stream: true })) }, message);
    const ended = started.ended.then((end) => {
      give(decoder.decode());
      return end;
    });
    return { ended, send: (line) => started.send(line) };
  };

  const run = (node: string, request: NodeRunRequest): Promise<NodeRunResult> =>
    startText(node, request, { type: "run", tree: request.tree, line: request.line, env: request.env ?? {} }).ended;

  const session = (node: string): WorkerNodeSession => ({
    probe: () => Promise.resolve(link.ready(node) ? { ok: true } : { ok: false, kind: "unreachable" }),
    bring: (request) => bring(node, request, { place: request.place }),
    run: (request) => run(node, request),
  });

  const agents = (node: string): WorkerNodeAgents => ({
    ready: () => link.ready(node),
    bring: (request) => {
      const { task, session: earlier, branch, refs, author } = request;
      return bring(node, request, { task, session: earlier, branch, refs, author });
    },
    run: (request) => {
      const started = startText(node, request, {
        type: "agent",
        agent: request.agent,
        tree: request.tree,
        input: request.input,
        ...(request.resume === undefined ? {} : { resume: request.resume }),
      });
      return {
        send: (line) => started.send(line),
        ended: started.ended.then((end) => ({
          exitCode: end.exitCode,
          lost: end.dropped,
          ...(end.dropped
            ? { problem: workerNodeDoesNotAnswer(node) }
            : end.spawnError === undefined
              ? {}
              : { problem: end.spawnError }),
        })),
      };
    },
    prepared: (tree) => {
      if (link.ready(node)) link.send(node, { type: "prepared", tree });
    },
    take: async (request) => {
      const { signal, once, onPack } = request;
      const end = await start(node, { signal, once, onBytes: onPack }, {
        type: "take",
        project: request.projectKey,
        tree: request.tree,
        branch: request.branch,
        given: request.given,
      }).ended;
      if (end.state !== undefined) return { ok: true, state: end.state };
      return { ok: false, lost: end.dropped, detail: end.dropped ? workerNodeDoesNotAnswer(node) : (end.spawnError ?? "cancelled") };
    },
    taken: (tree, state) => {
      if (link.ready(node)) link.send(node, { type: "taken", tree, state });
    },
    keep: (projectKey, tasks) => {
      if (link.ready(node)) link.send(node, { type: "keep", project: projectKey, tasks });
    },
  });

  const host: WorkerNodeHost = {
    known: () => link.known(),
    open: session,
    agents,
    onConnected: (listener) => {
      listeners.push(listener);
    },
    changed: (signal) =>
      new Promise((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        const done = (): void => {
          signal.removeEventListener("abort", done);
          waiters = waiters.filter((one) => one !== done);
          resolve();
        };
        waiters.push(done);
        signal.addEventListener("abort", done, { once: true });
      }),
  };

  const pack = async (node: string, request: Request): Promise<Response> => {
    const body = await bodyOf(request);
    const work = take(body?.id, node);
    if (work?.kind !== "bring") return json(410, { message: "the server no longer waits for this" });
    const haves = Array.isArray(body?.haves) ? body.haves.filter((one): one is string => typeof one === "string") : [];
    const made = packOf(work.repository, work.commits, haves);
    if (typeof made === "string") {
      work.resolve({ ok: false, kind: "failed", detail: made });
      return json(500, { message: made });
    }
    return new Response(made, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } });
  };

  const brought = async (node: string, request: Request): Promise<Response> => {
    const body = await bodyOf(request);
    const work = take(body?.id, node);
    if (work?.kind !== "bring") return json(410, { message: "the server no longer waits for this" });
    const tree = body?.tree;
    if (body?.ok === true && typeof tree === "string") {
      work.resolve({ ok: true, tree, sessionLost: body.sessionLost === true, unprepared: body.unprepared === true });
    }
    else {
      const detail = typeof body?.detail === "string" ? body.detail : "the worker node did not say why";
      log(`worker node ${node}: could not take ${(work.commits[0] ?? "").slice(0, 12)}: ${detail}`);
      work.resolve({ ok: false, kind: "failed", detail });
    }
    return new Response(null, { status: 204 });
  };

  const output = async (node: string, request: Request): Promise<Response> => {
    const body = await bodyOf(request);
    const work = take(body?.id, node);
    if (work?.kind !== "run") return json(410, { message: "the server no longer waits for this" });
    const from = body?.from;
    const data = body?.data;
    if (typeof from !== "number" || !Number.isSafeInteger(from) || from < 0 || typeof data !== "string") {
      return json(400, { message: "output needs its offset and its bytes" });
    }
    const bytes = Buffer.from(data, "base64");
    // A part from before what was got is sent again after a drop: only its new end counts.
    if (from <= work.received && from + bytes.length > work.received) {
      const fresh = bytes.subarray(work.received - from);
      work.received += fresh.length;
      work.onBytes(fresh);
    }
    return json(200, { received: work.received });
  };

  const exit = async (node: string, request: Request): Promise<Response> => {
    const body = await bodyOf(request);
    const work = take(body?.id, node);
    if (work?.kind !== "run") return json(410, { message: "the server no longer waits for this" });
    if (body?.lost === true) {
      log(`worker node ${node}: lost a run`);
      work.resolve({ exitCode: null, signal: null, dropped: true });
      return json(200, { received: work.received });
    }
    if (body?.size !== work.received) return json(409, { received: work.received });
    const exitCode = typeof body.exitCode === "number" ? body.exitCode : null;
    const signal = typeof body.signal === "string" ? body.signal : null;
    const spawnError = typeof body.spawnError === "string" ? body.spawnError : undefined;
    const state = typeof body.state === "string" && SHA.test(body.state) ? body.state : undefined;
    work.resolve({
      exitCode,
      signal,
      dropped: false,
      ...(spawnError === undefined ? {} : { spawnError }),
      ...(state === undefined ? {} : { state }),
    });
    return json(200, { received: work.received });
  };

  const held = async (node: string, request: Request): Promise<Response> => {
    const body = await bodyOf(request);
    const { folder, branch, unrecorded } = body ?? {};
    if (typeof folder !== "string") return json(400, { message: "a kept folder needs its path" });
    const why = unrecorded === true
      ? "which has no record of what the server holds of it; a person may remove it"
      : `${typeof branch === "string" ? `of branch ${JSON.stringify(branch)}` : "which was only to be read"}: it holds work the server did not get`;
    log(`worker node ${node}: kept ${JSON.stringify(folder)} ${why}`);
    return new Response(null, { status: 204 });
  };

  return {
    host,
    runsOf(node) {
      return [...works.values()].flatMap((work) =>
        work.kind === "run" && work.node === node ? [{ id: work.id, from: work.received }] : [],
      );
    },
    connected(node) {
      for (const work of works.values()) {
        if (work.kind !== "run" || work.node !== node) continue;
        for (const [at, line] of work.inputs.entries()) link.send(node, { type: "input", id: work.id, at, line });
      }
      for (const listener of listeners) listener(node);
      for (const waiter of [...waiters]) waiter();
    },
    disconnected(node, removed) {
      for (const work of [...works.values()]) {
        if (work.node !== node) continue;
        if (work.kind === "bring") work.resolve({ ok: false, kind: "unreachable", detail: "the worker node went away" });
        else if (removed || work.once) {
          link.send(node, { type: "stop", id: work.id });
          work.resolve({ exitCode: null, signal: null, dropped: true });
        }
      }
    },
    async answer(path, node, request) {
      try {
        if (path === WORK_PATHS.pack) return await pack(node, request);
        if (path === WORK_PATHS.brought) return await brought(node, request);
        if (path === WORK_PATHS.output) return await output(node, request);
        if (path === WORK_PATHS.exit) return await exit(node, request);
        if (path === WORK_PATHS.held) return await held(node, request);
      } catch (error) {
        log(`worker node ${node}: ${path} failed: ${messageOf(error)}`);
        return json(500, { message: "the request failed" });
      }
      return undefined;
    },
    stop() {
      for (const work of [...works.values()]) {
        if (work.kind === "run") {
          link.send(work.node, { type: "stop", id: work.id });
          work.resolve({ exitCode: null, signal: null, dropped: true });
        } else {
          work.resolve({ ok: false, kind: "unreachable", detail: "the server stops" });
        }
      }
    },
  };
}
