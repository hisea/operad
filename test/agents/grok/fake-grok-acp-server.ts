/**
 * A stand-in for `grok`, over `acp/fake-acp.ts`.
 *
 * Environment beyond the shared one: `FAKE_GROK_PATH`, `FAKE_GROK_COMMAND`,
 * `FAKE_GROK_MCP_SERVER`, `FAKE_GROK_MCP_TOOL`, `FAKE_GROK_X_TOOL`.
 *
 * Modes of its own: `done`, `write-permission`, `command-permission`, `x-read`,
 * `edit-permission`, `mcp-permission`, `unknown-tool`, `tool-detail`,
 * `no-stop-reason` and `bad-stop-reason` (text, then a prompt answer without a
 * usable stop reason).
 */

import { appendFileSync } from "node:fs";
import { serveAcp, type Json, type Turn } from "../acp/fake-acp.ts";

const argv = process.argv.slice(2);
const record = process.env.FAKE_GROK_RECORD;
if (record !== undefined) {
  const env = { DISABLE_TELEMETRY: process.env.DISABLE_TELEMETRY ?? null };
  appendFileSync(record, `${JSON.stringify({ type: "start", argv, cwd: process.cwd(), env })}\n`);
}

/** Grok's own config options: the model, its reasoning effort and its speed. */
const CONFIG_OPTIONS = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "grok-4.7",
    options: [
      { value: "default", name: "Auto" },
      { value: "grok-4.7", name: "Grok 4.7" },
      { value: "grok-4.6", name: "Grok 4.6" },
    ],
  },
  {
    id: "reasoning_effort",
    name: "Reasoning Effort",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Extra High" },
    ],
  },
  { id: "fast", name: "Speed", type: "select", currentValue: "false", options: [{ value: "false", name: "Standard" }] },
];

/** The models Grok says it has, with the window and effort support it puts in `_meta`. */
const MODELS = [
  { modelId: "default", name: "Auto", _meta: { totalContextTokens: 256000 } },
  {
    modelId: "grok-4.7",
    name: "Grok 4.7",
    _meta: { totalContextTokens: 256000, contextWindows: [256000, 500000], supportsReasoningEffort: true },
  },
  { modelId: "grok-4.6", name: "Grok 4.6", _meta: { totalContextTokens: 256000, supportsReasoningEffort: true } },
];

/** One tool call as Grok writes it, with the tool table in `_meta`. */
function toolCall(id: string, name: string, kind: string, title: string, rawInput: Json, path?: string): Json {
  return {
    toolCallId: id,
    name,
    kind,
    title,
    rawInput,
    _meta: {
      "x.ai/tool": {
        version: 1,
        name,
        kind,
        namespace: "grok_build",
        label: title,
        read_only: kind === "read",
        ...(path === undefined ? {} : { input: { path } }),
      },
    },
  };
}

/** The permission a mode asks for, if it asks for one. */
function asked(mode: string): Json | undefined {
  if (mode === "write-permission") {
    const path = process.env.FAKE_GROK_PATH ?? "/w/file.txt";
    return toolCall("p1", "write", "write", `Write \`${path}\``, { variant: "Write", file_path: path, content: "hi\n" }, path);
  }
  if (mode === "command-permission") {
    const command = process.env.FAKE_GROK_COMMAND ?? "make test";
    return toolCall("p1", "run_terminal_command", "execute", "Execute `make test`", { variant: "Bash", command });
  }
  // Grok's built-in read-only network tools: they name no path, so the profile
  // lets them run without a person.
  if (mode === "x-read") {
    return toolCall("x1", process.env.FAKE_GROK_X_TOOL ?? "x_search", "other", "x_search", { query: "bun" });
  }
  if (mode === "edit-permission") {
    const path = process.env.FAKE_GROK_PATH ?? "/w/notes.txt";
    const input = { variant: "SearchReplace", file_path: path, old_string: "old", new_string: "new" };
    return toolCall("e1", "search_replace", "edit", `Edit \`${path}\``, input, path);
  }
  if (mode === "mcp-permission") {
    const name = `${process.env.FAKE_GROK_MCP_SERVER ?? "notes"}__${process.env.FAKE_GROK_MCP_TOOL ?? "echo"}`;
    return toolCall("m1", "use_tool", "other", name, { variant: "MCPTool", tool_name: name, tool_input: { query: "bun" } });
  }
  if (mode === "unknown-tool") return { toolCallId: "u1", kind: "other", title: "mystery", rawInput: { scratch: true } };
  return undefined;
}

