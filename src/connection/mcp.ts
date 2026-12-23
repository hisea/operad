/** The MCP protocol: one JSON-RPC message in, at most one response out. */

import { isRecord, messageOf } from "../platform/support.ts";
import { InvalidToolArguments, validateArguments } from "./arguments.ts";
import { CHANNEL_CAPABILITY, CHANNEL_INSTRUCTIONS } from "./events.ts";
import { isTaskAgentSession, toolsOffered } from "./offered.ts";
import { isRefusal, type ToolContext } from "./tools.ts";

export const PROTOCOL_VERSION = "2025-06-18";

/** What a bot's session is told: its tasks' events come as messages, not channel blocks. */
export const BOT_INSTRUCTIONS =
  "These tools open and follow tasks in the person's projects. You are recorded as the opener of a task you open. You can search your own past chats and notes, and propose changes to your memory and skills: the person decides, and you are told what they answered. When the person clearly tells you in this chat to remember something, or to change or drop a memory, write it yourself with write_memory. What happens to it later (a question, a report, that it is done) arrives as a message in this chat; read the task with the tools for more.";

export const INSTRUCTIONS = `These tools lead the tasks of your projects. Propose tasks and open them when the person agrees.\n\n${CHANNEL_INSTRUCTIONS}`;

export const RPC_ERRORS = {
  parse: -32700,
  request: -32600,
  method: -32601,
  params: -32602,
  internal: -32603,
} as const;

export type RpcId = string | number;

export type RpcResponse =
  | { readonly jsonrpc: "2.0"; readonly id: RpcId; readonly result: unknown }
  | {
      readonly jsonrpc: "2.0";
      readonly id: RpcId | null;
      readonly error: { readonly code: number; readonly message: string };
    };

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export function rpcFailure(id: RpcId | null, code: number, message: string): RpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function isTaskAgent(context: ToolContext): boolean {
  if (context.grant.bot !== undefined) return false;
  const session = context.grant.session;
  if (isTaskAgentSession(session)) return true;
  if (context.tasks?.get(session) !== undefined) return true;
  return context.served.some((project) => project.projects.tasks.get(session) !== undefined);
}

async function callTool(sent: unknown, context: ToolContext): Promise<unknown> {
  // The one place a session's words enter operad through its tools: everything of the call, the names of keys
  // and the tool's name too, is masked with the one set before it is checked or run, so that no refusal,
  // log line or tool repeats a value. A tool added later is covered.
  const params = context.mask === undefined ? sent : context.mask.walk(sent);
  if (!isRecord(params) || typeof params.name !== "string") {
    throw new RpcError(RPC_ERRORS.params, "tools/call needs a tool name");
  }
  const name = params.name;
  const tool = toolsOffered(context.grant, isTaskAgent(context)).find((item) => item.name === name);
  if (tool === undefined) throw new RpcError(RPC_ERRORS.params, `unknown tool "${name}"`);
  let args: Record<string, unknown>;
  try {
    args = validateArguments(tool.inputSchema, params.arguments ?? {});
  } catch (error) {
    if (error instanceof InvalidToolArguments) throw new RpcError(RPC_ERRORS.params, error.message);
    throw error;
  }
  try {
    const result = await tool.run(args, context);
    return {
      content: [{ type: "text", text: JSON.stringify(result, undefined, 2) }],
      structuredContent: result,
    };
  } catch (error) {
    if (!isRefusal(error)) throw error;
    return { content: [{ type: "text", text: error.message }], isError: true };
  }
}

async function dispatch(method: string, params: unknown, context: ToolContext): Promise<unknown> {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: true }, experimental: { [CHANNEL_CAPABILITY]: {} } },
        serverInfo: { name: "operad", version: "0.1.0" },
        instructions: context.grant.bot === undefined ? INSTRUCTIONS : BOT_INSTRUCTIONS,
      };
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: toolsOffered(context.grant, isTaskAgent(context)).map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      };
    case "tools/call":
      return callTool(params, context);
    default:
      throw new RpcError(RPC_ERRORS.method, `no method "${context.mask?.text(method) ?? method}"`);
  }
}

/** Answers one message; undefined for a notification or a response. */
export async function answerMessage(
  message: unknown,
  context: ToolContext,
): Promise<RpcResponse | undefined> {
  if (!isRecord(message) || message.jsonrpc !== "2.0") {
    return rpcFailure(null, RPC_ERRORS.request, "the message is not a JSON-RPC 2.0 request");
  }
  const { id, method } = message;
  if (typeof method !== "string") return undefined;
  if (id === undefined) return undefined;
  if (typeof id !== "string" && typeof id !== "number") {
    return rpcFailure(null, RPC_ERRORS.request, "the request id must be a string or a number");
  }
  try {
    return { jsonrpc: "2.0", id, result: await dispatch(method, message.params, context) };
  } catch (error) {
    if (error instanceof RpcError) return rpcFailure(id, error.code, error.message);
    context.log(`mcp ${method} failed: ${messageOf(error)}`);
    return rpcFailure(id, RPC_ERRORS.internal, "the request failed");
  }
}
