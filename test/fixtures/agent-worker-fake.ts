/** A fake worker child speaking the adapter child protocol, for process tests. */

import { writeFileSync } from "node:fs";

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
        break;
      }
    }
    result();
    process.exit(0);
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
  case "crash":
    process.stderr.write("first stderr line\nsecond stderr line\n");
    process.exit(1);
    break;
  default:
    process.exit(2);
}
