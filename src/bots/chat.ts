/**
 * What a bot's settings give its chat and its own tasks: the access profile at
 * the bot's level, with its skill folders readable and never writable, and the
 * effort and skill folders each of its sessions starts with.
 */

import { withAccessLevel, defaultAccess, type AccessProfile } from "../agents/index.ts";
import type { ChatAgentSettings, Chats, OpenChatInput } from "../chats/index.ts";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BOT_NAME_PATTERN, botAccess, botsFolder, type Bot } from "./bots.ts";
import { protectedHomeFiles } from "./home-files.ts";
import { listSkills } from "./manage.ts";
import { memoryDirectory, skillsDirectory } from "./memory.ts";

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

/**
 * The memory and skills of every bot's own folder in the shared folder
 * `<home>/bots`: each subfolder that holds a `memory` folder. Bots work in the
 * shared folder, so another bot's memory is within reach; it is read, and only
 * a proposal the person accepts changes it.
 */
export function sharedProtectedFolders(home: string): readonly string[] {
  const shared = botsFolder(home);
  let names: string[];
  try {
    names = readdirSync(shared).sort();
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    const own = join(shared, name);
    if (!BOT_NAME_PATTERN.test(name) || !existsSync(memoryDirectory(own))) continue;
    found.push(memoryDirectory(own), skillsDirectory(own));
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
 * round for every agent. With the home, the memory and skills of every other
 * bot in the shared folder are held the same way (`sharedProtectedFolders`).
 */
export function botAccessProfile(bot: Bot, background: boolean, home?: string | undefined): AccessProfile {
  const own = botProtectedFolders(bot);
  const folders = [...own, ...(home === undefined ? [] : sharedProtectedFolders(home)).filter((folder) => !own.includes(folder))];
  // The files that hold the servers of other makers and their secrets: no session of a bot reads or writes them.
  // (a bot reads neither: the list of bots is not offered to it as it is to a task or a project's chat)
  const apart = home === undefined ? [] : protectedHomeFiles(home).deny;
  const denied = [...folders, ...apart];
  // A list of allowed tools that is empty puts every tool of another maker under the level: below full it asks first.
  const servers = (bot.mcpServers ?? []).length > 0 ? { allowMcp: [] as string[] } : {};
  const base: AccessProfile = background
    ? { defaultAsks: false, background: true, denyPaths: denied, readPaths: folders, ...servers }
    : { ...defaultAccess(), denyPaths: [...(defaultAccess().denyPaths ?? []), ...denied], readPaths: folders, ...servers };
  return withAccessLevel(base, botAccess(bot));
}

/** What a bot's chat is opened with, and kept in line with while the settings change. */
export function botChatInput(bot: Bot, home?: string | undefined): Omit<OpenChatInput, "id"> {
  return {
    agent: bot.agent,
    folder: bot.folder,
    access: botAccessProfile(bot, false, home),
    ...(bot.model === undefined ? {} : { model: bot.model }),
  };
}

/** Opens the bot's chat, or brings an open one in line with the bot's settings; a reply in progress keeps what it started with. */
export async function syncBotChat(chats: Chats, bot: Bot, id: string, home?: string | undefined): Promise<void> {
  if ((await chats.get(id)) === undefined) chats.open({ id, ...botChatInput(bot, home) });
  else chats.configure(id, botChatInput(bot, home));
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
