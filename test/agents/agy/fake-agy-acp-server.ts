/**
 * A stand-in for `agy`, over `acp/fake-acp.ts`.
 *
 * Environment beyond the shared one: `FAKE_AGY_TEXT`, `FAKE_AGY_COMMAND`,
 * `FAKE_AGY_TOOL`, `FAKE_AGY_PATH_KEY`, `FAKE_AGY_MCP_SERVER`,
 * `FAKE_AGY_MCP_TOOL`, `FAKE_AGY_AGENT` (see `commandsUpdate`).
 *
 * Modes of its own: `done`, `permission`, `edit-permission`, `path-permission`,
 * `mcp-permission`, `unknown-tool`, `chunks`, `silent-then-text`, `silent` and
 * `silent-cancel-end-turn` (with `cancel`'s wait, then `end_turn`).
 */

import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { serveAcp, type Json, type Turn } from "../acp/fake-acp.ts";

const argv = process.argv.slice(2);

function after(name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

/** A file of the Gemini directory agy was given, or null when it has none. */
function written(path: string): string | null {
  try {
    return geminiDir === undefined ? null : readFileSync(`${geminiDir}/${path}`, "utf8");
  } catch {
    return null;
  }
}

const geminiDir = after("--gemini-dir");
const agent = after("--agent");
// Without the agent's file the real agy falls back to its default agent.
const agentFile = agent === undefined ? null : written(`config/agents/${agent}.md`);
const settings = written("antigravity-cli/settings.json");
const record = process.env.FAKE_AGY_RECORD;
if (record !== undefined) {
  const start = {
    type: "start",
    argv,
    cwd: process.cwd(),
    geminiDir: geminiDir ?? null,
    permissions: settings === null ? null : (JSON.parse(settings) as Json)["permissions"],
    agent: agent ?? null,
    agentFile,
    configAgents: geminiDir === undefined || !existsSync(`${geminiDir}/config/agents`) ? null : readdirSync(`${geminiDir}/config/agents`).sort(),
  };
  appendFileSync(record, `${JSON.stringify(start)}\n`);
}

/**
 * The commands the session offers, as the real agy lists them after
 * `session/new`: a found agent's marker skill among them. `FAKE_AGY_AGENT`:
 * `fallback` offers the default agent's commands, and `early` sends the list
 * before the answer to `session/new`.
 */
function commandsUpdate(update: (value: Json) => void): void {
  const found = agentFile !== null && process.env.FAKE_AGY_AGENT !== "fallback";
  update({
    sessionUpdate: "available_commands_update",
    availableCommands: [
      { name: "plan", description: "Plan carefully before executing a task." },
      ...(found && agent !== undefined ? [{ name: `${agent}-marker`, description: "marker" }] : []),
      ...(found ? [] : [{ name: "schedule", description: "Run an instruction on a schedule." }]),
    ],
  });
}

const CONFIG_OPTIONS = [
  {
    id: "model",
    name: "Model",
    currentValue: "gemini-4-neon",
    options: [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    ],
  },
  {
    id: "thought_level",
    name: "Thinking Level",
    currentValue: "high",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Extra" },
    ],
  },
  { id: "mode", name: "Mode", currentValue: "default", options: [{ value: "default", name: "Default" }] },
];

/** The permission a mode asks for, if it asks for one. */
function asked(mode: string): Json | undefined {
  const given = process.env.FAKE_AGY_COMMAND;
  if (mode === "permission") {
    const command = given ?? "make test";
    return { toolCallId: "c1", name: "run_command", kind: "execute", title: command, rawInput: { CommandLine: command, WaitMsBeforeAsync: 5000 } };
  }
  if (mode === "edit-permission") {
    const path = given ?? "/w/file.txt";
    return { toolCallId: "e1", name: "write_file", kind: "edit", title: path, rawInput: { Path: path, Content: "hi", Overwrite: true } };
  }
  if (mode === "path-permission") {
    const path = given ?? "/w/notes.txt";
    // Each of Antigravity's own tools names its path under its own key.
    const key = process.env.FAKE_AGY_PATH_KEY ?? "Path";
    return { toolCallId: "p1", name: process.env.FAKE_AGY_TOOL ?? "view_file", kind: "read", title: path, rawInput: { [key]: path } };
  }
  if (mode === "unknown-tool") return { toolCallId: "u1", kind: "other", title: "mystery", rawInput: {} };
  if (mode === "mcp-permission") {
    const server = process.env.FAKE_AGY_MCP_SERVER ?? "notes";
    const tool = process.env.FAKE_AGY_MCP_TOOL ?? "echo";
    const rawInput = { ServerName: server, ToolName: tool, Arguments: { text: "hello" } };
    return { toolCallId: "mcp-1", name: "call_mcp_tool", kind: "execute", title: `MCP Tool ${tool}`, rawInput };
  }
  return undefined;
}

