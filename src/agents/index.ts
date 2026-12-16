/**
 * The agents module: one adapter per agent, the access profile, limits and
 * settings. Modules call these functions directly; there is no registry.
 */

export * from "./access/index.ts";
export * from "./adapter.ts";
export * from "./fake.ts";
export * from "./limits.ts";
export * from "./settings.ts";
export { ClaudeAdapter, createClaudeAdapter } from "./claude/index.ts";
export type { ClaudeAdapterOptions } from "./claude/index.ts";
export { PiAdapter, createPiAdapter } from "./pi/index.ts";
export type { PiAdapterOptions } from "./pi/index.ts";
