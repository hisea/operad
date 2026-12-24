/**
 * What a bot's settings give its chat and its own tasks: the access profile at
 * the bot's level, with its skill folders readable and never writable, and the
 * effort and skill folders each of its sessions starts with.
 */

import { lstatSync, realpathSync } from "node:fs";
import { agentCapabilities } from "../agents/capabilities.ts";
import { listedSkills } from "../agents/worker/skills.ts";
import { withAccessLevel, defaultAccess, match, type AccessLevel, type AccessProfile } from "../agents/index.ts";
import type { ChatAgentSettings, Chats, OpenChatInput } from "../chats/index.ts";
import { botAccess, type Bot } from "./bots.ts";
import { protectedHomeFiles } from "./home-files.ts";
import { knowledgeBaseFolders, writableKnowledgeFolders } from "./knowledge.ts";
import { listSkills } from "./manage.ts";
import { memoryDirectory, sharedProfilePath, skillsDirectory } from "./memory.ts";
import { readKnowledgeBase } from "./settings.ts";

/** The folders that hold a bot's skills: its own `skills/` folder and each folder it was given. */
export function botSkillFolders(bot: Bot): readonly string[] {
  return [skillsDirectory(bot.ownFolder), ...bot.skillPaths];
}

/**
 * The folders only a person's accepted proposal changes (ADR 0001 D6, ADR 0002
 * D12): the bot's memory, its own skills and the skill folders it was given.
 * An agent reads them and its access profile denies it every write there.
 */
export function botProtectedFolders(bot: Bot): readonly string[] {
  return [memoryDirectory(bot.ownFolder), ...botSkillFolders(bot)];
}

/** Where the protected folders of `bot` that are symbolic links really are: an agent can name a file there by that path too. */
export function linkedProtectedTargetsOf(bot: Bot): readonly string[] {
  return botProtectedFolders(bot).flatMap((folder) => {
    try {
      return lstatSync(folder).isSymbolicLink() ? [realpathSync(folder)] : [];
    } catch {
      return [];
    }
  });
}

/** Where the protected folders that are symbolic links really are, of `bot` and every other bot in `bots`. */
function linkedProtectedTargets(bot: Bot, bots: readonly Bot[]): readonly string[] {
  return [bot, ...bots.filter((other) => other.id !== bot.id)].flatMap(linkedProtectedTargetsOf);
}

/**
 * The folders only a proposal the person accepts changes, of every bot: the
 * bot's own (`botProtectedFolders`), then those of each other bot in `bots`,
 * as the check after a round (`bot-files.ts`) watches them. Bots share the
 * folder they work in, so another bot's memory is within reach wherever its
 * own folder lies; it is read, and only a proposal the person accepts changes
 * it. Each folder once.
 */
export function everyBotProtectedFolders(bot: Bot, bots: readonly Bot[]): readonly string[] {
  const found: string[] = [];
  for (const one of [bot, ...bots.filter((other) => other.id !== bot.id)]) {
    for (const folder of botProtectedFolders(one)) if (!found.includes(folder)) found.push(folder);
  }
  return found;
}

/**
 * The skill folders a session of the bot reads: each skill in its own
 * `skills/` folder, then the folders it was given. Read again for every
 * session, so a skill the person accepted shows from the next message.
 */
export function botSkills(bot: Bot): readonly string[] {
  const own = listSkills(skillsDirectory(bot.ownFolder)).map((skill) => skill.path);
  return [...own, ...bot.skillPaths.filter((path) => !own.includes(path))];
}

/** One skill of a bot as a client lists it. */
export interface BotSkill {
  readonly name: string;
  /** The description from its `SKILL.md`, on one line and cut short. */
  readonly description?: string | undefined;
}

/** The skills the bot's sessions have, read now; none for an agent that takes no skills. */
export function botSkillList(bot: Bot): readonly BotSkill[] {
  if (!agentCapabilities(bot.agent).skills) return [];
  return listedSkills(botSkills(bot)).map(({ name, description }) => ({ name, ...(description === undefined ? {} : { description }) }));
}

/** The effort and skills a bot's sessions start with. */
export function botSessionSettings(bot: Bot): ChatAgentSettings {
  return {
    ...(bot.effort === undefined ? {} : { effort: bot.effort }),
    skills: botSkills(bot),
  };
}

