/** A real MCP server on a free port over two projects, and a client for it. */

import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentLimiter,
  AgentSessions,
  FakeAdapter,
  createSessionToken,
  openChats,
  openProjects,
  openTasks,
  openStore,
  startMcpServer,
  type ChannelNotification,
  type Chats,
  type ModelCatalog,
  type OwnSearch,
  type SecretMask,
  type Store,
} from "../../src/index.ts";
import { tempRoot, waitUntil } from "../support.ts";
import { hookTaskSaves } from "../fixtures/runner-world.ts";

export function writeSettings(folder: string, settings: Record<string, unknown>): void {
  mkdirSync(join(folder, ".operad"), { recursive: true });
  writeFileSync(
    join(folder, ".operad", "project.json"),
    JSON.stringify({ remote: null, checks: ["true"], ...settings }),
  );
}

export interface FixtureOptions {
  readonly alpha?: Record<string, unknown>;
  /** The time the projects' tasks and the home's tasks go by; the real time without it. */
  readonly clock?: (() => number) | undefined;
  /** Makes the alpha folder before its settings are written. */
  readonly prepareFolder?: (folder: string) => void;
  /** The search a bot's session uses, made once the store is open. */
  readonly ownSearch?: (store: Store, root: string) => OwnSearch;
  /** What the agents say of their models. */
  readonly models?: ModelCatalog;
  /** The one set of secret values every chat and call is masked with. */
  readonly mask?: SecretMask;
  /** Sessions of the agent that may run at once; one without it. */
  readonly sessions?: number;
  /** Told when a bot wrote files of its own memory directly. */
  readonly memoryWritten?: (bot: string, paths: readonly string[]) => void;
  /** The store's time, which a message's time is; the real time without it. */
  readonly storeClock?: () => number;
}

