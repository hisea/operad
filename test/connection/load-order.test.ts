/**
 * Each module of the bots' sessions and tools loads when it is the first one
 * imported, in a process of its own: a list one of them reads from a module
 * that is still loading fails only in some import orders, and the server has
 * just one of them.
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { BOT_MEMORY_TOOLS } from "../../src/connection/bot-memory-tools.ts";
import { BOT_OWN_TOOLS } from "../../src/connection/bot-own-tools.ts";
import { PROJECT_TOOLS } from "../../src/connection/project-tools.ts";
import { SCHEDULE_TOOLS } from "../../src/connection/schedule-tools.ts";
import { BOT_MEMORY_TOOL_NAMES, BOT_OWN_TOOL_NAMES, BOT_TOOL_NAMES, PROJECT_TOOL_NAMES, REVIEW_TOOL_NAMES, SCHEDULE_TOOL_NAMES } from "../../src/connection/tool-names.ts";
import { TOOLS } from "../../src/connection/tools.ts";

const CONNECTION = join(import.meta.dir, "..", "..", "src", "connection");

describe("loaded first, alone", () => {
  test.concurrent.each([
    "offered.ts",
    "bot-files.ts",
    "bot-own-tools.ts",
    "bot-memory-tools.ts",
    "bot-apart.ts",
    "bot-review.ts",
    "bot-dreaming.ts",
    "bot-session.ts",
    "project-tools.ts",
    "resources.ts",
  ])("%s", async (name) => {
    const child = Bun.spawn(["bun", "-e", `await import(${JSON.stringify(join(CONNECTION, name))})`], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    const said = await new Response(child.stderr).text();
    expect([await child.exited, said]).toEqual([0, ""]);
  });
});

describe("the names of the tools", () => {
  test("are those of the tools each module defines, and each name a bot is offered is a tool", () => {
    const names = (tools: readonly { readonly name: string }[]): string[] => tools.map((tool) => tool.name);
    expect(names(BOT_OWN_TOOLS)).toEqual([...BOT_OWN_TOOL_NAMES]);
    expect(names(BOT_MEMORY_TOOLS)).toEqual([...BOT_MEMORY_TOOL_NAMES]);
    expect(names(PROJECT_TOOLS)).toEqual([...PROJECT_TOOL_NAMES]);
    expect(names(SCHEDULE_TOOLS)).toEqual([...SCHEDULE_TOOL_NAMES]);
    const defined = names([...TOOLS, ...SCHEDULE_TOOLS, ...BOT_OWN_TOOLS, ...BOT_MEMORY_TOOLS, ...PROJECT_TOOLS]);
    expect([...BOT_TOOL_NAMES, ...REVIEW_TOOL_NAMES].filter((name) => !defined.includes(name))).toEqual([]);
  });
});
