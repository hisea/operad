import { describe, expect, test } from "bun:test";
import { withDefaultAccess } from "../../../src/agents/access/index.ts";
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

  test("a run_command find filter is allowed and its start path is still refused", () => {
    const work = withDefaultAccess({ defaultAsks: false, background: true });
    const filter = agyVerdict(
      work,
      "run_command",
      { CommandLine: "find desktop -maxdepth 4 -not -path '*/node_modules/*' -not -path '*/.git/*' | sort" },
      "/work/project",
    );
    expect(filter.verdict).toEqual({ allow: true });
    const start = agyVerdict(work, "run_command", { CommandLine: "find .git/config -name '*.ts'" }, "/work/project");
    expect(start.verdict).toMatchObject({ allow: false, rule: ".git/config" });
  });
});
