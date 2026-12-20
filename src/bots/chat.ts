/**
 * What a bot's settings give its chat and its own tasks: the access profile at
 * the bot's level, with its skill folders readable and never writable, and the
 * effort and skill folders each of its sessions starts with.
 */

import { withAccessLevel, defaultAccess, type AccessProfile } from "../agents/index.ts";
import type { ChatAgentSettings, Chats, OpenChatInput } from "../chats/index.ts";
import { botAccess, type Bot } from "./bots.ts";
import { listSkills } from "./manage.ts";
import { memoryDirectory, skillsDirectory } from "./memory.ts";

/** The folders that hold a bot's skills: its own `skills/` folder and each folder it was given. */
export function botSkillFolders(bot: Bot): readonly string[] {
  return [skillsDirectory(bot.folder), ...bot.skillPaths];
}

/**
 * The folders only a person's accepted proposal changes (ADR 0001 D6, ADR 0002
 * D12): the bot's memory, its own skills and the skill folders it was given.
 * An agent reads them and its access profile denies it every write there.
 */
export function botProtectedFolders(bot: Bot): readonly string[] {
  return [memoryDirectory(bot.folder), ...botSkillFolders(bot)];
}

/**
 * The skill folders a session of the bot reads: each skill in its own
 * `skills/` folder, then the folders it was given. Read again for every
 * session, so a skill the person accepted shows from the next message.
 */
export function botSkills(bot: Bot): readonly string[] {
  const own = listSkills(skillsDirectory(bot.folder)).map((skill) => skill.path);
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
 * them. The access matcher judges the calls of claude, pi and radian, which
 * carry `edits`; codex and grok carry only `full` and judge the same denies
 * there, and agy carries `plan` and `full` (each refuses to start at any other
 * level). What no agent's profile can see is a program the agent runs that
 * writes by itself, or a link made inside the folder: those are not stopped
 * here (see `docs/bots-protected-files.md`).
 */
export function botAccessProfile(bot: Bot, background: boolean): AccessProfile {
  const folders = botProtectedFolders(bot);
  const base: AccessProfile = background
    ? { defaultAsks: false, background: true, denyPaths: folders, readPaths: folders }
    : { ...defaultAccess(), denyPaths: [...(defaultAccess().denyPaths ?? []), ...folders], readPaths: folders };
  return withAccessLevel(base, botAccess(bot));
}

/** What a bot's chat is opened with, and kept in line with while the settings change. */
export function botChatInput(bot: Bot): Omit<OpenChatInput, "id"> {
  return {
    agent: bot.agent,
    folder: bot.folder,
    access: botAccessProfile(bot, false),
    ...(bot.model === undefined ? {} : { model: bot.model }),
  };
}

/** Opens the bot's chat, or brings an open one in line with the bot's settings; a reply in progress keeps what it started with. */
export async function syncBotChat(chats: Chats, bot: Bot, id: string): Promise<void> {
  if ((await chats.get(id)) === undefined) chats.open({ id, ...botChatInput(bot) });
  else chats.configure(id, botChatInput(bot));
}
