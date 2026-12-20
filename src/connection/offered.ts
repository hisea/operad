/**
 * Which tools a session is offered, fixed here by who asks. Every token gets the
 * task tools; only a bot's chat and a project's own chat also get the two that
 * read and change a project's settings. A task's work agent and a review never
 * do. A bot's own session gets a short list of its own: it reads and opens tasks
 * and talks to them, and never accepts one, dismisses findings, answers a
 * question for the person or touches settings. The server checks the list at
 * each call, so a tool left off it is refused by name, not only left unlisted.
 */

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
];

const ALL_TOOLS: readonly ToolDefinition[] = [...TOOLS, ...SCHEDULE_TOOLS];

const BOT_TOOLS: readonly ToolDefinition[] = ALL_TOOLS.filter((tool) => BOT_TOOL_NAMES.includes(tool.name));

/** The tools a session with this grant sees and may call. */
export function toolsOffered(grant: SessionGrant): readonly ToolDefinition[] {
  if (grant.bot !== undefined) return BOT_TOOLS;
  return offersSettingsTools(grant) ? [...ALL_TOOLS, ...SETTINGS_TOOLS] : ALL_TOOLS;
}
