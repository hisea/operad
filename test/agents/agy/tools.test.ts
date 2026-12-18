import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGY_TOOL_TABLE,
  AGY_TOOLS_FILE,
  checkAgyTools,
  loadAgyTools,
  readOnlyToolsProblem,
} from "../../../src/agents/agy/tools.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

/** The shipped file as a plain object, for a test to change one field of. */
function shipped(): Record<string, unknown> {
  return JSON.parse(readFileSync(AGY_TOOLS_FILE, "utf8")) as Record<string, unknown>;
}

describe("agy's shipped tool table", () => {
  test("matches what the real agy 1.6.0 showed", () => {
    // Read from agy 1.6.0 by tasks 261217-5n7k and 261217-ydcu: what each tool
    // does when called, whether it asked the ACP client, and what a read-only
    // agent was given.
    expect(AGY_TOOL_TABLE.agyVersion).toBe("1.6.0");
    const holds = Object.fromEntries(Object.entries(AGY_TOOL_TABLE.tools).map(([name, tool]) => [name, tool.hold]));
    expect(holds).toEqual({
      read_file: "settings",
      write_file: "asks",
      edit_file: "asks",
      run_command: "asks",
      run_workflow: "asks",
      invoke_subagent: "unheld",
      swarm: "unheld",
      define_subagent: "unheld",
      manage_task: "unheld",
      schedule: "unheld",
      search_web: "inert",
      send_message: "inert",
      update_steps: "inert",
      ask_question: "inert",
      manage_subagents: "inert",
      read_board: "inert",
    });
    expect(Object.keys(AGY_TOOL_TABLE.addedTools)).toEqual(["manage_task"]);
    expect(AGY_TOOL_TABLE.readOnlyAgent.tools).toEqual(["read_file", "run_command", "search_web"]);
  });

  test("names the same fields and holds as the JSON Schema beside it", () => {
    const schema = JSON.parse(readFileSync(join(import.meta.dir, "../../../src/agents/agy/agy-tools.schema.json"), "utf8")) as {
      required: string[];
      properties: { tools: { additionalProperties: { properties: { hold: { enum: string[] } } } } };
    };
    expect(Object.keys(shipped()).filter((key) => key !== "$schema").sort()).toEqual([...schema.required].sort());
    expect(schema.properties.tools.additionalProperties.properties.hold.enum).toEqual(["asks", "settings", "unheld", "inert"]);
  });

  const bad: readonly (readonly [string, (table: Record<string, unknown>) => unknown, string])[] = [
    ["a hold that is not one of the four", (t) => ({ ...t, tools: { ...(t["tools"] as object), swarm: { hold: "maybe", reason: "r" } } }), "tools.swarm.hold must be one of asks, settings, unheld, inert"],
    ["a tool without a reason", (t) => ({ ...t, tools: { ...(t["tools"] as object), swarm: { hold: "unheld" } } }), "tools.swarm.reason must be a non-empty line"],
    ["no version", (t) => ({ ...t, agyVersion: "new" }), "agyVersion must be a version"],
    ["an unknown field", (t) => ({ ...t, extra: 1 }), "extra is not a field"],
    ["an added tool the table lacks", (t) => ({ ...t, addedTools: { teleport: { reason: "r" } } }), "addedTools.teleport is not in tools"],
    ["an added tool named like an inherited property", (t) => ({ ...t, addedTools: { constructor: { reason: "r" } } }), "addedTools.constructor is not in tools"],
    ["a read-only agent given swarm", (t) => ({ ...t, readOnlyAgent: { ...(t["readOnlyAgent"] as object), tools: ["read_file", "swarm"] } }), "readOnlyAgent.tools names swarm, which agy runs without asking"],
    ["a read-only agent given an unknown tool", (t) => ({ ...t, readOnlyAgent: { ...(t["readOnlyAgent"] as object), tools: ["teleport"] } }), "readOnlyAgent.tools names teleport"],
    ["a read-only agent without a description", (t) => ({ ...t, readOnlyAgent: { ...(t["readOnlyAgent"] as object), description: "" } }), "readOnlyAgent.description must be a non-empty string"],
  ];

  for (const [title, change, detail] of bad) {
    test(`a shipped file with ${title} fails its check with one line`, async () => {
      const path = join(await tempRoot(), "agy-tools.json");
      writeFileSync(path, JSON.stringify(change(shipped())));
      let message = "";
      try {
        loadAgyTools(path);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain(path);
      expect(message).toContain(detail);
      expect(message).not.toContain("\n");
    });
  }

  test("a shipped file that is not JSON fails with one line naming it", async () => {
    const path = join(await tempRoot(), "agy-tools.json");
    writeFileSync(path, "{");
    expect(() => loadAgyTools(path)).toThrow(`agy's tool table ${path} cannot be read`);
  });

  test("the shipped file passes its own check", () => {
    expect(typeof checkAgyTools(shipped())).toBe("object");
  });
});

describe("a read-only tool list", () => {
  test("may name only tools that ask, are stopped by the settings or are inert", () => {
    expect(readOnlyToolsProblem(["read_file"], AGY_TOOL_TABLE, "list")).toBeUndefined();
    expect(readOnlyToolsProblem(["read_file", "write_file", "search_web"], AGY_TOOL_TABLE, "list")).toBeUndefined();
    expect(readOnlyToolsProblem(["invoke_subagent"], AGY_TOOL_TABLE, "list")).toContain("names invoke_subagent");
    expect(readOnlyToolsProblem(["manage_task"], AGY_TOOL_TABLE, "list")).toContain("names manage_task");
    expect(readOnlyToolsProblem(["teleport"], AGY_TOOL_TABLE, "list")).toContain("names teleport");
    expect(readOnlyToolsProblem(["constructor"], AGY_TOOL_TABLE, "list")).toContain("names constructor");
    expect(readOnlyToolsProblem([], AGY_TOOL_TABLE, "list")).toContain("names no tool");
  });
});
