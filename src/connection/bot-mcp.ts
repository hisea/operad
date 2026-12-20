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
import type { ChatMcp, Chats, SecretMask, ServerQuestions } from "../chats/index.ts";
import { messageOf } from "../platform/support.ts";
import type { JsonObject, NewFact, Store } from "../store/index.ts";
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

/** Text of an outside server: every secret value of the set replaced, one line, cut short. */
function outsideText(text: string, mask: SecretMask, longest: number = LONGEST_LINE): string {
  const line = mask.text(text).replace(/\s+/g, " ").trim();
  return line.length > longest ? `${line.slice(0, longest - 1)}…` : line;
}

/** What a server offered, with every secret value of the set masked out of every text. */
function maskedTools(tools: readonly ToolPin[], mask: SecretMask): ToolPin[] {
  return tools.map((tool) => ({
    name: mask.text(tool.name),
    description: mask.text(tool.description),
    schema: mask.text(tool.schema),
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

// What is stored of a question. The texts that came from outside (the tools' names, descriptions and
// schemas, and the command a bot proposed) pass the mask here, in the one function that stores a
// question; the module's own fields (ids, kind, state, server name, hash) are never touched.
function questionData(question: Question, mask: SecretMask): JsonObject {
  return {
    id: question.id,
    bot: question.bot,
    chat: question.chat,
    kind: question.kind,
    server: question.server,
    state: question.state,
    ...(question.spec === undefined
      ? {}
      : { spec: { command: mask.text(question.spec.command), args: question.spec.args.map((arg) => mask.text(arg)) } }),
    ...(question.tools === undefined
      ? {}
      : {
          tools: question.tools.map((tool) => ({
            name: mask.text(tool.name),
            description: mask.text(tool.description),
            schema: mask.text(tool.schema),
          })),
        }),
    ...(question.hash === undefined ? {} : { hash: question.hash }),
  };
}

function readQuestion(store: Store, id: string): Question | undefined {
  const data = store.get(QUESTION_TYPE, id)?.data;
  return data === undefined ? undefined : questionOf(id, data);
}

function questionOf(id: string, data: JsonObject): Question | undefined {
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

/** A change of a question that is already stored, made in one transaction with the facts that go with it. */
interface QuestionChange {
  readonly id: string;
  readonly bot: string;
  /** The question after the change, or undefined to leave it as it is. */
  readonly to: (current: Question) => Question | undefined;
  readonly also: readonly NewFact[];
}

// A fact that ends a question, with the text and the choices of the answer masked; its id and reason are the module's own.
function maskedFact(fact: NewFact, mask: SecretMask): NewFact {
  const payload = fact.payload;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload) || payload["answer"] === undefined) return fact;
  return { ...fact, payload: { ...payload, answer: mask.walk(payload["answer"]) } };
}

// The only code that stores a question of this module: a whole question, or one change of a stored one.
// Both go through `questionData`, so the mask is applied to the texts from outside in every write.
function saveQuestion(store: Store, question: Question, cause: string, mask: SecretMask): void;
function saveQuestion(store: Store, change: QuestionChange, cause: string, mask: SecretMask): boolean;
function saveQuestion(store: Store, what: Question | QuestionChange, cause: string, mask: SecretMask): boolean | undefined {
  if (!("to" in what)) {
    store.put(QUESTION_TYPE, what.id, questionData(what, mask), `bot.mcp.${cause}:${what.bot}`);
    return undefined;
  }
  return store.update(
    QUESTION_TYPE,
    what.id,
    (data) => {
      const current = questionOf(what.id, data);
      const next = current === undefined ? undefined : what.to(current);
      return next === undefined ? undefined : questionData(next, mask);
    },
    `bot.mcp.${cause}:${what.bot}`,
    what.also.map((fact) => maskedFact(fact, mask)),
  );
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
async function ask(store: Store, chats: Chats, question: Question, prompt: string, mask: SecretMask): Promise<void> {
  saveQuestion(store, question, "ask", mask);
  try {
    await chats.ask(question.chat, {
      id: question.id,
      prompt: mask.text(prompt),
      choices: [{ label: APPLY_CHOICE }, { label: DECLINE_CHOICE }],
      multiple: false,
      freeText: false,
    });
  } catch (error) {
    saveQuestion(store, { ...question, state: "failed" }, "failed", mask);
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
  mask: SecretMask,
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
  const prompt = parts.join("\n\n");
  await ask(store, chats, question, prompt, mask);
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
  readonly mask: SecretMask;
}

export interface BotMcp {
  /** The servers for one session of a bot's chat, or undefined when the bot has none. */
  forChat(chatId: string, agent: string): Promise<ChatMcp | undefined>;
  /** Ends the questions nobody answered before a restart and finishes the ones the person had answered. */
  recover(): Promise<void>;
}

function hashOf(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Starts answering the questions about servers and gives the chats their servers. */
export function openBotMcp(options: BotMcpOptions): BotMcp {
  const { store, chats, home, log, probe, mask } = options;

  const tell = (bot: string, line: string): Promise<void> => tellBot(chats, bot, line, log, "its tool server");
  const save = (question: Question, cause: string): void => saveQuestion(store, question, cause, mask);

  async function settle(id: string): Promise<void> {
    const question = readQuestion(store, id);
    if (question === undefined) return;
    if (question.state === "rejected") {
      if (question.kind === "changed") {
        const pin = readPin(store, question.bot, question.server);
        if (pin !== undefined) writePin(store, question.bot, question.server, { ...pin, asked: undefined, declined: question.hash }, mask);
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
        writePin(store, question.bot, question.server, { spec: specOf(server), tools: question.tools, ...(question.hash === undefined ? {} : { hash: question.hash }) }, mask);
      }
      save({ ...question, state: "applied" }, "applied");
      return;
    }
    try {
      if (question.spec === undefined) throw new Error("the server is gone");
      await options.addServer(question.bot, { name: question.server, command: question.spec.command, args: question.spec.args });
      save({ ...question, state: "applied" }, "applied");
      await tell(question.bot, `Added: tool server "${question.server}".`);
    } catch (error) {
      save({ ...question, state: "failed" }, "failed");
      await tell(question.bot, `Not added: tool server "${question.server}": ${outsideText(messageOf(error), mask, 200)}`);
    }
  }

  const handler: ServerQuestions = {
    owns: (chat, id) => {
      const question = readQuestion(store, id);
      return question !== undefined && question.state === "pending" && question.chat === chat;
    },
    answer: (_chat, id, answer, end) => {
      const apply = answer.skipped !== true && answer.choices?.[0] === APPLY_CHOICE;
      const stored = readQuestion(store, id);
      if (stored === undefined) return false;
      return saveQuestion(
        store,
        {
          id,
          bot: stored.bot,
          to: (current) => (current.state === "pending" ? { ...current, state: apply ? "approved" : "rejected" } : undefined),
          also: [end],
        },
        "answer",
        mask,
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
        if (!result.ok) {
          // What the program itself said goes to the log, masked, not to the person.
          if (result.detail !== undefined) log(`bot ${bot.id}: tool server "${server.name}": ${outsideText(result.detail, mask)}`);
          return { server, env, off: result.reason };
        }
        const verdict = await judge(bot, server, result.tools);
        return { server, env, off: verdict };
      }),
    );
    for (const { server, env, off } of results) {
      if (off === undefined) given.push({ name: server.name, command: server.command, args: [...server.args], ...(Object.keys(env).length === 0 ? {} : { env }) });
      else lines.push(`Tool server "${server.name}" is off: ${outsideText(off, mask, 200).replace(/[.]+$/, "")}.`);
    }
    return { servers: given, lines, secrets: values, lineChat };
  }

  /** Whether the tools are the ones the person has agreed to; a reason when the server stays off. */
  async function judge(bot: Bot, server: BotMcpServer, offered: readonly ToolPin[]): Promise<string | undefined> {
    // A question that waits may hold a value that has become a secret since: it is stored again through the mask.
    for (const waiting of questionsOf(store, "pending")) {
      if (waiting.bot !== bot.id || waiting.server !== server.name) continue;
      if (JSON.stringify(questionData(waiting, mask)) !== JSON.stringify(store.get(QUESTION_TYPE, waiting.id)?.data)) save(waiting, "remask");
    }
    const spec = specOf(server);
    const pin = readPin(store, bot.id, server.name);
    // The hash is of the tools as they came; the text kept and shown is masked. A secret that
    // is new or gone then does not make a tool look changed.
    const hash = toolsHash(offered);
    const tools = maskedTools(offered, mask);
    if (pin === undefined || pin.spec !== spec) {
      writePin(store, bot.id, server.name, { spec, tools, hash }, mask);
      return undefined;
    }
    if (hash === (pin.hash ?? toolsHash(pin.tools))) {
      // The same tools. A value that became a secret since the pin was written is masked in the kept text now.
      if (toolsHash(tools) !== toolsHash(pin.tools) || pin.hash !== hash) writePin(store, bot.id, server.name, { ...pin, tools, hash }, mask);
      return undefined;
    }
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
      await ask(store, chats, question, [`The tools of the server "${server.name}" of ${bot.name} changed. It stays off until you agree.`, ...shown].join("\n\n"), mask);
      writePin(store, bot.id, server.name, { ...pin, asked: { hash, question: id }, declined: undefined }, mask);
    } catch (error) {
      log(`bot ${bot.id}: the question about the tools of "${server.name}" could not be asked: ${outsideText(messageOf(error), mask)}`);
    }
    return "its tools changed; the inbox asks whether to allow them";
  }

  return {
    forChat,
    async recover() {
      try {
        for (const question of questionsOf(store, "approved")) await settle(question.id);
        for (const question of questionsOf(store, "rejected")) {
          // A rejection already settled leaves its mark on the pin; the same text is written again.
          if (question.kind === "changed") await settle(question.id);
        }
        for (const question of questionsOf(store, "pending")) {
          save({ ...question, state: "expired" }, "expired");
          if (question.kind === "changed") {
            const pin = readPin(store, question.bot, question.server);
            if (pin !== undefined && pin.asked?.question === question.id) writePin(store, question.bot, question.server, { ...pin, asked: undefined }, mask);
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
