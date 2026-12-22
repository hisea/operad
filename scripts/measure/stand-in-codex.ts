/**
 * A stand-in for `codex app-server` for `running.ts`: it speaks the protocol
 * over stdio, never runs Codex and never touches the network. What the prompt
 * says decides the turn: "steady stream" thinks, writes text and runs commands
 * without end, forty pieces a second; anything else commits one file and
 * ends, "steady check" names that file so the project's check runs on, and
 * "merged change" ends with an answer as long as the owner's results are.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";

const THREAD = `measure-${process.pid}`;
const TURN = "turn-1";
const STEP_MS = 25;
const SO_FAR_CHARS = 30_000;
const RESULT_CHARS = 1_800;

type Json = Record<string, unknown>;

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("codex-cli 9.9.9\n");
  process.exit(0);
}
if (args.includes("--help")) {
  process.stdout.write("Usage: codex app-server [OPTIONS] [COMMAND]\n");
  process.exit(0);
}
if (args.includes("login")) {
  process.stdout.write("Logged in using ChatGPT\n");
  process.exit(0);
}

let folder = process.cwd();

function send(value: Json): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
}

function notify(method: string, params: Json): void {
  send({ method, params: { threadId: THREAD, turnId: TURN, ...params } });
}

function turn(status: string): Json {
  return {
    id: TURN,
    rootTurnId: TURN,
    items: [],
    itemsView: "notLoaded",
    status,
    error: null,
    startedAt: null,
    completedAt: null,
    durationMs: null,
  };
}

function usage(step: number): void {
  const counts = {
    totalTokens: 1000 + step,
    inputTokens: 900 + step,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 100,
    reasoningOutputTokens: 0,
  };
  notify("thread/tokenUsage/updated", { tokenUsage: { total: counts, last: counts, modelContextWindow: 200_000 } });
}

function command(id: string, done: boolean): Json {
  return {
    type: "commandExecution",
    id,
    command: "bun test some/file.test.ts",
    cwd: folder,
    status: done ? "completed" : "inProgress",
    commandActions: [],
    aggregatedOutput: null,
    exitCode: done ? 0 : null,
    durationMs: done ? 500 : null,
  };
}

/** A long reply so far, then rounds of ten seconds: five of thinking, half as long of text and of a command's output. */
function steady(): void {
  const words = "This was written earlier in the same reply. ";
  notify("item/agentMessage/delta", { itemId: "m0", delta: words.repeat(Math.ceil(SO_FAR_CHARS / words.length)) });
  let step = 0;
  setInterval(() => {
    const round = Math.floor(step / 400);
    const at = step % 400;
    if (at < 200) {
      notify("item/reasoning/textDelta", { itemId: `r${round}`, contentIndex: 0, delta: "thinking about what this change touches " });
    } else if (at < 300) {
      notify("item/agentMessage/delta", { itemId: `m${round + 1}`, delta: "The step is written. " });
    } else {
      if (at === 300) notify("item/started", { startedAtMs: Date.now(), item: command(`c${round}`, false) });
      notify("item/commandExecution/outputDelta", { itemId: `c${round}`, delta: `ok ${step} a line of output\n` });
      if (at === 399) {
        notify("item/completed", { completedAtMs: Date.now(), item: command(`c${round}`, true) });
        usage(step);
      }
    }
    step += 1;
  }, STEP_MS);
}

function commit(file: string): void {
  writeFileSync(join(folder, file), "work\n");
  const given = [
    ["add", file],
    ["-c", "user.name=measure", "-c", "user.email=measure@example.com", "commit", "-qm", file],
  ];
  for (const words of given) {
    const done = Bun.spawnSync({ cmd: ["git", "-C", folder, ...words], stdout: "ignore", stderr: "pipe" });
    if (done.exitCode !== 0) throw new Error(`git ${words.join(" ")}: ${done.stderr.toString()}`);
  }
}

function runTurn(prompt: string): void {
  notify("turn/started", { turn: turn("inProgress") });
  if (prompt.includes("steady stream")) {
    steady();
    return;
  }
  commit(prompt.includes("steady check") ? "steady" : `quick-${process.pid}`);
  notify("item/agentMessage/delta", { itemId: "m1", delta: prompt.includes("merged change") ? "Written as asked. ".repeat(RESULT_CHARS / 18).trim() : "Written." });
  usage(1);
  notify("turn/completed", { turn: turn("completed") });
}

function handle(message: Json): void {
  const { id, method } = message;
  const params = (message["params"] ?? {}) as Json;
  switch (method) {
    case "initialize":
      send({
        id,
        result: { userAgent: "stand-in/1", codexHome: "/tmp/stand-in", platformFamily: "unix", platformOs: "macos" },
      });
      return;
    case "model/list":
      send({ id, result: { data: [], nextCursor: null } });
      return;
    case "thread/start":
    case "thread/resume":
      if (typeof params["cwd"] === "string") folder = params["cwd"];
      send({
        id,
        result: { thread: { id: params["threadId"] ?? THREAD, sessionId: THREAD, cwd: folder }, model: "stand-in" },
      });
      return;
    case "turn/start":
      send({ id, result: { turn: turn("inProgress") } });
      runTurn(JSON.stringify(params["input"] ?? ""));
      return;
    case "turn/interrupt":
      process.exit(0);
      return;
    case undefined:
    case "initialized":
      return;
    default:
      send({ id, result: {} });
  }
}

const decoder = new TextDecoder();
let buffered = "";
for await (const chunk of Bun.stdin.stream()) {
  buffered += decoder.decode(chunk, { stream: true });
  for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
    const line = buffered.slice(0, end);
    buffered = buffered.slice(end + 1);
    if (line.trim().length > 0) handle(JSON.parse(line) as Json);
  }
}
// The server closed the pipe: nothing reads the turn any more.
process.exit(0);
