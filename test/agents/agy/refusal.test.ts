import { describe, expect, test } from "bun:test";
import { agyVerdict } from "../../../src/agents/agy/refusal.ts";

describe("agy's verdict", () => {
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
