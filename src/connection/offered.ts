/**
 * Which tools a session is offered. Every token gets the task tools; only a
 * bot's chat and a project's own chat also get the two that read and change a
 * project's settings. A task's work agent and a review never do.
 */

import { offersSettingsTools, SETTINGS_TOOLS } from "./settings-tools.ts";
import type { SessionGrant } from "./tokens.ts";
import { TOOLS, type ToolDefinition } from "./tools.ts";

/** The tools a session with this grant sees and may call. */
export function toolsOffered(grant: SessionGrant): readonly ToolDefinition[] {
  return offersSettingsTools(grant) ? [...TOOLS, ...SETTINGS_TOOLS] : TOOLS;
}
