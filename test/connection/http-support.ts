/**
 * A real server with the apps' resources over one project and one bot, a fake
 * agent, and the generated desktop client. Every answer the client gets is
 * checked against its schema in the description.
 */

import { expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  OperadApiError,
  operadClient,
  readEvents,
  type ChatEvent,
  type OperadClient,
  type StreamEvent,
} from "../../desktop/src/api/operad-api.ts";
import type { NodeLink } from "../../src/connection/node-link.ts";
import type { Store } from "../../src/store/index.ts";
import type { OwnSearch } from "../../src/bots/index.ts";
import { API, matchRoute, routesOf, schemaProblem, successOf } from "../../src/connection/api.ts";
import {
  createAgentStatusService,
  createClientToken,
  createSessionToken,
  openBots,
  openChats,
  openProjects,
  openStore,
  startMcpServer,
  type McpListenerStarter,
  type McpServerOptions,
  type ResourcesOptions,
  type SubscriptionUsage,
} from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { manualClock, tempRoot } from "../support.ts";
import { writeSettings } from "./support.ts";

const ROUTES = routesOf(API);

/** Fails the test when an answer does not fit the description. */
export async function checkAnswer(method: string, url: string, response: Response): Promise<void> {
  const match = matchRoute(ROUTES, method, new URL(url).pathname);
  if (match.kind !== "found") return;
  const success = successOf(API, match.route.operation);
  if (!response.ok) {
    const problem = schemaProblem(API, { $ref: "#/components/schemas/Refusal" }, await response.clone().json());
    expect(problem).toBeUndefined();
    return;
  }
  expect(response.status).toBe(success.status);
  if (success.type !== "application/json") return;
  const problem = schemaProblem(API, success.schema, await response.clone().json(), "the answer");
  expect(problem, `${match.route.operation.operationId}: ${problem ?? ""}`).toBeUndefined();
}

export const USAGE: readonly SubscriptionUsage[] = [
  {
    id: "claude",
    title: "Claude Max",
    plan: "Max",
    windows: [
      { label: "5h", leftPercent: 60, resetsAt: 1_000 },
      { label: "7d", group: "opus", leftPercent: 20, resetsAt: 9_000 },
    ],
    tightest: { label: "7d", group: "opus", leftPercent: 20, resetsAt: 9_000 },
    checkedAt: 500,
    stale: false,
  },
  { id: "grok", title: "Grok", windows: [], stale: true, error: "grok is not logged in" },
];

export async function httpFixture(
  extra: Partial<Pick<ResourcesOptions, "terminals" | "home" | "botEffects" | "userHome" | "models" | "topics" | "memoryWritten" | "reviews" | "dreaming" | "agentNames" | "installed" | "readUsage" | "watchUsage" | "agentStatus" | "defaultAgent" | "version">> & {
    /** The bots' search, made on the fixture's store. */
    readonly search?: (store: Store) => OwnSearch;
    /** The doctor's own options, for a test of GET /v1/doctor. */
    readonly doctor?: Pick<McpServerOptions, "startedAt" | "version" | "service" | "serviceHost" | "doctorPath" | "doctorClock" | "doctorCacheMs" | "doctorSizes"> | undefined;
  } = {},
  alsoListenOn: readonly string[] = [],
  listen?: McpListenerStarter,
  /** The worker node endpoint, made on the fixture's store. */
  withNodeLink?: (store: Store, log: (line: string) => void) => NodeLink,
  offersFullAccess?: (chatId: string, agent: string) => boolean,
) {
  const { search: _search, doctor: doctorOptions, ...withoutSearch } = extra;
  const root = await tempRoot();
  const alphaPath = join(root, "alpha");
  mkdirSync(alphaPath);
  writeSettings(alphaPath, { queues: { default: { agents: [{ agent: "fake", models: ["small"] }], places: 1 } } });
  // The store's time stands still unless a test moves it: ties in time are ordered by the server alone.
  let storeNow = 1_000;
  const clock = (): number => storeNow;
  const beats = manualClock();
  const store = openStore({ path: join(root, "store.sqlite"), clock });
  const adapter = new AwaitedAdapter("fake");
  // The chats' own clock, for a test that times a reply.
  let chatNow = 1_000;
  const chatClock = (): number => chatNow;
  // The timers that delete an upload no message takes.
  const uploadClock = manualClock();
  const attachmentsDir = join(root, "attachments");
  const chats = openChats({ store, adapters: [adapter], clock: chatClock, attachmentsDir, timers: uploadClock, ...(offersFullAccess === undefined ? {} : { offersFullAccess }), ...(extra.installed === undefined ? {} : { installed: extra.installed }) });
  const alpha = openProjects({ store, projectPath: alphaPath, home: root, clock });
  // The home the bots live in: the one the test gives the server, so the shared folder of a made bot is the same one.
  const bots = openBots({ store, home: extra.home ?? root, clock });
  bots.apply({ name: "helper", agent: "fake", model: "small" });
  const logged: string[] = [];
  const projects = [{ id: "alpha", projects: alpha }];
  const log = (line: string): void => void logged.push(line);
  const statusBin = join(root, "status-bin");
  mkdirSync(statusBin, { recursive: true });
  const agentStatus =
    extra.agentStatus ??
    createAgentStatusService({
      home: root,
      userHome: join(root, "status-user"),
      path: statusBin,
      folders: [],
      clock: beats,
      cwd: root,
      platform: "linux",
      git: () => undefined,
    });
  const nodeLink = withNodeLink?.(store, log);
  let clockNow = Date.now();
  const now = (): number => clockNow;
  const given = {
    tasks: alpha.tasks,
    bots,
    agents: { agents: { fake: { wallTimeSecs: 600, stallSecs: 60, model: "small" } } },
    agentNames: ["fake", "pi"],
    agentStatus,
    readUsage: () => Promise.resolve(USAGE),
    ...withoutSearch,
    ...(extra.search === undefined ? {} : { ownSearch: extra.search(store) }),
    ...(nodeLink === undefined ? {} : { workerNodes: () => nodeLink.nodes(), watchQueues: (listener: () => void) => nodeLink.watch(listener) }),
    clock: beats,
    now,
  };
  const server = startMcpServer({
    store,
    chats,
    projects,
    home: root,
    log,
    alsoListenOn,
    ...(doctorOptions === undefined ? {} : doctorOptions),
    ...(listen === undefined ? {} : { listen }),
    ...(nodeLink === undefined ? {} : { nodeLink }),
    resources: given,
  });
  /** What the server's resources run with, for a test that calls a part directly. */
  const resources: ResourcesOptions = { ...given, store, chats, projects, log };
  const { token } = createClientToken(store, { client: "desktop" });
  const session = createSessionToken(store, { session: "lead", projects: ["alpha"] }).token;
  const checked: Promise<void>[] = [];
  const client = (given = token): OperadClient =>
    operadClient({
      baseUrl: server.origin,
      token: given,
      fetch: async (url, init) => {
        const response = await fetch(url, init);
        checked.push(checkAnswer(init.method ?? "GET", url, response));
        return response;
      },
    });
  return {
    root,
    attachmentsDir,
    uploadClock,
    store,
    adapter,
    chats,
    alpha,
    bots,
    server,
    token,
    session,
    logged,
    api: client(),
    client,
    beats,
    now,
    setNow(value: number): void {
      clockNow = value;
    },
    setChatNow(value: number): void {
      chatNow = value;
    },
    /** Moves the store's time, which a message's time is. */
    setStoreNow(value: number): void {
      storeNow = value;
    },
    resources,
    async stop(): Promise<void> {
      await Promise.all(checked);
      await server.stop();
      agentStatus.close();
      store.close();
    },
  };
}

