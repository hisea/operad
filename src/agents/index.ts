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
export { agentProgramFound, createModelCatalog, NO_MODEL_CATALOG, type ModelAnswer, type ModelCatalog, type ModelCatalogOptions } from "./models.ts";
export * from "./session-place.ts";
export * from "./settings.ts";
export * from "./usage/index.ts";
export { ClaudeAdapter, createClaudeAdapter } from "./claude/index.ts";
export type { ClaudeAdapterOptions } from "./claude/index.ts";
export { PiAdapter, createPiAdapter } from "./pi/index.ts";
export type { PiAdapterOptions } from "./pi/index.ts";
export { CodexAdapter, createCodexAdapter } from "./codex/index.ts";
export type { CodexAdapterOptions } from "./codex/index.ts";
export { GrokAdapter, createGrokAdapter } from "./grok/index.ts";
export type { GrokAdapterOptions } from "./grok/index.ts";
export { AgyAdapter, createAgyAdapter } from "./agy/index.ts";
export type { AgyAdapterOptions } from "./agy/index.ts";
export { RadianAdapter, createRadianAdapter } from "./radian/index.ts";
export type { RadianAdapterOptions } from "./radian/index.ts";
