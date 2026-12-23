/**
 * The server's HTTP: MCP over HTTP (ADR 0002 D11) and, when given, the fixed
 * resources of the apps (ADR 0002 D10, `http.ts`). `POST /mcp` answers one
 * JSON-RPC message and `GET /mcp` is the server-sent event stream of the
 * session's channel messages. MCP needs a session token, every other request a
 * client token; nothing logs either.
 */

import type { SecretMask } from "../chats/secret-mask.ts";
import type { ModelCatalog } from "../agents/index.ts";
import type { OwnSearch } from "../bots/index.ts";
import type { Chats } from "../chats/index.ts";
import type { Store } from "../store/index.ts";
import type { Tasks } from "../tasks/types.ts";
import { CHANNEL_METHOD, openFeed, readOnChange, type Feed } from "./events.ts";
import { bearer, resourceServer, type ResourceServer } from "./http.ts";
import { answerDesktopUpdate, isDesktopUpdatePath } from "./desktop-updates.ts";
import { answerMessage, rpcFailure, RPC_ERRORS } from "./mcp.ts";
import {
  TOKEN_OBJECT_TYPE,
  TOKEN_RENAMED_CAUSE,
  TOKEN_REVOKED_CAUSE,
  markSessionTokenUsed,
  verifySessionToken,
  type SessionGrant,
} from "./tokens.ts";
import type { ResourcesOptions } from "./resources.ts";
import { originOf } from "./listen.ts";
import { isLocalRequest } from "./terminals.ts";
import { isNodePath, type NodeLink } from "./node-link.ts";
import type { ServedProject } from "./tools.ts";
import {
  createServerDoctorService,
  type DoctorAnswer,
  type DoctorService,
  type DoctorSizes,
} from "./doctor.ts";
import type { ServiceHost, ServiceSpec } from "../platform/service.ts";
import type { Clock } from "../platform/process-group.ts";

export const MCP_PATH = "/mcp";

/** One listener the server binds; production uses Bun.serve. */
export interface McpListener {
  readonly hostname?: string | undefined;
  readonly port?: number | undefined;
  requestIP?(request: Request): { readonly address?: string | undefined } | null;
  timeout?(request: Request, seconds: number): void;
  stop(closeActiveConnections?: boolean): Promise<void>;
}

export interface McpListenerInput {
  readonly hostname: string;
  readonly port: number;
  readonly fetch: (request: Request, self: McpListener) => Promise<Response>;
}

/** Starts one listener; a test supplies its own binding. */
export type McpListenerStarter = (input: McpListenerInput) => McpListener;

function bunListener(input: McpListenerInput): McpListener {
  let server: Bun.Server<undefined>;
  server = Bun.serve({
    hostname: input.hostname,
    port: input.port,
    fetch: (request) => input.fetch(request, server),
  });
  return server;
}

export interface McpServerOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly projects: readonly ServedProject[];
  /** The home's tasks, where a bot's own tasks are; defaults to the resources' tasks. */
  readonly tasks?: Tasks | undefined;
  /** 0, the default, takes a free port. */
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  /** More addresses to listen on, each on the same port as the first (`listen.ts`). */
  readonly alsoListenOn?: readonly string[] | undefined;
  /** Starts each listener; production uses Bun.serve. */
  readonly listen?: McpListenerStarter | undefined;
  readonly log?: ((message: string) => void) | undefined;
  /** The time last use is recorded at; defaults to the resources' time or `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** What a bot's session searches; without it the search tools say so. */
  readonly ownSearch?: OwnSearch | undefined;
  /** The one set of secret values, masked out of every argument of every call a session makes. */
  readonly mask?: SecretMask | undefined;
  /** The home, where `projects.json` is; defaults to the resources' home. Without one a bot cannot add a project. */
  readonly home?: string | undefined;
  /** The agents this server can run; defaults to the resources'. */
  readonly agentNames?: readonly string[] | undefined;
  /** What the agents say of their models; defaults to the resources'. */
  readonly models?: ModelCatalog | undefined;
  /** Told when a bot wrote files of its own memory directly (`bot-memory-tools.ts`). */
  readonly memoryWritten?: ((bot: string, paths: readonly string[]) => void) | undefined;
  /** The worker node endpoint (`node-link.ts`); without it no node can connect. */
  readonly nodeLink?: NodeLink | undefined;
  /** The apps' resources; without them only MCP is served. */
  readonly resources?: Omit<ResourcesOptions, "store" | "chats" | "projects" | "log"> | undefined;
  /** When the server started, for its doctor answer; defaults to now. */
  readonly startedAt?: number | undefined;
  /** The version (commit) the server runs, for its doctor answer. */
  readonly version?: string | undefined;
  /** The service this server reads for the doctor's service check; defaults to this home's. */
  readonly service?: ServiceSpec | undefined;
  /** The service host the doctor reads; defaults to the machine's. */
  readonly serviceHost?: ServiceHost | undefined;
  /** The PATH the doctor checks agent programs on. */
  readonly doctorPath?: string | undefined;
  /** The clock the doctor's timers use; a test injects its own. */
  readonly doctorClock?: Clock | undefined;
  /** How long the doctor keeps its last answer. */
  readonly doctorCacheMs?: number | undefined;
  /** Replaces the doctor's disk size reads, for a test. */
  readonly doctorSizes?: DoctorSizes | undefined;
}

