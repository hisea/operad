/**
 * Which tools a session is offered, fixed here by who asks. Every token gets the
 * task tools and the two that read the user manual, but a bot's review; only a bot's chat and a project's own chat also get the two that
 * read and change a project's settings. A task's work agent and a review never
 * do. A bot's own session gets a short list of its own: it reads and opens tasks
 * and talks to them, searches its own chats and notes, reads the user manual, proposes changes to its
 * memory and skills, writes its own memory when the person clearly says so, and adds or removes projects (the person decides each), and never accepts a task, dismisses findings, answers a
 * question for the person or touches settings. The server checks the list at
 * each call, so a tool left off it is refused by name, not only left unlisted.
 */

import { botOfReviewChat } from "../bots/index.ts";
import { BOT_MEMORY_TOOL_NAMES, BOT_MEMORY_TOOLS } from "./bot-memory-tools.ts";
import { BOT_OWN_TOOL_NAMES, BOT_OWN_TOOLS } from "./bot-own-tools.ts";
import { MANUAL_TOOL_NAMES, MANUAL_TOOLS } from "./manual-tools.ts";
import { PROJECT_TOOL_NAMES, PROJECT_TOOLS } from "./project-tools.ts";
import { SCHEDULE_TOOL_NAMES, SCHEDULE_TOOLS } from "./schedule-tools.ts";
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
  ...SCHEDULE_TOOL_NAMES,
  ...BOT_OWN_TOOL_NAMES,
  ...BOT_MEMORY_TOOL_NAMES,
  ...PROJECT_TOOL_NAMES,
  ...MANUAL_TOOL_NAMES,
];

/**
 * The tools of a bot's review (ADR 0002 D12): it searches and reads its own
 * chats and memory and proposes changes to its memory, and has no tool that
 * writes memory or does anything else.
 */
export const REVIEW_TOOL_NAMES: readonly string[] = ["search_memory", "read_memory_result", "propose_memory_change"];

/** Read at each call, so the list is the one TOOLS holds now. */
function allTools(): readonly ToolDefinition[] {
  return [...TOOLS, ...SCHEDULE_TOOLS];
}

/** The tools a session with this grant sees and may call. */
export function toolsOffered(grant: SessionGrant): readonly ToolDefinition[] {
  if (grant.bot !== undefined && botOfReviewChat(grant.session) === grant.bot) {
    return BOT_OWN_TOOLS.filter((tool) => REVIEW_TOOL_NAMES.includes(tool.name));
  }
  if (grant.bot !== undefined) {
    return [...allTools(), ...BOT_OWN_TOOLS, ...BOT_MEMORY_TOOLS, ...PROJECT_TOOLS, ...MANUAL_TOOLS].filter((tool) => BOT_TOOL_NAMES.includes(tool.name));
  }
  // An agent of a task has no token of the server, so what is left leads tasks: it reads the manual too.
  return [...allTools(), ...MANUAL_TOOLS, ...(offersSettingsTools(grant) ? SETTINGS_TOOLS : [])];
}