export async function fixture(options: FixtureOptions = {}) {
  const root = await tempRoot();
  const alphaPath = join(root, "alpha");
  const betaPath = join(root, "beta");
  mkdirSync(alphaPath);
  mkdirSync(betaPath);
  options.prepareFolder?.(alphaPath);
  writeSettings(alphaPath, options.alpha ?? {});
  writeSettings(betaPath, {});
  const store = openStore({ path: join(root, "store.sqlite"), ...(options.storeClock === undefined ? {} : { clock: options.storeClock }) });
  hookTaskSaves(store);
  const adapter = new FakeAdapter("fake");
  const chats = openChats({
    store,
    adapters: [adapter],
    ...(options.mask === undefined ? {} : { mask: options.mask }),
    ...(options.sessions === undefined
      ? {}
      : { sessions: new AgentSessions({ limiter: new AgentLimiter({ limitsOf: () => ({ sessions: options.sessions ?? 1, wallTimeSecs: 0, stallSecs: 0 }) }) }) }),
  });
  const alpha = openProjects({
    store,
    projectPath: alphaPath,
    projectId: "alpha",
    home: join(root, "home"),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  const beta = openProjects({
    store,
    projectPath: betaPath,
    projectId: "beta",
    home: join(root, "home"),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  // The home's tasks, where a bot's own tasks are.
  const home = openTasks({ store, ...(options.clock === undefined ? {} : { clock: options.clock }) });
  const served = [
    { id: "alpha", projects: alpha },
    { id: "beta", projects: beta },
  ];
  const logged: string[] = [];
  const server = startMcpServer({
    store,
    chats,
    projects: served,
    tasks: home,
    home: join(root, "home"),
    agentNames: ["fake", "claude", "pi"],
    ...(options.models === undefined ? {} : { models: options.models }),
    log: (line) => logged.push(line),
    ...(options.ownSearch === undefined ? {} : { ownSearch: options.ownSearch(store, root) }),
    ...(options.mask === undefined ? {} : { mask: options.mask }),
    ...(options.memoryWritten === undefined ? {} : { memoryWritten: options.memoryWritten }),
    ...(options.clock === undefined ? {} : { now: options.clock }),
  });
  const { token } = createSessionToken(store, { session: "lead", projects: ["alpha"] });
  return {
    root,
    store,
    adapter,
    chats,
    alpha,
    beta,
    home,
    served,
    server,
    token,
    logged,
    async stop(): Promise<void> {
      await server.stop();
      store.close();
    },
  };
}

export type Fixture = Awaited<ReturnType<typeof fixture>>;

export function post(url: string, token: string | undefined, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export interface ToolAnswer {
  readonly isError?: boolean;
  readonly content: readonly { readonly text: string }[];
  readonly structuredContent?: Record<string, unknown>;
}

export async function call(
  f: Fixture,
  name: string,
  args: Record<string, unknown> = {},
  token = f.token,
): Promise<ToolAnswer> {
  const response = await post(f.server.url, token, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const body = (await response.json()) as { result?: ToolAnswer; error?: { message: string } };
  if (body.result === undefined) throw new Error(body.error?.message ?? "no result");
  return body.result;
}

/** The structured result of a call that must succeed. */
export async function ok(
  f: Fixture,
  name: string,
  args: Record<string, unknown> = {},
  token = f.token,
): Promise<Record<string, unknown>> {
  const answer = await call(f, name, args, token);
  expect(answer.isError, answer.content[0]?.text).toBeUndefined();
  return answer.structuredContent ?? {};
}

/** The text of a call that must be refused. */
export async function refused(
  f: Fixture,
  name: string,
  args: Record<string, unknown>,
  token = f.token,
): Promise<string> {
  const answer = await call(f, name, args, token);
  expect(answer.isError).toBe(true);
  return answer.content[0]?.text ?? "";
}

export async function open(f: Fixture, title: string, token = f.token): Promise<string> {
  const receipt = await ok(f, "open_task", { project: "alpha", title, text: `do ${title}` }, token);
  return String(receipt.task);
}

/** The session's event stream; `next` waits for the next channel message. */
export async function listen(f: Fixture, token = f.token) {
  const abort = new AbortController();
  const response = await fetch(f.server.url, {
    headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
    signal: abort.signal,
  });
  expect(response.status).toBe(200);
  const body = response.body;
  if (body === null) throw new Error("no stream");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const next = async (): Promise<ChannelNotification | undefined> => {
    for (;;) {
      const at = buffer.indexOf("\n\n");
      if (at >= 0) {
        const block = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        if (!block.startsWith("data: ")) continue;
        const message = JSON.parse(block.slice(6)) as { method: string; params: ChannelNotification };
        expect(message.method).toBe("notifications/claude/channel");
        return message.params;
      }
      const chunk = await reader.read();
      if (chunk.done) return undefined;
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };
  return { next, close: () => abort.abort() };
}

/** Has an agent session working in the task's chat. */
export async function runningChat(f: Fixture, task: string) {
  f.chats.open({ id: task, agent: "fake", folder: f.root });
  const count = f.adapter.sessions.length;
  const round = f.chats.sendMessage(task, { text: "start" });
  await waitUntil(() => f.adapter.sessions.length > count);
  const session = f.adapter.lastSession;
  if (session === undefined) throw new Error("no session");
  return { session, round };
}

/** A token of a bot's own session. */
export function createToken(f: Fixture, bot: string): string {
  return createSessionToken(f.store, { session: `bot:${bot}`, projects: [], bot }).token;
}

/** Waits, on the store's own facts, until a chat has this many messages, and gives their texts. */
export async function chatTexts(f: { readonly chats: Chats; readonly store: Store }, chat: string, count: number): Promise<string[]> {
  let stop: (() => void) | undefined;
  const reached = new Promise<void>((resolve) => {
    const check = (): void => {
      void f.chats.get(chat).then((found) => {
        if ((found?.messages.length ?? 0) >= count) resolve();
      });
    };
    stop = f.store.watch(check);
    check();
  });
  try {
    await reached;
  } finally {
    stop?.();
  }
  return ((await f.chats.get(chat))?.messages ?? []).map((message) => message.text);
}