/** A call that started and ended, as `tool-detail` and `text-blocks` report them. */
function called(id: string, name: string, kind: string, rawInput: Json, status: string, rawOutput: unknown): readonly Json[] {
  return [
    { sessionUpdate: "tool_call", toolCallId: id, name, kind, title: name, rawInput },
    { sessionUpdate: "tool_call_update", toolCallId: id, status, rawOutput },
  ];
}

async function prompted(turn: Turn): Promise<void> {
  turn.update({ sessionUpdate: "session_info_update", title: "A fake Grok turn" });
  turn.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking about it" } });
  const call = asked(turn.mode);
  if (call !== undefined) await turn.permission(call);
  if (turn.mode === "tool-detail") {
    for (const value of [
      ...called("r1", "read_file", "read", { target_file: "/w/notes.txt" }, "completed", "file contents that must not enter the log"),
      ...called("t1", "run_terminal_command", "execute", { command: "token=supersecret make test" }, "failed", { output: "boom\nSECRET OUTPUT" }),
    ]) {
      turn.update(value);
    }
  }
  turn.say("grok says hello");
  if (turn.mode === "no-stop-reason") turn.answer({});
  else if (turn.mode === "bad-stop-reason") turn.answer({ stopReason: 1 });
  else turn.finish("end_turn");
}

serveAcp({
  prefix: "FAKE_GROK",
  session: "fake-grok-session",
  initialized: {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      mcpCapabilities: { http: true, sse: true },
      auth: {},
    },
    authMethods: [
      { id: "cached_token", name: "cached_token", description: "Cached token" },
      { id: "grok.com", name: "Grok", description: "Sign in with Grok" },
    ],
    agentInfo: { name: "Grok Build", version: "2.0.21" },
  },
  created: {
    models: { currentModelId: "grok-4.7", availableModels: MODELS },
    modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Agent" }] },
    configOptions: CONFIG_OPTIONS,
  },
  loaded: { configOptions: CONFIG_OPTIONS },
  configured: { configOptions: CONFIG_OPTIONS },
  allow: "allow-once",
  options: [
    { optionId: "always-allow", name: "always allow", kind: "allow_always" },
    { optionId: "allow-once", name: "allow once", kind: "allow_once" },
    { optionId: "reject-once", name: "reject once", kind: "reject_once" },
  ],
  // A prompt answer as Grok writes it: the counts and the usage are in `_meta`.
  finished: (sessionId, stopReason, extra) => ({
    stopReason,
    _meta: {
      sessionId,
      totalTokens: 18,
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        totalTokens: 23,
        cachedReadTokens: 3,
        cacheCreationTokens: 0,
        reasoningTokens: 2,
      },
      ...extra,
    },
  }),
  asking: (call) => [{ sessionUpdate: "tool_call", ...call, status: "in_progress" }],
  answered: (call, allowed) => ({
    sessionUpdate: "tool_call_update",
    toolCallId: call["toolCallId"],
    status: allowed ? "completed" : "failed",
    rawOutput: { output: allowed ? "ok" : "the user rejected this call" },
  }),
  // Real Grok cancels its turn when a call is refused.
  refused: (turn, call) =>
    turn.finish("cancelled", {
      cancellationCategory: "PermissionRejected",
      cancellationContext: { tool_name: String(call["name"] ?? "tool"), reason: "User rejected the execution" },
    }),
  read: called("r1", "read_file", "read", { target_file: "/w/notes.txt" }, "completed", "ok"),
  prompted,
});
