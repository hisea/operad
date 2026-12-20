/**
 * Which tools a session is offered, fixed here by who asks. Every token gets the
 * task tools; only a bot's chat and a project's own chat also get the two that
 * read and change a project's settings. A task's work agent and a review never
 * do. A bot's own session gets a short list of its own: it reads and opens tasks
 * and talks to them, searches its own chats and notes, proposes changes to its
 * memory and skills (the person decides), and never accepts a task, dismisses findings, answers a
 * question for the person or touches settings. The server checks the list at
 * each call, so a tool left off it is refused by name, not only left unlisted.
 */

import { BOT_OWN_TOOL_NAMES, BOT_OWN_TOOLS } from "./bot-own-tools.ts";
import { offersSettingsTools, SETTINGS_TOOLS } from "./settings-tools.ts";
import type { SessionGrant } from "./tokens.ts";
import { TOOLS, type ToolDefinition } from "./tools.ts";

/** The tools of a bot's session, by name. */
export const BOT_TOOL_NAMES: readonly string[] = [
  "list_projects",
  "list_tasks",
  "read_task",
  "open_task",
  "reply_to_task",
  "rename_task",
  "close_task",
  "list_inbox",
  ...BOT_OWN_TOOL_NAMES,
];

const BOT_TOOLS: readonly ToolDefinition[] = [
  ...TOOLS.filter((tool) => BOT_TOOL_NAMES.includes(tool.name)),
  ...BOT_OWN_TOOLS,
];

/** The tools a session with this grant sees and may call. */
export function toolsOffered(grant: SessionGrant): readonly ToolDefinition[] {
  if (grant.bot !== undefined) return BOT_TOOLS;
  return offersSettingsTools(grant) ? [...TOOLS, ...SETTINGS_TOOLS] : TOOLS;
}
