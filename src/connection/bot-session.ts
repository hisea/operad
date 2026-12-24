/**
 * The server's tools for a bot's chat: one credential for each session of the
 * chat, made when the session starts and taken away when it ends. The session
 * reaches the server through the stdio bridge (`operad mcp`), which reads the
 * credential from a file only its owner can read; the file's path is the only
 * thing on a command line. The credential is in no chat, no log and no argument.
 * Every session of a bot has the same session id, so the tasks the bot opened
 * stay its own from one session to the next.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentOperadServer } from "../agents/index.ts";
import { botOfApartChat, botOfChat } from "../bots/index.ts";
import type { Store } from "../store/index.ts";
import { createSessionToken, revokeSessionToken, verifySessionToken } from "./tokens.ts";
import { BOT_TOOL_NAMES, REVIEW_TOOL_NAMES, SETTINGS_TOOL_NAMES } from "./tool-names.ts";

/** What a bot's session id starts with; no chat or project id has the colon. */
export const BOT_SESSION_PREFIX = "bot:";

/**
 * The id under which a bot opens tasks and is told of them: `bot:<bot>` in the
 * bot's own chat, and `bot:<bot>.<rest>` in a chat the bot has beside it (one
 * per Telegram topic), so each chat is told of the tasks it opened.
 */
export function botSessionId(bot: string, chat?: string): string {
  if (chat === undefined || chat === `bot-${bot}` || botOfChat(chat) !== bot) return `${BOT_SESSION_PREFIX}${bot}`;
  return `${BOT_SESSION_PREFIX}${chat.slice("bot-".length)}`;
}

/** The bot a session id names, or undefined for any other session. */
export function botOfSession(session: string): string | undefined {
  if (!session.startsWith(BOT_SESSION_PREFIX)) return undefined;
  const bot = session.slice(BOT_SESSION_PREFIX.length).split(".", 1)[0] ?? "";
  return bot.length === 0 ? undefined : bot;
}

/** The chat a bot's session belongs to: the one that started it. */
export function chatOfBotSession(session: string): string | undefined {
  return botOfSession(session) === undefined ? undefined : `bot-${session.slice(BOT_SESSION_PREFIX.length)}`;
}

/**
 * The chat a bot-owned task or tool answers in: the chat that opened it
 * (`{type: "chat"}`), the chat of the session that opened it, or else the bot's
 * own chat.
 */
export function chatOfOpener(opener: { readonly type: string; readonly id: string } | undefined, bot: string): string {
  if (opener?.type === "chat") return opener.id;
  if (opener?.type === "session") return chatOfBotSession(opener.id) ?? `bot-${bot}`;
  return `bot-${bot}`;
}

/** The session of a bot that a task's opener names: its own session, or the session of the bot's chat that opened it. */
export function sessionOfOpener(opener: { readonly type: string; readonly id: string }, bot: string): string | undefined {
  if (opener.type === "session") return botOfSession(opener.id) === bot ? opener.id : undefined;
  if (opener.type === "chat" && botOfChat(opener.id) === bot) return botSessionId(bot, opener.id);
  return undefined;
}

/** The chat a stored task answers in; the bot's own chat when the task is not found. */
export function chatOfStoredTask(store: Store, task: string, bot: string): string {
  const data = store.get("task", task)?.data;
  const type = data?.["openerType"];
  const id = data?.["openerId"];
  return typeof type === "string" && typeof id === "string" ? chatOfOpener({ type, id }, bot) : `bot-${bot}`;
}

/** The program of `operad`, which holds the bridge. */
const OPERAD_PROGRAM = join(import.meta.dir, "..", "..", "bin", "operad.ts");

export interface BotToolsOptions {
  readonly store: Store;
  /** The server's MCP endpoint, known once it listens; undefined before. */
  readonly url: () => string | undefined;
  /** The folder the credential files are kept in: only the server writes there. */
  readonly directory: string;
  /** The bridge's command; defaults to this program's runtime running `operad mcp`. */
  readonly bridge?: { readonly command: string; readonly args: readonly string[] } | undefined;
  readonly clock?: (() => number) | undefined;
}

/** The server for one session of a bot's chat, and how to end its credential; undefined while the server does not listen. */
export function issueBotTools(
  options: BotToolsOptions,
  bot: string,
  chat?: string,
): { readonly operad: AgentOperadServer; readonly end: () => void } | undefined {
  const url = options.url();
  if (url === undefined) return undefined;
  // The session of a review or of Dreaming is its own: it reads and proposes, and never writes memory.
  const apart = chat !== undefined && botOfApartChat(chat) === bot;
  const session = apart ? chat : botSessionId(bot, chat);
  const { token } = createSessionToken(options.store, { session, projects: [], bot, ...(apart || chat === undefined || botOfChat(chat) === bot ? {} : { task: true }) }, options.clock);
  mkdirSync(options.directory, { recursive: true, mode: 0o700 });
  const file = join(options.directory, `${randomUUID()}.token`);
  try {
    writeFileSync(file, token, { mode: 0o600 });
  } catch (error) {
    revokeSessionToken(options.store, session);
    throw error;
  }
  const bridge = options.bridge ?? { command: process.execPath, args: [OPERAD_PROGRAM] };
  const ownChat = chat === undefined || botOfChat(chat) === bot;
  const tools = apart
    ? REVIEW_TOOL_NAMES
    : ownChat
      ? BOT_TOOL_NAMES
      : BOT_TOOL_NAMES.filter((name) => name !== "doctor" && !SETTINGS_TOOL_NAMES.includes(name));
  return {
    operad: {
      command: bridge.command,
      args: [...bridge.args, "mcp", "--url", url, "--token-file", file],
      tools,
    },
    // Only this session's own token: a newer session of the bot has its own.
    end: () => {
      rmSync(file, { force: true });
      if (verifySessionToken(options.store, token)?.session === session) revokeSessionToken(options.store, session);
    },
  };
}

/** Takes away every credential an earlier server left: its tokens and its files. */
export function clearBotCredentials(directory: string): void {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) rmSync(join(directory, name), { force: true });
}
