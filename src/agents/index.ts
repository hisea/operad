/**
 * The agents module: one adapter per agent, the access profile, limits and
 * settings. Modules call these functions directly; there is no registry.
 */

export * from "./access/index.ts";
export * from "./adapter.ts";
export { agentCapabilities, agentGoesOn, type AgentCapabilities } from "./capabilities.ts";
export * from "./fake.ts";
export * from "./failures.ts";
export * from "./limits.ts";
export { AGENT_PROGRAMS, agentSearchPath, findAgentProgram, type FindAgentProgramOptions } from "./programs.ts";
export { AGENT_STATUS_REFRESH_MS, AGENT_STATUS_TIMEOUT_MS, createAgentStatusService, defaultAgentUse, nextDefaultAgent, piLoginProvider, type DefaultAgentUse, type AgentState, type AgentStatus, type AgentStatusOptions, type AgentStatusService, type GitStatus } from "./status.ts";
export { agentProgramFound, catalogModelName,
  readOnce, createModelCatalog, modelDisplayNameOf, modelOptionOf, NO_MODEL_CATALOG, type ModelAnswer, type ModelCatalog, type ModelCatalogOptions } from "./models.ts";
export { MODEL_DISPLAY_NAME_MAX, modelDisplayName, modelOption, modelValues, uniqueModels, type ModelOption } from "./model-ask.ts";
export * from "./session-place.ts";
export * from "./settings.ts";
export * from "./usage/index.ts";
export { ClaudeAdapter } from "./claude/index.ts";
export type { ClaudeAdapterOptions } from "./claude/index.ts";
export { PiAdapter } from "./pi/index.ts";
export type { PiAdapterOptions } from "./pi/index.ts";
export { CodexAdapter } from "./codex/index.ts";
export type { CodexAdapterOptions } from "./codex/index.ts";
export { GrokAdapter } from "./grok/index.ts";
export type { GrokAdapterOptions } from "./grok/index.ts";
export { AgyAdapter } from "./agy/index.ts";
export type { AgyAdapterOptions } from "./agy/index.ts";
export { RadianAdapter } from "./radian/index.ts";
export type { RadianAdapterOptions } from "./radian/index.ts";
