/**
 * The MCP servers of other makers a bot's chat is given (owner, 2026-12-20).
 *
 * A person's client adds, changes and removes a server in the bot's settings:
 * that is consent. A bot can only propose one: `askToAddServer` puts the
 * question in the bot's chat, so it is in the inbox like any other, and only
 * the person's answer adds it. Before each session the servers are looked at
 * once: the first time what each tool is called, says and takes is kept, and a
 * later start that finds any of it changed keeps that server off until the
 * person agrees again, the inbox saying what changed. A server that does not
 * start does not stop the bot: the chat says so in one line.
 */

import { createHash, randomUUID } from "node:crypto";
import type { AgentMcpServer } from "../agents/index.ts";
import {
  findBot,
  mcpSecretValues,
  McpSecretsError,
  readMcpSecrets,
  readPin,
  specOf,
  toolChanges,
  toolsHash,
  writePin,
  type Bot,
  type BotMcpServer,
  type McpServerGiven,
  type ToolPin,
} from "../bots/index.ts";
import { maskStoredText, type ChatMcp, type Chats, type ServerQuestions } from "../chats/index.ts";
import { messageOf } from "../platform/support.ts";
import type { JsonObject, Store } from "../store/index.ts";
import { tellBot } from "./bot-feed.ts";
import type { McpProbe } from "./mcp-probe.ts";
import { BOT_CHAT_PREFIX } from "./resources.ts";
import { APPLY_CHOICE, DECLINE_CHOICE } from "./settings-tools.ts";

const QUESTION_TYPE = "bot-mcp-question";

/** The store type of the tasks; the owner of a task is a field of it. */
const TASK_TYPE = "task";

/** The agents that are given servers of other makers. */
export const MCP_AGENTS: readonly string[] = ["claude", "pi"];

/** The longest line of text of an outside server that is shown. */
const LONGEST_LINE = 300;

/** Text of an outside server: every secret value of the bot replaced, one line, cut short. */
function outsideText(text: string, values: readonly string[], longest: number = LONGEST_LINE): string {
  const line = maskStoredText(text, values, {}).replace(/\s+/g, " ").trim();
  return line.length > longest ? `${line.slice(0, longest - 1)}…` : line;
}

/** What a server offered, with the secrets of the bot masked out of every text. */
function maskedTools(tools: readonly ToolPin[], values: readonly string[]): ToolPin[] {
  return tools.map((tool) => ({
    name: maskStoredText(tool.name, values, {}),
    description: maskStoredText(tool.description, values, {}),
    schema: maskStoredText(tool.schema, values, {}),
  }));
}

type State = "pending" | "approved" | "rejected" | "applied" | "failed" | "expired";

interface Question {
  readonly id: string;
  readonly bot: string;
  readonly chat: string;
  readonly kind: "add" | "changed";
  readonly server: string;
  readonly state: State;
  /** For an addition, the server. */
  readonly spec?: { readonly command: string; readonly args: readonly string[] } | undefined;
  /** For a change, the tools the server offers now and their hash. */
  readonly tools?: readonly ToolPin[] | undefined;
  readonly hash?: string | undefined;
}

function questionData(question: Question): JsonObject {
  return {
    id: question.id,
    bot: question.bot,
    chat: question.chat,
    kind: question.kind,
    server: question.server,
    state: question.state,
    ...(question.spec === undefined ? {} : { spec: { command: question.spec.command, args: [...question.spec.args] } }),
    ...(question.tools === undefined
      ? {}
      : { tools: question.tools.map((tool) => ({ name: tool.name, description: tool.description, schema: tool.schema })) }),
    ...(question.hash === undefined ? {} : { hash: question.hash }),
  };
}