/**
 * The access profile of a bot's chat, or of its tasks when `background`: the
 * bot's level, and its memory and skill folders readable at every level yet
 * denied to any write, so a bot with the level `edits` cannot write them past a
 * proposal. A read goes through `readPaths`; a deny holds for every other
 * call, so neither a write tool nor a command in the profile's reach can change
 * them. Which agents enforce it at which level, and where it is not enforced
 * (codex writes inside its own workspace with no question), is in
 * `docs/bots-protected-files.md`; `bot-files.ts` checks the files after a
 * round for every agent. The memory and skills of every other bot in `bots`
 * (the list of bots, this one in it or not) are held the same way
 * (`everyBotProtectedFolders`).
 */
export function botAccessProfile(
  bot: Bot,
  background: boolean,
  home?: string | undefined,
  bots: readonly Bot[] = [],
): AccessProfile {
  const folders = [...everyBotProtectedFolders(bot, bots), ...linkedProtectedTargets(bot, bots)];
  // The files that hold the servers of other makers and their secrets: no session of a bot reads or writes them.
  // (a bot reads neither: the list of bots is not offered to it as it is to a task)
  const apart = home === undefined ? [] : protectedHomeFiles(home).deny;
  // The person's profile is shared by every bot and read-only to them (ADR 0002 D12).
  const profile = home === undefined ? [] : [sharedProfilePath(home)];
  // Every bot reads the knowledge base; a new note goes through `add_knowledge_note`, and it writes only in the folders the person lists.
  const wiki = home === undefined ? undefined : readKnowledgeBase(home);
  const knowledge = wiki === undefined ? [] : knowledgeBaseFolders(wiki);
  const denied = [...folders, ...profile, ...knowledge, ...apart];
  const readable = [...folders, ...profile, ...knowledge];
  // A list of allowed tools that is empty puts every tool of another maker under the level: below full it asks first.
  const servers = (bot.mcpServers ?? []).length > 0 ? { allowMcp: [] as string[] } : {};
  // Only the deny of the knowledge base is lifted: a listed folder that another rule denies stays denied.
  const others: AccessProfile = { denyPaths: [...(defaultAccess().denyPaths ?? []), ...folders, ...profile, ...apart] };
  const writable = (wiki === undefined ? [] : writableKnowledgeFolders(wiki)).filter(
    (path) => match(others, { tool: "write", input: { path }, cwd: bot.folder }).allow,
  );
  const writes = writable.length === 0 ? {} : { writePaths: writable };
  const base: AccessProfile = background
    ? { defaultAsks: false, background: true, denyPaths: denied, readPaths: readable, ...writes, ...servers }
    : { ...defaultAccess(), denyPaths: [...(defaultAccess().denyPaths ?? []), ...denied], readPaths: readable, ...writes, ...servers };
  return withAccessLevel(base, botAccess(bot));
}

/**
 * Whether a command question offers "Allow all in this chat": in the chats of a bot that exists, never the chat of a
 * stored task or review whatever its id looks like, and only for an agent that carries full access.
 */
export function offersAllowAll(chat: { readonly bot: Bot | undefined; readonly task: boolean }, carried: readonly AccessLevel[]): boolean {
  return chat.bot !== undefined && !chat.task && carried.includes("full");
}

/** What a bot's chat is opened with, and kept in line with while the settings change; `bots` is the list of bots whose memory it may read and not write. */
export function botChatInput(bot: Bot, home?: string | undefined, bots: readonly Bot[] = []): Omit<OpenChatInput, "id"> {
  return {
    agent: bot.agent,
    folder: bot.folder,
    access: botAccessProfile(bot, false, home, bots),
    ...(bot.model === undefined ? {} : { model: bot.model }),
  };
}

/** Opens the bot's chat, or brings an open one in line with the bot's settings; a reply in progress keeps what it started with. */
export async function syncBotChat(
  chats: Chats,
  bot: Bot,
  id: string,
  home?: string | undefined,
  bots: readonly Bot[] = [],
): Promise<void> {
  if ((await chats.get(id)) === undefined) chats.open({ id, ...botChatInput(bot, home, bots) });
  else chats.configure(id, botChatInput(bot, home, bots));
}

/**
 * The bot a chat id belongs to: `bot-<bot>` is the bot's own chat and
 * `bot-<bot>.<rest>` is a chat that lives beside it (one per Telegram topic).
 * A bot's name holds no dot, so the part before the first dot is the bot.
 */
export function botOfChat(chatId: string): string | undefined {
  if (!chatId.startsWith("bot-")) return undefined;
  const id = chatId.slice("bot-".length).split(".", 1)[0] ?? "";
  return id.length === 0 ? undefined : id;
}
