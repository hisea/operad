/** The connection module: the apps' HTTP resources, MCP over HTTP, their tokens and the stdio bridge. */

export * from "./tokens.ts";
export { botOfSession, botSessionId, chatOfBotSession, chatOfOpener, sessionOfOpener, chatOfStoredTask, clearBotCredentials, issueBotTools, BOT_SESSION_PREFIX, type BotToolsOptions } from "./bot-session.ts";
export { openBotFeeds, type BotFeeds, type BotFeedsOptions } from "./bot-feed.ts";
export { openBotFileGuard, type BotFileGuard } from "./bot-files.ts";
export { askToAddServer, openBotMcp, MCP_AGENTS, type AddServer, type BotMcp, type BotMcpOptions } from "./bot-mcp.ts";
export { realProbe, scrubbed, type McpProbe, type ProbeResult, type ProbeSpec } from "./mcp-probe.ts";
export { BOT_OWN_TOOLS, openProposalQuestions, type ProposalQuestions, type ProposalQuestionsOptions } from "./bot-own-tools.ts";
export * from "./link.ts";
export * from "./server.ts";
export * from "./listen.ts";
export * from "./bridge.ts";
export { CHANNEL_CAPABILITY, CHANNEL_METHOD, type ChannelNotification } from "./events.ts";
export { TOOLS, type ServedProject } from "./tools.ts";
export { API, API_PATH, type ApiDescription } from "./api.ts";
export { queueStatus, type QueueStatusOptions } from "./queues.ts";
export { todayStatus, TODAY_LIST_LIMIT, TodayError, type TodayOptions } from "./today.ts";
export { workerNodeJson, workerNodesOf } from "./worker-nodes.ts";
export { BOT_CHAT_PREFIX, botChatId, type ResourcesOptions } from "./resources.ts";
export * from "./tailnet/index.ts";
export * from "./telegram/index.ts";
export { type TopicSync } from "./topics.ts";
export {
  ENDED_KEPT_MS,
  KEPT_CHARACTERS,
  MAX_INPUT,
  MAX_TERMINALS,
  TERMINAL_BODY_BYTES,
  terminalEnv,
  type TerminalStarter,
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
export { toolsOffered } from "./offered.ts";
export { BOT_OWN_TOOL_NAMES, REVIEW_TOOL_NAMES } from "./tool-names.ts";
export {
  dreamingLine,
  DreamingRefused,
  DREAMING_WAITS_LINE,
  openBotDreaming,
  type BotDreaming,
  type BotDreamingOptions,
} from "./bot-dreaming.ts";
export {
  openBotReviews,
  reviewEndedLine,
  REVIEW_STARTED_LINE,
  type BotReviews,
  type BotReviewsOptions,
  type ReviewOutcome,
  type ReviewStart,
} from "./bot-review.ts";
export {
  ADD_CHOICE,
  ADD_QUESTION,
  DONT_ADD_CHOICE,
  KEEP_CHOICE,
  openProjectQuestions,
  PROJECT_TOOLS,
  REMOVE_CHOICE,
  REMOVE_QUESTION,
  requestWorld,
  type ProjectQuestions,
  type ProjectQuestionsOptions,
} from "./project-tools.ts";
export {
  APPLY_CHOICE,
  DECLINE_CHOICE,
  openSettingsQuestions,
  offersSettingsTools,
  SETTINGS_TOOLS,
  settingsQuestionText,
  type SettingsQuestions,
  type SettingsQuestionsOptions,
} from "./settings-tools.ts";
export { startNodeLink, CHALLENGE_TTL_MS, type NodeLink, type NodeLinkOptions, type NodeState, type ServerVersion } from "./node-link.ts";
export { createJoinCode, dropExpiredJoinCodes, JoinRefusal, listNodeKeys, loadServerKey, removeNodeKey, JOIN_CODE_TTL_MS, type NodeKey, type ServerKey } from "./node-keys.ts";
export { sourceCommit, SOURCE_ROOT } from "./node-version.ts";
export { openDesktopPublisher, readDesktopUpdatesSettings, type DesktopPublisher } from "./desktop-updates.ts";
export * from "./trigger-questions.ts";