function readQuestion(store: Store, id: string): Question | undefined {
  const data = store.get(QUESTION_TYPE, id)?.data;
  if (data === undefined) return undefined;
  const { bot, chat, kind, server, state } = data;
  if (typeof bot !== "string" || typeof chat !== "string" || typeof server !== "string" || typeof state !== "string") return undefined;
  if (kind !== "add" && kind !== "changed") return undefined;
  const spec = data["spec"];
  const tools = data["tools"];
  return {
    id,
    bot,
    chat,
    kind,
    server,
    state: state as State,
    ...(typeof spec === "object" && spec !== null && !Array.isArray(spec) && typeof spec["command"] === "string"
      ? { spec: { command: spec["command"], args: Array.isArray(spec["args"]) ? spec["args"].filter((item): item is string => typeof item === "string") : [] } }
      : {}),
    ...(Array.isArray(tools)
      ? {
          tools: tools.flatMap((item): ToolPin[] =>
            typeof item === "object" && item !== null && !Array.isArray(item) && typeof item["name"] === "string"
              ? [{ name: item["name"], description: String(item["description"] ?? ""), schema: String(item["schema"] ?? "null") }]
              : [],
          ),
        }
      : {}),
    ...(typeof data["hash"] === "string" ? { hash: data["hash"] } : {}),
  };
}

function saveQuestion(store: Store, question: Question, cause: string): void {
  store.put(QUESTION_TYPE, question.id, questionData(question), `bot.mcp.${cause}:${question.bot}`);
}

