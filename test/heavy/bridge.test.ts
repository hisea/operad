/** The bridge as its own process across a killed and restarted real server process. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createSessionToken, openStore } from "../../src/index.ts";
import { isRecord } from "../../src/platform/support.ts";
import { writeSettings } from "../connection/support.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const BIN = join(import.meta.dir, "../../bin/operad.ts");
const SERVER = join(import.meta.dir, "../fixtures/mcp-server.ts");

function startServer(root: string, port: number, variant: string) {
  return Bun.spawn({
    cmd: [process.execPath, SERVER, root, String(port), variant],
    env: { ...process.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
}

function spawnBridge(url: string, token: string) {
  return Bun.spawn({
    cmd: [process.execPath, BIN, "mcp", "--url", url],
    env: { ...process.env, OPERAD_TOKEN: token },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
}

async function serverUrl(child: ReturnType<typeof startServer>): Promise<string> {
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.value !== undefined) text += decoder.decode(chunk.value, { stream: true });
      const at = text.indexOf("\n");
      if (at >= 0) {
        const line = text.slice(0, at).trim();
        if (line.startsWith("ready ")) return line.slice("ready ".length);
      }
      if (chunk.done) throw new Error(`the server ended before it was ready: ${text}`);
    }
  } finally {
    reader.releaseLock();
  }
}

async function* messages(stream: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.value !== undefined) buffer += decoder.decode(chunk.value, { stream: true });
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (line.length > 0) yield JSON.parse(line) as Record<string, unknown>;
      }
      if (chunk.done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

async function rpc(
  url: string,
  token: string,
  message: unknown,
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(message),
  });
  const answer: unknown = await response.json();
  if (!isRecord(answer)) throw new Error("the server answered with something other than an object");
  return answer;
}

function structured(message: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(message.result) || !isRecord(message.result.structuredContent)) {
    throw new Error("the tool returned no structured result");
  }
  return message.result.structuredContent;
}

function toolNames(message: Record<string, unknown>): string[] {
  if (!isRecord(message.result) || !Array.isArray(message.result.tools)) return [];
  return message.result.tools.flatMap((tool) =>
    isRecord(tool) && typeof tool.name === "string" ? [tool.name] : [],
  );
}

describe("the bridge across a server restart", () => {
  test("stays alive, says the server is not answering while down, and announces the new tool list once", async () => {
    const root = await tempRoot();
    const project = join(root, "p");
    mkdirSync(project, { recursive: true });
    writeSettings(project, {});
    const store = openStore({ path: join(root, "store.sqlite") });
    const { token } = createSessionToken(store, { session: "lead", projects: ["p"] });
    store.close();

    const first = startServer(root, 0, "base");
    let second: ReturnType<typeof startServer> | undefined;
    let bridge: ReturnType<typeof spawnBridge> | undefined;
    try {
      const url = await serverUrl(first);
      const opened = await rpc(url, token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "open_task", arguments: { project: "p", title: "one", text: "do one" } },
      });
      const task = String(structured(opened).task);
      await rpc(url, token, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "close_task", arguments: { task } },
      });

      bridge = spawnBridge(url, token);
      const errors = new Response(bridge.stderr).text();
      const stream = messages(bridge.stdout)[Symbol.asyncIterator]();
      const next = async (): Promise<Record<string, unknown>> => {
        const item = await stream.next();
        if (item.done) throw new Error(`the bridge ended: ${await errors}`);
        return item.value;
      };
      const send = (message: unknown): void => {
        void bridge?.stdin.write(`${JSON.stringify(message)}\n`);
      };

      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      expect(await next()).toMatchObject({ method: "notifications/claude/channel" });

      send({ jsonrpc: "2.0", id: 3, method: "tools/list" });
      const before = await next();
      expect(before).toMatchObject({ id: 3 });
      expect(toolNames(before)).toContain("open_task");
      expect(toolNames(before)).not.toContain("extra_tool");

      first.kill("SIGKILL");
      await first.exited;

      send({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "list_projects", arguments: {} },
      });
      expect(await next()).toEqual({
        jsonrpc: "2.0",
        id: 4,
        error: { code: -32603, message: "the server is not answering" },
      });
      expect(bridge.exitCode).toBeNull();

      const port = Number(new URL(url).port);
      second = startServer(root, port, "extra");
      expect(await serverUrl(second)).toBe(url);
      expect(await next()).toEqual({
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
      });

      send({ jsonrpc: "2.0", id: 5, method: "tools/list" });
      const after = await next();
      expect(after).toMatchObject({ id: 5 });
      expect(toolNames(after)).toContain("extra_tool");

      void bridge.stdin.end();
      expect(await bridge.exited).toBe(0);
      expect(await errors).not.toContain(token);
      second.kill("SIGTERM");
      expect(await second.exited).toBe(0);
    } finally {
      if (first.exitCode === null) {
        first.kill("SIGKILL");
        await first.exited;
      }
      if (second !== undefined && second.exitCode === null) {
        second.kill("SIGKILL");
        await second.exited;
      }
      if (bridge !== undefined && bridge.exitCode === null) {
        bridge.kill("SIGKILL");
        await bridge.exited;
      }
    }
  });
});
