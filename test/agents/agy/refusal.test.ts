import { describe, expect, test } from "bun:test";
import { AGY_READ_ONLY_TOOLS, AGY_TOOLS, agyVerdict } from "../../../src/agents/agy/refusal.ts";

describe("agy's tool table", () => {
  test("a read-only run is given no tool that nothing holds", () => {
    for (const tool of AGY_READ_ONLY_TOOLS) {
      expect(AGY_TOOLS[tool]).toBeDefined();
      expect(AGY_TOOLS[tool]).not.toBe("unheld");
    }
    expect(AGY_READ_ONLY_TOOLS).not.toContain("invoke_subagent");
    expect(AGY_READ_ONLY_TOOLS).not.toContain("swarm");
  });

  test("a subagent call that asks is refused under readOnly and passes at full", () => {
    const readOnly = agyVerdict({ readOnly: true }, "invoke_subagent", { Workspace: "branch" }, "/w");
    expect(readOnly.verdict.allow).toBe(false);
    const full = agyVerdict({ level: "full" }, "invoke_subagent", { Workspace: "branch" }, "/w");
    expect(full.verdict.allow).toBe(true);
  });

  test("a tool missing from the table is still refused", () => {
    const { verdict } = agyVerdict({ readOnly: true }, "teleport", {}, "/w");
    expect(verdict.allow).toBe(false);
  });
});
