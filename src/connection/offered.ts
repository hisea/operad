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

import { botOfApartChat } from "../bots/index.ts";
import { BOT_MEMORY_TOOLS } from "./bot-memory-tools.ts";
import { BOT_OWN_TOOLS } from "./bot-own-tools.ts";
import { MANUAL_TOOLS } from "./manual-tools.ts";
import { PROJECT_TOOLS } from "./project-tools.ts";
import { SCHEDULE_TOOLS } from "./schedule-tools.ts";
import { offersSettingsTools, SETTINGS_TOOLS } from "./settings-tools.ts";
import type { SessionGrant } from "./tokens.ts";
import { BOT_TOOL_NAMES, REVIEW_TOOL_NAMES } from "./tool-names.ts";
import { TOOLS, type ToolDefinition } from "./tools.ts";

/** Read at each call, so the list is the one TOOLS holds now. */
function allTools(): readonly ToolDefinition[] {
  return [...TOOLS, ...SCHEDULE_TOOLS];
}

/** The tools a session with this grant sees and may call. */
export function toolsOffered(grant: SessionGrant): readonly ToolDefinition[] {
  if (grant.bot !== undefined && botOfApartChat(grant.session) === grant.bot) {
    return BOT_OWN_TOOLS.filter((tool) => REVIEW_TOOL_NAMES.includes(tool.name));
  }
  if (grant.bot !== undefined) {
    return [...allTools(), ...BOT_OWN_TOOLS, ...BOT_MEMORY_TOOLS, ...PROJECT_TOOLS, ...MANUAL_TOOLS].filter((tool) => BOT_TOOL_NAMES.includes(tool.name));
  }
  // An agent of a task has no token of the server, so what is left leads tasks: it reads the manual too.
  return [...allTools(), ...MANUAL_TOOLS, ...(offersSettingsTools(grant) ? SETTINGS_TOOLS : [])];
}