export interface McpServer {
  /** The MCP endpoint. */
  readonly url: string;
  /** The server's origin, where the resources are. */
  readonly origin: string;
  /** The origin on each address the server listens on, the first address first. */
  readonly origins: readonly string[];
  /** The server's checks of itself, as GET /v1/doctor answers them. */
  doctor(): Promise<DoctorAnswer>;
  stop(): Promise<void>;
}

interface Stream {
  readonly close: () => void;
}

function homeOf(options: McpServerOptions): string | undefined {
  return options.home ?? options.resources?.home;
}

function agentNamesOf(options: McpServerOptions): readonly string[] | undefined {
  return options.agentNames ?? options.resources?.agentNames;
}

function modelsOf(options: McpServerOptions): ModelCatalog | undefined {
  return options.models ?? options.resources?.models;
}

export function startMcpServer(options: McpServerOptions): McpServer {
  const { store, chats, projects } = options;
  const log = options.log ?? ((message: string) => void process.stderr.write(`${message}\n`));
  const doctorNow = options.now ?? options.resources?.now;
  const startedAt = options.startedAt ?? (doctorNow === undefined ? Date.now() : doctorNow());
  let listeningPort = options.port ?? 0;
  let doctorService: DoctorService | undefined;
  const doctorAnswer = async (): Promise<DoctorAnswer> => {
    const home = homeOf(options);
    if (home === undefined) throw new Error("this server has no home folder");
    doctorService ??= createServerDoctorService({
      home,
      port: listeningPort,
      startedAt,
      ...(options.version === undefined ? {} : { version: options.version }),
      ...(options.service === undefined ? {} : { service: options.service }),
      ...(options.serviceHost === undefined ? {} : { host: options.serviceHost }),
      ...(options.doctorPath === undefined ? {} : { path: options.doctorPath }),
      ...(doctorNow === undefined ? {} : { now: doctorNow }),
      ...(options.doctorClock === undefined ? {} : { clock: options.doctorClock }),
      ...(options.doctorCacheMs === undefined ? {} : { cacheMs: options.doctorCacheMs }),
      ...(options.doctorSizes === undefined ? {} : { sizes: options.doctorSizes }),
      ...(options.resources?.userHome === undefined ? {} : { userHome: options.resources.userHome }),
    });
    return await doctorService.answer();
  };
  /** One stream for each session: a newer one replaces the older. */
  const streams = new Map<string, Stream>();
  const nowOf = options.now ?? options.resources?.now;
  const resources: ResourceServer | undefined =
    options.resources === undefined
      ? undefined
      : resourceServer({
          ...(options.ownSearch === undefined ? {} : { ownSearch: options.ownSearch }),
          ...options.resources,
          ...(nowOf === undefined ? {} : { now: nowOf }),
          store,
          chats,
          projects,
          log,
          doctor: doctorAnswer,
        });

  const events = (token: string, grant: SessionGrant): Response => {
    const encoder = new TextEncoder();
    let feed: Feed | undefined;
    let stream: Stream | undefined;
    let stopTokenWatch: (() => void) | undefined;
    const forget = (): void => {
      feed?.close();
      stopTokenWatch?.();
      if (streams.get(grant.session) === stream) streams.delete(grant.session);
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true;
        stream = {
          close() {
            if (!open) return;
            open = false;
            forget();
            controller.close();
          },
        };
        streams.get(grant.session)?.close();
        streams.set(grant.session, stream);
        controller.enqueue(encoder.encode(": open\n\n"));
        // A bot hears of its tasks as messages in its chat (`bot-feed.ts`), not here: nothing reads a channel of its session.
        if (grant.bot === undefined) feed = openFeed({
          store,
          chats,
          served: projects,
          grant: readOnChange(store, TOKEN_OBJECT_TYPE, () => verifySessionToken(store, token)),
          revoked: () => stream?.close(),
          send: (notification) => {
            const message = { jsonrpc: "2.0", method: CHANNEL_METHOD, params: notification };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(message)}\n\n`));
          },
          log,
        });
        stopTokenWatch = store.watch((fact) => {
          if (
            fact.object?.type === TOKEN_OBJECT_TYPE &&
            (fact.cause === TOKEN_REVOKED_CAUSE || fact.cause === TOKEN_RENAMED_CAUSE) &&
            verifySessionToken(store, token) === undefined
          ) {
            stream?.close();
          }
        });
      },
      cancel() {
        forget();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  };

  const fetchOne = async (request: Request, self: McpListener): Promise<Response> => {
    // A worker node proves itself with its key, never with a token, and reaches nothing else.
    if (options.nodeLink !== undefined && isNodePath(new URL(request.url).pathname)) {
      return await options.nodeLink.answer(request, () => self.timeout?.(request, 0));
    }
    // The desktop app's updater sends no token; what it downloads is signed (`desktop-updates.ts`).
    const home = homeOf(options);
    if (home !== undefined && isDesktopUpdatePath(new URL(request.url).pathname)) {
      return await answerDesktopUpdate(home, request);
    }
    if (resources !== undefined && new URL(request.url).pathname !== MCP_PATH) {
      return resources.answer(
        request,
        () => self.timeout?.(request, 0),
        isLocalRequest(self.requestIP?.(request)?.address, request),
      );
    }
    const token = bearer(request);
    const grant = token === undefined ? undefined : verifySessionToken(store, token);
    if (token === undefined || grant === undefined) {
      return new Response("unauthorized", {
        status: 401,
        headers: { "www-authenticate": "Bearer" },
      });
    }
    markSessionTokenUsed(store, grant.session, nowOf ?? Date.now);
    if (new URL(request.url).pathname !== MCP_PATH) return new Response("not found", { status: 404 });
    if (request.method === "GET") {
      // A quiet stream is not an idle connection.
      self.timeout?.(request, 0);
      return events(token, grant);
    }
    if (request.method !== "POST") {
      return new Response("method not allowed", { status: 405, headers: { allow: "GET, POST" } });
    }
    self.timeout?.(request, 0);
    let message: unknown;
    try {
      message = await request.json();
    } catch {
      return Response.json(rpcFailure(null, RPC_ERRORS.parse, "the body is not JSON"), { status: 400 });
    }
    const response = await answerMessage(message, {
      store,
      chats,
      served: projects,
      grant,
      log,
      ...(options.ownSearch === undefined ? {} : { ownSearch: options.ownSearch }),
      ...(options.mask === undefined ? {} : { mask: options.mask }),
      ...(homeOf(options) === undefined ? {} : { home: homeOf(options) }),
      ...(agentNamesOf(options) === undefined ? {} : { agentNames: agentNamesOf(options) }),
      ...(modelsOf(options) === undefined ? {} : { models: modelsOf(options) }),
      ...(options.resources?.defaultAgent === undefined ? {} : { defaultAgent: options.resources.defaultAgent }),
      ...(nowOf === undefined ? {} : { clock: nowOf }),
      ...(options.memoryWritten === undefined ? {} : { memoryWritten: options.memoryWritten }),
      ...((options.tasks ?? options.resources?.tasks) === undefined
        ? {}
        : { tasks: options.tasks ?? options.resources?.tasks }),
      ...(options.resources?.workerNodes === undefined
        ? {}
        : { workerNodes: options.resources.workerNodes }),
      doctor: doctorAnswer,
    });
    return response === undefined ? new Response(null, { status: 202 }) : Response.json(response);
  };

  const servers: McpListener[] = [];
  const listen = options.listen ?? bunListener;
  let port = 0;
  const stopServers = (): Promise<unknown> => Promise.all(servers.splice(0).map((server) => server.stop(true)));
  try {
    const first = listen({
      hostname: options.hostname ?? "127.0.0.1",
      port: options.port ?? 0,
      fetch: fetchOne,
    });
    servers.push(first);
    port = first.port ?? 0;
    listeningPort = port;
    for (const address of options.alsoListenOn ?? []) {
      servers.push(listen({ hostname: address, port, fetch: fetchOne }));
    }
  } catch (error) {
    void stopServers();
    throw error;
  }
  const [main] = servers;
  if (main === undefined) throw new Error("the server did not start");
  const origins = servers.map((server) => originOf(server.hostname ?? "127.0.0.1", port));

  return {
    url: `http://${main.hostname}:${main.port}${MCP_PATH}`,
    origin: `http://${main.hostname}:${main.port}`,
    origins,
    doctor: doctorAnswer,
    async stop() {
      for (const stream of [...streams.values()]) stream.close();
      options.nodeLink?.stop();
      resources?.closeStreams();
      await stopServers();
    },
  };
}