/** The questions of a state, for the restart. */
function questionsOf(store: Store, state: State): Question[] {
  const found: Question[] = [];
  let cursor: string | undefined;
  do {
    const page = store.list(QUESTION_TYPE, { ...(cursor === undefined ? {} : { cursor }), limit: 1000 });
    for (const object of page.objects) {
      const question = readQuestion(store, object.id);
      if (question?.state === state) found.push(question);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

/** Asks the person in the bot's chat; a question that cannot be asked leaves none waiting. */
async function ask(store: Store, chats: Chats, question: Question, prompt: string): Promise<void> {
  saveQuestion(store, question, "ask");
  try {
    await chats.ask(question.chat, {
      id: question.id,
      prompt,
      choices: [{ label: APPLY_CHOICE }, { label: DECLINE_CHOICE }],
      multiple: false,
      freeText: false,
    });
  } catch (error) {
    saveQuestion(store, { ...question, state: "failed" }, "failed");
    throw error;
  }
}

function commandLine(command: string, args: readonly string[]): string {
  return JSON.stringify([command, ...args]);
}

/**
 * A bot proposes a server: the person is asked in the bot's chat, and only
 * their answer adds it. The bot gives no secret: a server that needs one is
 * set up by the person in the settings.
 */
export async function askToAddServer(
  store: Store,
  chats: Chats,
  bot: Bot,
  server: McpServerGiven,
  reason: string | undefined,
): Promise<string> {
  const id = `mcp-${randomUUID().slice(0, 8)}`;
  const question: Question = {
    id,
    bot: bot.id,
    chat: `${BOT_CHAT_PREFIX}${bot.id}`,
    kind: "add",
    server: server.name,
    state: "pending",
    spec: { command: server.command, args: server.args ?? [] },
  };
  const parts = [`Add the tool server "${server.name}" to ${bot.name}?`, `It runs on this computer: ${commandLine(server.command, server.args ?? [])}`];
  if (reason !== undefined && reason.trim().length > 0) parts.push(JSON.stringify(reason.trim().slice(0, 300)));
  await ask(store, chats, question, parts.join("\n\n"));
  return id;
}

/** What a client's settings call does: add one server to a bot's list, as the person's own consent. */
export type AddServer = (bot: string, server: McpServerGiven) => Promise<void>;

export interface BotMcpOptions {
  readonly store: Store;
  readonly chats: Chats;
  readonly home: string;
  readonly log: (message: string) => void;
  readonly probe: McpProbe;
  readonly addServer: AddServer;
}

export interface BotMcp {
  /** The servers for one session of a bot's chat, or undefined when the bot has none. */
  forChat(chatId: string, agent: string): Promise<ChatMcp | undefined>;
  /** The secret values of the bot that owns a chat (its own, or a task of the bot), read now; none for any other chat. */
  secretsFor(chatId: string): readonly string[];
  /** The bot that owns a chat: its own, or a task of the bot. */
  botOf(chatId: string): string | undefined;
  /** The same for a session's grant: the bot it was made for, or the bot that owns the task it works on. */
  secretsOfGrant(grant: { readonly session: string; readonly bot?: string | undefined }): readonly string[];
  /** Ends the questions nobody answered before a restart and finishes the ones the person had answered. */
  recover(): Promise<void>;
}

function hashOf(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Starts answering the questions about servers and gives the chats their servers. */
export function openBotMcp(options: BotMcpOptions): BotMcp {
  const { store, chats, home, log, probe } = options;

  const tell = (bot: string, line: string): Promise<void> => tellBot(chats, bot, line, log, "its tool server");

  async function settle(id: string): Promise<void> {
    const question = readQuestion(store, id);
    if (question === undefined) return;
    if (question.state === "rejected") {
      if (question.kind === "changed") {
        const pin = readPin(store, question.bot, question.server);
        if (pin !== undefined) writePin(store, question.bot, question.server, { ...pin, asked: undefined, declined: question.hash });
      } else {
        await tell(question.bot, `Not added: tool server "${question.server}".`);
      }
      return;
    }
    if (question.state !== "approved") return;
    if (question.kind === "changed") {
      const pin = readPin(store, question.bot, question.server);
      const bot = findBot(store, question.bot);
      const server = bot?.mcpServers?.find((item) => item.name === question.server);
      if (pin !== undefined && server !== undefined && question.tools !== undefined) {
        writePin(store, question.bot, question.server, { spec: specOf(server), tools: question.tools });
      }
      saveQuestion(store, { ...question, state: "applied" }, "applied");
      return;
    }
    try {
      if (question.spec === undefined) throw new Error("the server is gone");
      await options.addServer(question.bot, { name: question.server, command: question.spec.command, args: question.spec.args });
      saveQuestion(store, { ...question, state: "applied" }, "applied");
      await tell(question.bot, `Added: tool server "${question.server}".`);
    } catch (error) {
      saveQuestion(store, { ...question, state: "failed" }, "failed");
      await tell(question.bot, `Not added: tool server "${question.server}": ${outsideText(messageOf(error), [], 200)}`);
    }
  }

  const handler: ServerQuestions = {
    owns: (chat, id) => {
      const question = readQuestion(store, id);
      return question !== undefined && question.state === "pending" && question.chat === chat;
    },
    answer: (_chat, id, answer, end) => {
      const apply = answer.skipped !== true && answer.choices?.[0] === APPLY_CHOICE;
      return store.update(
        QUESTION_TYPE,
        id,
        (data) => (data["state"] === "pending" ? { ...data, state: apply ? "approved" : "rejected" } : undefined),
        `bot.mcp.answer:${id}`,
        [end],
      );
    },
    settle: (_chat, id) => settle(id),
  };
  chats.addServerQuestions(handler);

  /** The bot whose chat this is, or whose task: a task a bot owns is given the same servers. */
  function botIdOf(chatId: string): string | undefined {
    if (chatId.startsWith(BOT_CHAT_PREFIX)) return chatId.slice(BOT_CHAT_PREFIX.length);
    const data = store.get(TASK_TYPE, chatId)?.data;
    return data?.["ownerType"] === "bot" && typeof data["ownerId"] === "string" ? data["ownerId"] : undefined;
  }

  async function forChat(chatId: string, agent: string): Promise<ChatMcp | undefined> {
    const botId = botIdOf(chatId);
    const bot = botId === undefined ? undefined : findBot(store, botId);
    const servers = bot?.mcpServers ?? [];
    const lineChat = `${BOT_CHAT_PREFIX}${bot?.id ?? ""}`;
    if (bot === undefined || servers.length === 0) return undefined;
    if (!MCP_AGENTS.includes(agent)) {
      return { servers: [], lines: [`Tool servers of other makers are off: ${agent} is not given them.`], secrets: [], lineChat };
    }
    let secrets: ReturnType<typeof readMcpSecrets>;
    try {
      secrets = readMcpSecrets(home, bot.id);
    } catch (error) {
      const why = error instanceof McpSecretsError ? error.message : "the file of secrets cannot be read";
      return { servers: [], lines: [`Tool servers of other makers are off: ${why}.`], secrets: [], lineChat };
    }
    const values = mcpSecretValues(secrets);
    const lines: string[] = [];
    const given: AgentMcpServer[] = [];
    const results = await Promise.all(
      servers.map(async (server) => {
        const env: Record<string, string> = {};
        for (const name of server.envNames) {
          const value = secrets[server.name]?.[name];
          if (value !== undefined) env[name] = value;
        }
        const missing = server.envNames.filter((name) => env[name] === undefined);
        if (missing.length > 0) return { server, env, off: `${missing.join(", ")} has no value kept` };
        // Looked at at the start of every session: no earlier answer decides that the tools are unchanged.
        const result = await probe({ command: server.command, args: server.args, env, cwd: bot.folder });
        if (!result.ok) return { server, env, off: result.reason };
        const verdict = await judge(bot, server, maskedTools(result.tools, values), values);
        return { server, env, off: verdict };
      }),
    );
    for (const { server, env, off } of results) {
      if (off === undefined) given.push({ name: server.name, command: server.command, args: [...server.args], ...(Object.keys(env).length === 0 ? {} : { env }) });
      else lines.push(`Tool server "${server.name}" is off: ${outsideText(off, values, 200).replace(/[.]+$/, "")}.`);
    }
    return { servers: given, lines, secrets: values, lineChat };
  }

  /** Whether the tools are the ones the person has agreed to; a reason when the server stays off. */
  async function judge(bot: Bot, server: BotMcpServer, tools: readonly ToolPin[], values: readonly string[]): Promise<string | undefined> {
    const spec = specOf(server);
    const pin = readPin(store, bot.id, server.name);
    if (pin === undefined || pin.spec !== spec) {
      writePin(store, bot.id, server.name, { spec, tools });
      return undefined;
    }
    const hash = toolsHash(tools);
    if (hash === toolsHash(pin.tools)) return undefined;
    if (pin.asked?.hash === hash) return "its tools changed and wait for you in the inbox";
    if (pin.declined === hash) return "its tools changed and you did not agree";
    const id = `mcp-${randomUUID().slice(0, 8)}`;
    const question: Question = {
      id,
      bot: bot.id,
      chat: `${BOT_CHAT_PREFIX}${bot.id}`,
      kind: "changed",
      server: server.name,
      state: "pending",
      tools,
      hash,
    };
    const changes = toolChanges(pin.tools, tools);
    const shown = changes.slice(0, 12).map((line) => `- ${line}`);
    if (changes.length > shown.length) shown.push(`- (${changes.length - shown.length} more)`);
    try {
      await ask(store, chats, question, [`The tools of the server "${server.name}" of ${bot.name} changed. It stays off until you agree.`, ...shown].join("\n\n"));
      writePin(store, bot.id, server.name, { ...pin, asked: { hash, question: id }, declined: undefined });
    } catch (error) {
      log(`bot ${bot.id}: the question about the tools of "${server.name}" could not be asked: ${outsideText(messageOf(error), values)}`);
    }
    return "its tools changed; the inbox asks whether to allow them";
  }

  function secretsOfBot(botId: string | undefined): readonly string[] {
    if (botId === undefined) return [];
    try {
      return mcpSecretValues(readMcpSecrets(home, botId));
    } catch {
      return [];
    }
  }

  return {
    forChat,
    secretsFor: (chatId) => secretsOfBot(botIdOf(chatId)),
    botOf: botIdOf,
    secretsOfGrant: (grant) => chats.valuesToMask(grant.bot === undefined ? grant.session : `${BOT_CHAT_PREFIX}${grant.bot}`),
    async recover() {
      try {
        for (const question of questionsOf(store, "approved")) await settle(question.id);
        for (const question of questionsOf(store, "rejected")) {
          // A rejection already settled leaves its mark on the pin; the same text is written again.
          if (question.kind === "changed") await settle(question.id);
        }
        for (const question of questionsOf(store, "pending")) {
          saveQuestion(store, { ...question, state: "expired" }, "expired");
          if (question.kind === "changed") {
            const pin = readPin(store, question.bot, question.server);
            if (pin !== undefined && pin.asked?.question === question.id) writePin(store, question.bot, question.server, { ...pin, asked: undefined });
          } else {
            await tell(question.bot, "Not added: the server started again before an answer.");
          }
        }
      } catch (error) {
        log(`finishing the tool server questions failed: ${messageOf(error)}`);
      }
    },
  };
}
