/**
 * The bots module: a bot is a chat that does not end, working in the shared
 * bot folder (or one it names), with its own folder for its memory and skills
 * and the shared knowledge base (ADR 0002 D1, D12), on the store.
 */

export * from "./errors.ts";
export * from "./memory.ts";
export * from "./knowledge.ts";
export { MANUAL_PROMPT, readManual, searchManual } from "./manual.ts";
export * from "./memory-backups.ts";
export * from "./memory-write.ts";
export * from "./bots.ts";
export * from "./proposals.ts";
export * from "./review.ts";
export * from "./dreaming.ts";
export * from "./proposal-question.ts";
export * from "./settings.ts";
export * from "./mcp.ts";
export * from "./mcp-secrets.ts";
export * from "./mcp-pins.ts";
export * from "./manage.ts";
export * from "./chat.ts";
export * from "./home-files.ts";
export * from "./links.ts";
export * from "./search/index.ts";
export * from "./wiki.ts";
export * from "./wiki-find.ts";
