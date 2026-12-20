/**
 * The program that looks at one MCP server: it starts the server, asks it for
 * its tools over the protocol's standard input and output, writes what it got
 * to a file and ends, taking the server with it. It is started by `mcp-probe.ts`
 * through the platform's process group, so nothing it starts outlives it. The
 * server's description comes in the environment, not on a command line, because
 * it may hold secrets.
 */

import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

interface Spec {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly out: string;
}

function readSpec(): Spec {
  const raw = process.env["OPERAD_MCP_PROBE"];
  if (raw === undefined) throw new Error("no server to look at");
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null) throw new Error("no server to look at");
  const command: unknown = Reflect.get(value, "command");
  const args: unknown = Reflect.get(value, "args");
  const env: unknown = Reflect.get(value, "env");
  const out: unknown = Reflect.get(value, "out");
  if (typeof command !== "string" || typeof out !== "string") throw new Error("no server to look at");
  return {
    command,
    args: Array.isArray(args) ? args.filter((item): item is string => typeof item === "string") : [],
    env: typeof env === "object" && env !== null ? (Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"))) : {},
    out,
  };
}

const spec = readSpec();
const own = { ...process.env };
delete own["OPERAD_MCP_PROBE"];

let finished = false;
function finish(result: unknown): void {
  if (finished) return;
  finished = true;
  writeFileSync(spec.out, JSON.stringify(result));
  child.kill();
  process.exit(0);
}

const child = spawn(spec.command, [...spec.args], { env: { ...own, ...spec.env }, stdio: ["pipe", "pipe", "pipe"] });
let lastError = "";
child.stderr.on("data", (chunk: Buffer) => {
  const lines = chunk.toString("utf8").trim().split("\n");
  lastError = lines[lines.length - 1] ?? lastError;
});
child.on("error", (error) => finish({ ok: false, reason: `it could not be started: ${error.message}` }));
child.on("exit", (code) => {
  finish({
    ok: false,
    reason: `it ended with status ${code === null ? "none" : String(code)} before it listed its tools`,
    ...(lastError.length > 0 ? { detail: lastError.slice(0, 160) } : {}),
  });
});

const waiting = new Map<number, (result: unknown) => void>();
let buffer = "";
child.stdout.on("data", (chunk: Buffer) => {
  buffer += chunk.toString("utf8");
  for (;;) {
    const end = buffer.indexOf("\n");
    if (end < 0) break;
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (line.length === 0) continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof message !== "object" || message === null) continue;
    const id: unknown = Reflect.get(message, "id");
    if (typeof id !== "number") continue;
    const answer = waiting.get(id);
    if (answer === undefined) continue;
    waiting.delete(id);
    const error: unknown = Reflect.get(message, "error");
    answer(error === undefined ? Reflect.get(message, "result") : { error: true });
  }
});

let next = 1;
function ask(method: string, params: unknown): Promise<unknown> {
  const id = next;
  next += 1;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

async function run(): Promise<void> {
  const started = await ask("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "operad", version: "1" },
  });
  if (typeof started !== "object" || started === null || Reflect.get(started, "error") === true) {
    finish({ ok: false, reason: "it did not answer the start of the protocol" });
    return;
  }
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const tools: unknown[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const listed = await ask("tools/list", cursor === undefined ? {} : { cursor });
    if (typeof listed !== "object" || listed === null || Reflect.get(listed, "error") === true) {
      finish({ ok: false, reason: "it did not list its tools" });
      return;
    }
    const some: unknown = Reflect.get(listed, "tools");
    if (Array.isArray(some)) tools.push(...some);
    const more: unknown = Reflect.get(listed, "nextCursor");
    if (typeof more !== "string" || more.length === 0) break;
    cursor = more;
  }
  finish({ ok: true, tools });
}

void run();