export type HttpFixture = Awaited<ReturnType<typeof httpFixture>>;

/** A raw request with a token, for what the generated client does not send. */
export function raw(f: HttpFixture, method: string, path: string, token?: string, body?: string): Promise<Response> {
  return fetch(`${f.server.origin}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body }),
  });
}

/** A chat's stream; `next` waits for its next event, and `until` for one that fits. */
export async function follow(f: HttpFixture, chat: string, lastEventId?: string, waiting = false) {
  const abort = new AbortController();
  const response = await f.api.chatEvents(chat, lastEventId, waiting ? { include: "waiting" } : undefined, abort.signal);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const events = readEvents<ChatEvent>(response);
  const next = async (): Promise<StreamEvent<ChatEvent> | undefined> => {
    const result = await events.next();
    if (result.done === true) return undefined;
    const problem = schemaProblem(API, { $ref: "#/components/schemas/ChatEvent" }, result.value.data, "the event");
    expect(problem).toBeUndefined();
    return result.value;
  };
  return {
    next,
    async until(fits: (event: ChatEvent) => boolean): Promise<StreamEvent<ChatEvent>> {
      for (;;) {
        const event = await next();
        if (event === undefined) throw new Error("the stream ended");
        if (fits(event.data)) return event;
      }
    },
    close: () => abort.abort(),
  };
}

/** Moves a task to pending, waiting for acceptance with its checks passed. */
export function toAcceptance(f: HttpFixture, task: string): void {
  f.alpha.tasks.finishWork(task);
  f.alpha.tasks.checkPassed(task);
}

/** Resolves once the chat has stored `count` events of a type. */
export async function chatEvent(f: HttpFixture, chat: string, type: "message" | "question", count: number): Promise<void> {
  const stream = f.chats.stream(chat, { after: 0 });
  let seen = 0;
  try {
    for await (const event of stream) {
      if (event.type === type) seen += 1;
      if (seen >= count) return;
    }
  } finally {
    stream.close();
  }
}

/** Resolves once the chat's running reply says `text` so far. */
export function outputReaches(f: HttpFixture, chat: string, text: string): Promise<void> {
  const reached = Promise.withResolvers<void>();
  let sofar = "";
  const stop = f.chats.watchOutput(chat, (output) => {
    sofar = sofar.slice(0, output.from) + output.text;
    if (sofar === text) reached.resolve();
  });
  return reached.promise.finally(stop);
}

/** The refusal a request of the client ends with. */
export async function refusal(call: Promise<unknown>): Promise<OperadApiError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof OperadApiError) return error;
    throw error;
  }
  throw new Error("the request was not refused");
}
