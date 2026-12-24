/** The plain lists of tool names (`tool-names.ts`) say what the modules define: a name left off a list is a tool no bot gets. */

import { expect, test } from "bun:test";
import { MANUAL_TOOLS } from "../../src/connection/manual-tools.ts";
import { BOT_MEMORY_TOOLS } from "../../src/connection/bot-memory-tools.ts";
import { BOT_OWN_TOOLS } from "../../src/connection/bot-own-tools.ts";
import { PROJECT_TOOLS } from "../../src/connection/project-tools.ts";
import { SCHEDULE_TOOLS } from "../../src/connection/schedule-tools.ts";
import { BOT_MEMORY_TOOL_NAMES, BOT_OWN_TOOL_NAMES, BOT_TOOL_NAMES, MANUAL_TOOL_NAMES, PROJECT_TOOL_NAMES, REVIEW_TOOL_NAMES, SCHEDULE_TOOL_NAMES, SETTINGS_TOOL_NAMES } from "../../src/connection/tool-names.ts";
import { SETTINGS_TOOLS } from "../../src/connection/settings-tools.ts";
import { TOOLS } from "../../src/connection/tools.ts";

test("the names are those of the tools each module defines, and each name a bot is offered is a tool", () => {
  const names = (tools: readonly { readonly name: string }[]): string[] => tools.map((tool) => tool.name);
  expect(names(BOT_OWN_TOOLS)).toEqual([...BOT_OWN_TOOL_NAMES]);
  expect(names(BOT_MEMORY_TOOLS)).toEqual([...BOT_MEMORY_TOOL_NAMES]);
  expect(names(PROJECT_TOOLS)).toEqual([...PROJECT_TOOL_NAMES]);
  expect(names(SETTINGS_TOOLS)).toEqual([...SETTINGS_TOOL_NAMES]);
  expect(names(MANUAL_TOOLS)).toEqual([...MANUAL_TOOL_NAMES]);
  expect(names(SCHEDULE_TOOLS)).toEqual([...SCHEDULE_TOOL_NAMES]);
  const defined = names([...TOOLS, ...SCHEDULE_TOOLS, ...BOT_OWN_TOOLS, ...BOT_MEMORY_TOOLS, ...PROJECT_TOOLS, ...SETTINGS_TOOLS, ...MANUAL_TOOLS]);
  expect([...BOT_TOOL_NAMES, ...REVIEW_TOOL_NAMES].filter((name) => !defined.includes(name))).toEqual([]);
});
