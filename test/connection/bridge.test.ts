import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeTarget } from "../../src/connection/cli.ts";
import { runBridge } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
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