let turns = 0;
/** What agy 1.6.0 sends after a run of tool calls: its words only in chunks that carry a `messageId`. */
const CHUNKS = ["The file holds hi.", "\n\n```findings\n[]\n```"];

async function prompted(turn: Turn): Promise<void> {
  turns += 1;
  if (turn.mode === "silent-cancel-end-turn") {
    const stop = turn.cancelled();
    const marker = process.env.FAKE_AGY_MARKER;
    if (marker !== undefined) writeFileSync(marker, String(process.pid));
    // Answers `end_turn` only once the client has asked it to stop.
    await stop;
    turn.finish("end_turn");
    return;
  }
  turn.update({ sessionUpdate: "session_info_update", title: "A fake Antigravity turn" });
  turn.update({ sessionUpdate: "usage_update", used: 4, size: 1048576 });
  turn.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking about it" } });
  const call = asked(turn.mode);
  if (call !== undefined) await turn.permission(call);
  if (turn.mode === "chunks") {
    for (const text of CHUNKS) {
      turn.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text }, messageId: "fake-message-1" });
    }
  } else if (turn.mode !== "silent" && !(turn.mode === "silent-then-text" && turns === 1)) {
    turn.say(process.env.FAKE_AGY_TEXT ?? "agy says hello");
  }
  turn.update({ sessionUpdate: "usage_update", used: 18, size: 1048576 });
  turn.finish("end_turn");
}

serveAcp({
  prefix: "FAKE_AGY",
  session: "fake-agy-session",
  initialized: {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: true, audio: true, embeddedContext: true },
      mcpCapabilities: { http: true },
      _meta: { antigravity: { tier: true, systemPrompt: { append: true }, autoReview: true, turnUsage: true } },
    },
    agentInfo: { name: "Antigravity ACP Server", version: "1.5.30" },
  },
  created: {
    models: { availableModels: [{ modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }] },
    modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
    configOptions: CONFIG_OPTIONS,
  },
  loaded: {},
  configured: {},
  allow: "allow",
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "deny", name: "Deny", kind: "reject_once" },
  ],
  finished: (_sessionId, stopReason) => ({
    stopReason,
    usage: { inputTokens: 11, outputTokens: 7, cachedReadTokens: 3, cachedWriteTokens: 0, thoughtTokens: 2, totalTokens: 23 },
  }),
  asking: (call) => [
    { sessionUpdate: "tool_call", ...call, status: "in_progress" },
    { sessionUpdate: "tool_call_update", ...call, status: "pending" },
  ],
  answered: (call, allowed) => ({
    sessionUpdate: "tool_call_update",
    toolCallId: call["toolCallId"],
    name: call["name"],
    title: call["title"],
    status: allowed ? "completed" : "failed",
    rawOutput: allowed
      ? { output: "Command exited with code 0.\n\nCommand output:\nok", exit_code: 0 }
      : { output: "the user rejected this call" },
  }),
  read: [
    { sessionUpdate: "tool_call", toolCallId: "r1", name: "read_file", kind: "read", title: "read a file", rawInput: { Path: "/w/notes.txt" } },
    { sessionUpdate: "tool_call_update", toolCallId: "r1", name: "read_file", status: "completed", rawOutput: "ok" },
  ],
  afterNew: (update, before) => {
    if (before === (process.env.FAKE_AGY_AGENT === "early")) commandsUpdate(update);
  },
  prompted,
});
