/** A fake worker child speaking the adapter child protocol, for process tests. */

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mode = process.argv[2] ?? "done";
const marker = process.argv[3];
const decoder = new TextDecoder();
const reader = Bun.stdin.stream()[Symbol.asyncIterator]();
let buffer = "";

async function nextLine(): Promise<string | undefined> {
  for (;;) {
    const newline = buffer.indexOf("\n");
    if (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim().length > 0) return line;
      continue;
    }
    const next = await reader.next();
    if (next.done === true) {
      const rest = buffer;
      buffer = "";
      return rest.trim().length > 0 ? rest : undefined;
    }
    buffer += decoder.decode(next.value, { stream: true });
  }
}

function line(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

const inputLine = await nextLine();
const input = JSON.parse(inputLine ?? "{}") as Record<string, unknown>;

function result(extra: Record<string, unknown> = {}): void {
  line({
    type: "result",
    result: "done",
    sessionId: "child-session",
    usage: { input: 2, output: 3, cache_read: 4, cache_write: 5 },
    cost: { micros: 99 },
    finalMessage: "child text",
    context: { used: 10, window: 1000 },
    model: "child-model",
    ...extra,
  });
}

switch (mode) {
  case "env": {
    // The values this child got for the names its MCP servers ask for.
    const servers = input["mcpServers"] as { readonly envVars?: readonly string[] }[];
    const got = servers.flatMap((server) => server.envVars ?? []).map((name) => [name, process.env[name] ?? null]);
    result({ finalMessage: JSON.stringify(Object.fromEntries(got)) });
    process.exit(0);
    break;
  }
  case "done":
    line({ type: "session", sessionId: "child-session" });
    line({ type: "retry_start", attempt: 1, maxAttempts: 3, delayMs: 200, reason: "overloaded" });
    line({ type: "retry_end", success: true });
    line({ type: "rate_limit", status: "rejected", rateLimitType: "five_hour", resetsAt: 1790000000 });
    line({ type: "text_delta", text: "child text" });
    line({
      type: "message_end",
      role: "assistant",
      text: "child text",
      stopReason: "stop",
      usage: { input: 2, output: 3, cache_read: 4, cache_write: 5 },
      cost: null,
    });
    result();
    process.exit(0);
    break;
  case "error-meta":
    line({ type: "session", sessionId: "child-session" });
    result({
      result: "failed",
      message: "usage limit reached",
      signInCommand: "claude auth login",
      modelError: {
        kind: "usage_limit",
        message: "usage limit reached",
        rateLimitType: "five_hour",
        resetsAt: 1790000000,
        retry_after_secs: 42,
        reported_at: 1789999958,
      },
    });
    process.exit(1);
    break;
  case "message": {
    line({ type: "session", sessionId: "child-session" });
    for (;;) {
      const received = await nextLine();
      if (received === undefined) break;
      const parsed = JSON.parse(received) as Record<string, unknown>;
      if (parsed["type"] === "message" && marker !== undefined) {
        writeFileSync(marker, String(parsed["text"] ?? ""));
        line({ type: "message_ack", id: parsed["id"], taken: true });
        break;
      }
    }
    result();
    process.exit(0);
    break;
  }
  case "message-killed": {
    line({ type: "session", sessionId: "child-session" });
    await nextLine();
    if (marker !== undefined) writeFileSync(marker, String(process.pid));
    setInterval(() => undefined, 1000);
    await new Promise<void>(() => undefined);
    break;
  }
  case "grant": {
    line({ type: "session", sessionId: "child-session" });
    line({ type: "grant_use", id: 1, waitId: "w1" });
    const ack = await nextLine();
    if (marker !== undefined) writeFileSync(marker, ack ?? "");
    if ((input["prompt"] as string | undefined) === "ask") {
      line({
        type: "ask_call",
        id: 2,
        kind: "command",
        value: "echo hi",
        shown: "echo hi",
        session: "child-session",
      });
      const ask = await nextLine();
      if (marker !== undefined) writeFileSync(`${marker}.ask`, ask ?? "");
    }
    result();
    process.exit(0);
    break;
  }
  case "hang":
    if (marker !== undefined) writeFileSync(marker, String(process.pid));
    line({ type: "session", sessionId: "hang-session" });
    process.on("SIGTERM", () => undefined);
    process.on("SIGINT", () => undefined);
    setInterval(() => undefined, 1000);
    await new Promise<void>(() => undefined);
    break;
  case "inspect":
    if (marker !== undefined) {
      writeFileSync(
        marker,
        JSON.stringify({
          cwd: process.cwd(),
          home: input["home"] ?? null,
          dotenv: process.env["OPERAD_TEST_DOTENV"] ?? null,
          inherited: process.env["OPERAD_TEST_INHERITED"] ?? null,
          profile: process.env["OPERAD_TEST_PROFILE"] ?? null,
        }),
      );
    }
    result();
    process.exit(0);
    break;
  case "cleanup":
    // The handler is in place before the test is told it may stop the child.
    process.on("SIGTERM", () => {
      if (marker !== undefined) writeFileSync(marker, "cleaned");
      line({ type: "result", result: "cancelled", sessionId: "clean-session", usage: {}, cost: null, finalMessage: null });
      process.exit(0);
    });
    line({ type: "session", sessionId: "clean-session" });
    if (marker !== undefined) writeFileSync(`${marker}.started`, String(process.pid));
    setInterval(() => undefined, 1000);
    await new Promise<void>(() => undefined);
    break;
  case "claude-session-hang":
    line({
      type: "session",
      claudeVersion: "2.1.319",
      apiKeySource: "none",
      model: "fake",
      sessionId: "claude-session",
    });
    line({
      type: "message_end",
      role: "assistant",
      stopReason: "end_turn",
      usage: { input: 7, output: 8, cache_read: 9, cache_write: 10 },
      cost: null,
    });
    process.on("SIGTERM", () => undefined);
    process.on("SIGINT", () => undefined);
    setInterval(() => undefined, 1000);
    await new Promise<void>(() => undefined);
    break;
  case "hang-tree": {
    // Ignore the stop signal before the pid file exists. The test stops as
    // soon as that file appears; a signal before this handler kills the worker
    // and the detached child is reparented to init.
    process.on("SIGTERM", () => undefined);
    process.on("SIGINT", () => undefined);
    const { spawn } = await import("node:child_process");
    const treeMarker = marker ?? join(tmpdir(), "operad-tree-child");
    const child = spawn("/bin/sh", ["-c", `echo $$ > ${treeMarker}; sleep 5`], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    if (marker !== undefined) writeFileSync(`${marker}.parent`, String(process.pid));
    line({ type: "session", sessionId: "tree-session" });
    setInterval(() => undefined, 1000);
    await new Promise<void>(() => undefined);
    break;
  }
  case "ask-stream":
    line({ type: "session", sessionId: "ask-session" });
    line({
      type: "ask_call",
      id: 1,
      kind: "command",
      value: "echo hi",
      shown: "echo hi",
      session: "ask-session",
    });
    line({ type: "text_delta", text: "while waiting" });
    {
      const ack = await nextLine();
      if (marker !== undefined) writeFileSync(marker, ack ?? "");
    }
    result();
    process.exit(0);
    break;
  case "win-cleanup":
    if (marker !== undefined) writeFileSync(`${marker}.started`, String(process.pid));
    line({ type: "session", sessionId: "win-session" });
    {
      const stop = await nextLine();
      const parsed = stop === undefined ? {} : (JSON.parse(stop) as Record<string, unknown>);
      if (parsed["type"] === "stop" && marker !== undefined) writeFileSync(marker, "cleaned");
    }
    line({ type: "result", result: "cancelled", sessionId: "win-session", usage: {}, cost: null, finalMessage: null });
    process.exit(0);
    break;
  case "win-ignore":
    if (marker !== undefined) writeFileSync(marker, String(process.pid));
    line({ type: "session", sessionId: "win-session" });
    setInterval(() => undefined, 1000);
    await new Promise<void>(() => undefined);
    break;
  case "crash":
    process.stderr.write("first stderr line\nsecond stderr line\n");
    process.exit(1);
    break;
  default:
    process.exit(2);
}
