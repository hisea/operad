/**
 * The bots this runner knows, and what a session in a bot's chat or in its
 * task's chat is given (ADR 0002 D12): memory, the server's tools, and the
 * bot's own queue settings. Only reads the bots; `home-settings.ts` saves them.
 */

import { agentCapabilities } from "../agents/index.ts";
import {
  botOfChat,
  botSkills,
  findBot,
  listBots,
  keepMemorySafe,
  botOfApartChat,
  sessionMemoryPrefix,
  memoryAfterCompaction,
  MEMORY_COMPACT_AT,
  MEMORY_SAVE_PROMPT,
  knowledgeBasePrompt,
  MANUAL_PROMPT,
  readKnowledgeBase,
  readMemoryCaps,
  type SnapshotOptions,
  type Bot,
  type Bots,
} from "../bots/index.ts";
import type { ChatMemoryKeeping, ChatSessionTools } from "../chats/types.ts";
import type { Store } from "../store/index.ts";
import type { ProjectSettings } from "./project-settings.ts";
import type { Tasks } from "./types.ts";
import type { RunnerOptions } from "./runner-types.ts";

export function isBotArray(value: Bots | readonly Bot[]): value is readonly Bot[] {
  return Array.isArray(value);
}

function botQueueSettings(bot: Bot): ProjectSettings {
  const agent = {
    agent: bot.agent,
    ...(bot.model === undefined ? {} : { models: [bot.model] }),
  };
  return {
    defaultQueue: "default",
    queues: { default: { agents: [agent], places: 1 } },
    doneBy: "accept",
  };
}

export class BotSessions {
  private readonly skillsNoted = new Set<string>();
  private readonly toolsNoted = new Set<string>();
  private readonly botTools: RunnerOptions["botTools"];
  botsSource: Bots | readonly Bot[] | undefined;
  private readonly memoryRepaired: RunnerOptions["memoryRepaired"];
  private readonly home: string;

  constructor(
    options: RunnerOptions,
    private readonly store: Store,
    private readonly tasks: Tasks,
    private readonly clock: (() => number) | undefined,
    private readonly log: (message: string) => void,
  ) {
    this.home = options.home;
    this.botsSource = options.bots;
    this.botTools = options.botTools;
    this.memoryRepaired = options.memoryRepaired;
  }

  botsList(): readonly Bot[] {
    const given = this.botsSource;
    if (given === undefined) return listBots(this.store);
    if (isBotArray(given)) return given;
    return given.list();
  }

  botOf(id: string): Bot | undefined {
    const given = this.botsSource;
    if (given === undefined) return findBot(this.store, id);
    if (isBotArray(given)) return given.find((bot) => bot.id === id);
    return given.find(id);
  }

  applyBotSettings(bot: Bot): void {
    this.tasks.setProjectSettings(`bot:${bot.id}`, botQueueSettings(bot));
    this.noteSkillsUnused(bot);
  }

  /** Says once that a bot's agent cannot take the skills it has, so they do nothing. */
  noteSkillsUnused(bot: Bot): void {
    if (agentCapabilities(bot.agent).skills || botSkills(bot).length === 0) return;
    const key = `${bot.id}:${bot.agent}`;
    if (this.skillsNoted.has(key)) return;
    this.skillsNoted.add(key);
    this.log(`bot ${bot.id}: ${bot.agent} cannot take skills, so the skills of this bot are not used`);
  }

  /** The server's tools for a session of a bot's own chat; an agent that cannot take them says so once and runs without. */
  toolsFor(chatId: string, agent: string): ChatSessionTools | undefined {
    // A session apart from the chats (a review, Dreaming) has its own short list of tools (`issueBotTools`).
    const botName = botOfChat(chatId) ?? botOfApartChat(chatId);
    if (this.botTools === undefined || botName === undefined) return undefined;
    const bot = this.botOf(botName);
    if (bot === undefined) return undefined;
    if (!agentCapabilities(agent).mcp) {
      const key = `${bot.id}:${agent}`;
      if (!this.toolsNoted.has(key)) {
        this.toolsNoted.add(key);
        this.log(`bot ${bot.id}: ${agent} cannot take tools, so this bot works without the tools for tasks`);
      }
      return undefined;
    }
    return this.botTools(bot.id, chatId);
  }

  /** The bot a chat belongs to: its own chat, or the chat of a task it owns. */
  botOfChat(chatId: string): Bot | undefined {
    const own = botOfChat(chatId);
    if (own !== undefined) return this.botOf(own);
    const task = this.tasks.get(chatId);
    return task?.owner.type === "bot" ? this.botOf(task.owner.id) : undefined;
  }

  /**
   * How memory is read now: the home's shared profile and the caps the bots
   * settings give. The manual is told of only where its tools are: in the bot's
   * own chats, with an agent that takes tools.
   */
  private snapshotOptions(bot: Bot, chatId: string): SnapshotOptions {
    const wiki = knowledgeBasePrompt(readKnowledgeBase(this.home));
    const hasTools = botOfChat(chatId) !== undefined && agentCapabilities(bot.agent).mcp;
    return {
      home: this.home,
      caps: readMemoryCaps(this.home),
      knowledge: hasTools ? `${wiki}\n\n${MANUAL_PROMPT}` : wiki,
      ...(this.clock === undefined ? {} : { clock: this.clock }),
    };
  }

  memoryFor(chatId: string, text: string): string | undefined {
    const bot = this.botOfChat(chatId);
    if (bot === undefined) return undefined;
    // Damaged files are put back and today's snapshot taken before the session reads its memory.
    const repaired = keepMemorySafe(this.home, bot, this.log, this.clock === undefined ? {} : { clock: this.clock });
    if (repaired.length > 0) this.memoryRepaired?.(bot.id, repaired);
    return sessionMemoryPrefix(bot, text, this.snapshotOptions(bot, chatId));
  }

  /** A bot's own chat or a chat beside it (not its tasks) keeps its memory across a compaction (ADR 0002 D12). */
  memoryKeepingFor(chatId: string): ChatMemoryKeeping | undefined {
    const id = botOfChat(chatId);
    const bot = id === undefined ? undefined : this.botOf(id);
    if (bot === undefined) return undefined;
    return {
      again: () => memoryAfterCompaction(bot, this.snapshotOptions(bot, chatId)),
      save: MEMORY_SAVE_PROMPT,
      compactAt: MEMORY_COMPACT_AT,
    };
  }
}
