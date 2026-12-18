import { afterAll, describe, expect, test } from "bun:test";
import { getEventListeners } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeTarget } from "../../src/cli/mcp.ts";
import { startMcpServer, TOOLS, runBridge } from "../../src/index.ts";
import type { ToolDefinition } from "../../src/connection/tools.ts";
import { isRecord } from "../../src/platform/support.ts";
import { cleanupTempRoots, manualClock } from "../support.ts";
import { fixture, listen, open } from "./support.ts";

afterAll(cleanupTempRoots);

/** Input the test writes to, and output it reads line by line. */
function pipes() {
  const input = new TransformStream<string, string>();
  const writer = input.writable.getWriter();
  const written: string[] = [];
  const errors: string[] = [];
  const waiting: (() => void)[] = [];
  let read = 0;
  return {
    input: input.readable,
    send: (message: unknown) => writer.write(`${JSON.stringify(message)}\n`),
    end: () => writer.close(),
    write(line: string): void {
      written.push(line);
      waiting.shift()?.();
    },
    error: (line: string) => void errors.push(line),
    async next(): Promise<Record<string, unknown>> {
      while (written.length <= read) await new Promise<void>((resolve) => waiting.push(resolve));
      const line = written[read] ?? "";
      read += 1;
      return JSON.parse(line) as Record<string, unknown>;
    },
    written,
    errors,
  };
}

function toolNames(message: Record<string, unknown>): string[] {
  if (!isRecord(message.result) || !Array.isArray(message.result.tools)) return [];
  return message.result.tools.flatMap((tool) =>
    isRecord(tool) && typeof tool.name === "string" ? [tool.name] : [],
  );
}

function portOf(url: string): number {
  return Number(new URL(url).port);
}

/** Runs the bridge while recording the stop signal it creates at its start. */
function captureStop(run: () => Promise<void>): { readonly done: Promise<void>; readonly signal: AbortSignal } {
  const Original = globalThis.AbortController;
  let signal: AbortSignal | undefined;
  class CapturingController extends Original {
    constructor() {
      super();
      signal ??= this.signal;
    }
  }
  globalThis.AbortController = CapturingController;
  let done: Promise<void>;
  try {
    done = run();
  } finally {
    globalThis.AbortController = Original;
  }
  if (signal === undefined) throw new Error("the bridge created no stop signal");
  return { done, signal };
}

async function endBridge(io: ReturnType<typeof pipes>, done: Promise<void>): Promise<void> {
  try {
    await io.end();
  } catch {
    // The stream was already ended by the test.
  }
  await done;
}

function fakeServer(initial: readonly string[]) {
  let tools = [...initial];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let opened: (() => void) | undefined;
  const streamOpened = new Promise<void>((resolve) => {
    opened = resolve;
  });
  let listRequests = 0;
  let stallNextList = false;
  let stalled: (() => void) | undefined;
  const stalledList = new Promise<void>((resolve) => {
    stalled = resolve;
  });
  let releaseStall: () => void = () => undefined;
  const stallGate = new Promise<void>((resolve) => {
    releaseStall = resolve;
  });
  const waiters: (() => boolean)[] = [];
  const check = (): void => {
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (waiter !== undefined && waiter()) waiters.splice(index, 1);
    }
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.headers.get("authorization") !== "Bearer test-token") {
        return new Response("unauthorized", { status: 401 });
      }
      if (request.method === "GET") {
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            controller.enqueue(encoder.encode(": open\n\n"));
            opened?.();
          },
          cancel() {
            stream = undefined;
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }
      if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
      const raw: unknown = await request.json();
      const message: Record<string, unknown> = isRecord(raw) ? raw : {};
      const method = typeof message.method === "string" ? message.method : "";
      if (typeof message.id !== "string" && typeof message.id !== "number") {
        return new Response(null, { status: 202 });
      }
      if (method === "tools/list") {
        listRequests += 1;
        check();
        if (stallNextList) {
          stallNextList = false;
          stalled?.();
          await stallGate;
        }
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            tools: tools.map((name) => ({
              name,
              description: `tool ${name}`,
              inputSchema: { type: "object", properties: {}, additionalProperties: false },
            })),
          },
        });
      }
      return Response.json({ jsonrpc: "2.0", id: message.id, result: { ok: true } });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/mcp`,
    async waitOpened(): Promise<void> {
      await streamOpened;
    },
    setTools(next: readonly string[]): void {
      tools = [...next];
    },
    notifyToolsChanged(): void {
      if (stream === undefined) throw new Error("no event stream");
      const message = {
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
        params: { source: "server" },
      };
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`));
    },
    stallNextListRequest(): void {
      stallNextList = true;
    },
    async waitStalledListRequest(): Promise<void> {
      await stalledList;
    },
    waitListRequests(count: number): Promise<void> {
      return new Promise((resolve) => {
        const waiter = (): boolean => {
          if (listRequests < count) return false;
          resolve();
          return true;
        };
        if (!waiter()) waiters.push(waiter);
      });
    },
    async stop(): Promise<void> {
      stream?.close();
      releaseStall();
      await server.stop(true);
    },
  };
}

