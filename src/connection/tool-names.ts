/**
 * The names of the tools a bot's sessions get, as plain lists. This file
 * imports nothing: the modules that define the tools, the list of who is
 * offered what (`offered.ts`) and the sessions (`bot-session.ts`) need each
 * other, and a list one of them reads while it loads must not be in a module
 * that is still loading. A test holds each list to the tools defined.
 */

/** The tools of `schedule-tools.ts`. */
export const SCHEDULE_TOOL_NAMES: readonly string[] = ["list_scheduled", "pause_scheduled", "resume_scheduled", "run_scheduled_now", "change_schedule"];

/** The tools of `bot-own-tools.ts`. */
export const BOT_OWN_TOOL_NAMES: readonly string[] = [
  "search_memory",
  "read_memory_result",
  "add_knowledge_note",
  "propose_memory_change",
  "propose_skill_change",
  "propose_mcp_server",
];

/** The tools of `bot-memory-tools.ts`. */
export const BOT_MEMORY_TOOL_NAMES: readonly string[] = ["read_memory_file", "write_memory"];

/** The tools of `project-tools.ts`. */
export const PROJECT_TOOL_NAMES: readonly string[] = ["add_project", "remove_project"];

/** The tools of `settings-tools.ts`. */
export const SETTINGS_TOOL_NAMES: readonly string[] = ["read_project_settings", "propose_settings_change"];

/** The tools of `manual-tools.ts`. */
export const MANUAL_TOOL_NAMES: readonly string[] = ["search_manual", "read_manual"];

/** The tools of a bot's session, by name. */
export const BOT_TOOL_NAMES: readonly string[] = [
  "list_projects",
  "list_tasks",
  "queue_status",
  "today",
  "doctor",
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
  ...SETTINGS_TOOL_NAMES,
  ...MANUAL_TOOL_NAMES,
];

/**
 * The tools of a bot's review and of its Dreaming (ADR 0002 D12): it searches and reads its own
 * chats and memory and proposes changes to its memory, and has no tool that
 * writes memory or does anything else.
 */
export const REVIEW_TOOL_NAMES: readonly string[] = ["search_memory", "read_memory_result", "propose_memory_change"];
