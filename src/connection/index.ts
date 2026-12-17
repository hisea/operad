/** The connection module: the apps' HTTP resources, MCP over HTTP, their tokens and the stdio bridge. */

export * from "./tokens.ts";
export * from "./link.ts";
export * from "./server.ts";
export * from "./bridge.ts";
export { CHANNEL_CAPABILITY, CHANNEL_METHOD, type ChannelNotification } from "./events.ts";
export { TOOLS, type ServedProject } from "./tools.ts";
export { API, API_PATH, type ApiDescription } from "./api.ts";
export { BOT_CHAT_PREFIX, PROJECT_CHAT_PREFIX, botChatId, projectChatId, type ResourcesOptions } from "./resources.ts";
export * from "./tailnet/index.ts";
export * from "./telegram/index.ts";
export {
  KEPT_CHARACTERS,
  REMOTE_REFUSAL,
  Terminals,
  isLocalRequest,
  loginShell,
  type StartProcess,
  type TerminalEvent,
  type TerminalInfo,
  type TerminalProcess,
  type TerminalsOptions,
} from "./terminals.ts";