function stallingServer() {
  let started: (() => void) | undefined;
  const wasStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let answer: ((response: Response) => void) | undefined;
  const neverAnswers = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      started?.();
      return neverAnswers;
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/mcp`,
    async waitStarted(): Promise<void> {
      await wasStarted;
    },
    async stop(): Promise<void> {
      answer?.(new Response(null, { status: 204 }));
      await server.stop(true);
    },
  };
}

describe("the stdio bridge", () => {
  test("forwards requests and writes the server's channel messages", async () => {
    const f = await fixture();
    const io = pipes();
    const done = runBridge({ url: f.server.url, token: f.token, ...io });
    await io.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(await io.next()).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18" } });
    await io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    await io.send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "list_tasks", arguments: {} },
    });
    expect(await io.next()).toMatchObject({ id: 2 });
    const task = await open(f, "one");
    f.alpha.tasks.close(task);
    expect(await io.next()).toMatchObject({
      method: "notifications/claude/channel",
      params: { meta: { id: task, state: "closed" } },
    });
    await io.end();
    await done;
    expect([...io.written, ...io.errors].join("\n")).not.toContain(f.token);
    await f.stop();
  });

  test("opens the event stream again when it ends", async () => {
    const f = await fixture();
    const io = pipes();
    let reconnect: () => void = () => undefined;
    let lost: () => void = () => undefined;
    const streamLost = new Promise<void>((resolve) => {
      lost = resolve;
    });
    const done = runBridge({
      url: f.server.url,
      token: f.token,
      ...io,
      wait: (signal) =>
        new Promise<void>((resolve) => {
          reconnect = resolve;
          signal.addEventListener("abort", () => resolve());
          lost();
        }),
    });
    await io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const first = await open(f, "one");
    f.alpha.tasks.close(first);
    expect(await io.next()).toMatchObject({ params: { meta: { id: first } } });
    // A newer stream of the session ends the bridge's.
    const other = await listen(f);
    await streamLost;
    reconnect();
    // The bridge's new stream has replaced the other one once that one ends.
    expect(await other.next()).toBeUndefined();
    const second = await open(f, "two");
    f.alpha.tasks.close(second);
    expect(await io.next()).toMatchObject({ params: { meta: { id: second } } });
    await io.end();
    await done;
    await f.stop();
  });

  test("asks for the tool list again after a restart and sends list_changed once when it differs", async () => {
    const f = await fixture();
    const io = pipes();
    const clock = manualClock();
    const port = portOf(f.server.url);
    const list = TOOLS as ToolDefinition[];
    const extra: ToolDefinition = {
      name: "extra_tool",
      description: "A test tool.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      run: () => ({ ok: true }),
    };
    let current = f.server;
    let added = false;
    const done = runBridge({ url: f.server.url, token: f.token, ...io, clock });
    try {
      await io.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(await io.next()).toMatchObject({ id: 1 });
      await io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      const first = await open(f, "one");
      f.alpha.tasks.close(first);
      expect(await io.next()).toMatchObject({ method: "notifications/claude/channel" });

      await current.stop();
      await clock.when(() => clock.pending > 0);
      list.push(extra);
      added = true;
      current = startMcpServer({
        store: f.store,
        chats: f.chats,
        projects: f.served,
        port,
      });
      clock.fireTimeouts();
      expect(await io.next()).toEqual({
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
      });
      await io.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const after = await io.next();
      expect(after).toMatchObject({ id: 2 });
      expect(toolNames(after)).toContain("extra_tool");
      expect(
        io.written.filter((line) => line.includes("notifications/tools/list_changed")),
      ).toHaveLength(1);
    } finally {
      await endBridge(io, done);
      if (added) {
        const at = list.indexOf(extra);
        if (at >= 0) list.splice(at, 1);
      }
      await current.stop();
      f.store.close();
    }
  });

  test("sends list_changed after a restart when only a tool description changes", async () => {
    const f = await fixture();
    const io = pipes();
    const clock = manualClock();
    const port = portOf(f.server.url);
    const list = TOOLS as ToolDefinition[];
    const at = list.findIndex((tool) => tool.name === "list_projects");
    const original = at >= 0 ? list[at] : undefined;
    if (original === undefined) throw new Error("no list_projects tool");
    let current = f.server;
    let replaced = false;
    const done = runBridge({ url: f.server.url, token: f.token, ...io, clock });
    try {
      await io.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const before = await io.next();
      expect(before).toMatchObject({ id: 1 });
      const names = toolNames(before);
      await io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      const first = await open(f, "one");
      f.alpha.tasks.close(first);
      expect(await io.next()).toMatchObject({ method: "notifications/claude/channel" });

      await current.stop();
      await clock.when(() => clock.pending > 0);
      list.splice(at, 1, { ...original, description: `${original.description} Changed.` });
      replaced = true;
      current = startMcpServer({
        store: f.store,
        chats: f.chats,
        projects: f.served,
        port,
      });
      clock.fireTimeouts();
      expect(await io.next()).toEqual({
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
      });
      await io.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const after = await io.next();
      expect(after).toMatchObject({ id: 2 });
      expect(toolNames(after)).toEqual(names);
      const tools = isRecord(after.result) && Array.isArray(after.result.tools) ? after.result.tools : [];
      const tool = tools.find((item) => isRecord(item) && item.name === "list_projects");
      expect(isRecord(tool) && String(tool.description).endsWith(" Changed.")).toBe(true);
      expect(
        io.written.filter((line) => line.includes("notifications/tools/list_changed")),
      ).toHaveLength(1);
    } finally {
      await endBridge(io, done);
      if (replaced) list.splice(at, 1, original);
      await current.stop();
      f.store.close();
    }
  });

  test("sends nothing after a restart when the tool list is the same", async () => {
    const f = await fixture();
    const io = pipes();
    const clock = manualClock();
    const port = portOf(f.server.url);
    let current = f.server;
    const done = runBridge({ url: f.server.url, token: f.token, ...io, clock });
    try {
      await io.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(await io.next()).toMatchObject({ id: 1 });
      await io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      const first = await open(f, "one");
      f.alpha.tasks.close(first);
      expect(await io.next()).toMatchObject({ method: "notifications/claude/channel" });

      await current.stop();
      await clock.when(() => clock.pending > 0);
      current = startMcpServer({
        store: f.store,
        chats: f.chats,
        projects: f.served,
        port,
      });
      clock.fireTimeouts();
      const second = await open(f, "two");
      f.alpha.tasks.close(second);
      expect(await io.next()).toMatchObject({
        method: "notifications/claude/channel",
        params: { meta: { id: second } },
      });
      expect(
        io.written.filter((line) => line.includes("notifications/tools/list_changed")),
      ).toEqual([]);
    } finally {
      await endBridge(io, done);
      await current.stop();
      f.store.close();
    }
  });

  test("asks again and tells the client when the server says its tools changed", async () => {
    const fake = fakeServer(["one", "two"]);
    const io = pipes();
    const clock = manualClock();
    const done = runBridge({ url: fake.url, token: "test-token", ...io, clock });
    try {
      await io.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(await io.next()).toMatchObject({ id: 1 });
      await io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await fake.waitOpened();

      fake.setTools(["one", "two", "three"]);
      fake.notifyToolsChanged();
      expect(await io.next()).toEqual({
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
      });
      await fake.waitListRequests(2);

      fake.notifyToolsChanged();
      await fake.waitListRequests(3);
      await io.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const after = await io.next();
      expect(after).toMatchObject({ id: 2 });
      expect(toolNames(after)).toEqual(["one", "two", "three"]);
      expect(
        io.written.filter((line) => line.includes("notifications/tools/list_changed")),
      ).toHaveLength(1);
    } finally {
      await endBridge(io, done);
      await fake.stop();
    }
  });

  test("a call whose server never answers says the server is not answering after the clock timeout", async () => {
    const stalled = stallingServer();
    const io = pipes();
    const clock = manualClock();
    const { done, signal } = captureStop(() => runBridge({ url: stalled.url, token: "test-token", ...io, clock }));
    try {
      await io.send({
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "list_projects", arguments: {} },
      });
      await stalled.waitStarted();
      await clock.when(() => clock.pending > 0);
      clock.fireTimeouts();
      expect(await io.next()).toEqual({
        jsonrpc: "2.0",
        id: 8,
        error: { code: -32603, message: "the server is not answering" },
      });
      expect(clock.pending).toBe(0);
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
    } finally {
      await stalled.stop();
      await endBridge(io, done);
    }
  });

  test("a stalled refresh times out and the next successful refresh announces the list", async () => {
    const fake = fakeServer(["one", "two"]);
    const io = pipes();
    const clock = manualClock();
    const { done, signal } = captureStop(() => runBridge({ url: fake.url, token: "test-token", ...io, clock }));
    try {
      await io.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(await io.next()).toMatchObject({ id: 1 });
      await io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await fake.waitOpened();

      fake.stallNextListRequest();
      fake.notifyToolsChanged();
      await fake.waitStalledListRequest();
      await clock.when(() => clock.pending > 0);
      clock.fireTimeouts();
      expect(clock.pending).toBe(0);

      fake.notifyToolsChanged();
      expect(await io.next()).toEqual({
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
      });
      expect(
        io.written.filter((line) => line.includes("notifications/tools/list_changed")),
      ).toHaveLength(1);
      expect(clock.pending).toBe(0);
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
    } finally {
      await endBridge(io, done);
      await fake.stop();
    }
  });

  test("a call while the server is down says it is not answering and a call after it is back succeeds", async () => {
    const f = await fixture();
    const io = pipes();
    const clock = manualClock();
    const port = portOf(f.server.url);
    let current = f.server;
    let settled = false;
    const done = runBridge({ url: f.server.url, token: f.token, ...io, clock });
    void done.then(() => {
      settled = true;
    });
    try {
      await io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      const first = await open(f, "one");
      f.alpha.tasks.close(first);
      expect(await io.next()).toMatchObject({ method: "notifications/claude/channel" });

      await current.stop();
      await clock.when(() => clock.pending > 0);
      await io.send({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "list_projects", arguments: {} },
      });
      const failure = await io.next();
      expect(failure).toEqual({
        jsonrpc: "2.0",
        id: 5,
        error: { code: -32603, message: "the server is not answering" },
      });
      expect(isRecord(failure.error) && String(failure.error.message).includes("\n")).toBe(false);
      expect(settled).toBe(false);
      expect(clock.pending).toBeGreaterThan(0);

      current = startMcpServer({
        store: f.store,
        chats: f.chats,
        projects: f.served,
        port,
      });
      clock.fireTimeouts();
      await io.send({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "list_projects", arguments: {} },
      });
      const success = await io.next();
      expect(success).toMatchObject({ id: 6 });
      expect(isRecord(success.result)).toBe(true);
    } finally {
      await endBridge(io, done);
      await current.stop();
      f.store.close();
    }
  });

  test("answers each request with an error when the token is refused", async () => {
    const f = await fixture();
    const io = pipes();
    const done = runBridge({ url: f.server.url, token: "operad_wrong", ...io });
    await io.send({ jsonrpc: "2.0", id: 7, method: "ping" });
    expect(await io.next()).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32603, message: "the token was refused" },
    });
    await io.end();
    await done;
    expect(io.errors.join("\n")).not.toContain("operad_wrong");
    await f.stop();
  });

  test("reads the token from the environment or a file, never an argument", async () => {
    const f = await fixture();
    const file = join(f.root, "token");
    writeFileSync(file, "from-file\n");
    expect(bridgeTarget(["mcp", "--url", "u"], { OPERAD_TOKEN: "from-env" })).toEqual({
      url: "u",
      token: "from-env",
    });
    expect(bridgeTarget(["mcp", "--token-file", file], { OPERAD_MCP_URL: "u" }).token).toBe("from-file");
    expect(bridgeTarget(["mcp"], { OPERAD_MCP_URL: "u", OPERAD_TOKEN_FILE: file }).token).toBe("from-file");
    expect(() => bridgeTarget(["mcp", "--url", "u", "--token", "x"], {})).toThrow("OPERAD_TOKEN");
    await f.stop();
  });
});
