import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { agentMarkFiles } from "../../scripts/agent-marks";
import { agentMarkSource, listTone } from "../../src/logic/agentmarks";

test("the generated marks and their sources are those of the design's files", () => {
  for (const [path, text] of agentMarkFiles()) expect(readFileSync(path, "utf8")).toBe(text);
});

test("a mark is drawn in the color asked for; an agent without one has none", () => {
  for (const agent of ["claude", "codex", "gemini", "agy", "grok", "pi"]) {
    const source = decodeURIComponent(agentMarkSource(agent, "#112233ff") ?? "");
    expect(source).toContain('fill="#112233"');
    expect(source).not.toContain("currentColor");
  }
  expect(agentMarkSource("newcomer", "#112233ff")).toBeUndefined();
  expect(agentMarkSource("toString", "#112233ff")).toBeUndefined();
  expect(agentMarkSource(undefined, "#112233ff")).toBeUndefined();
});

test("OpenCode Go has the mark of pi", () => {
  expect(agentMarkSource("opencode-go", "#112233ff")).toBe(agentMarkSource("pi", "#112233ff"));
});

test("in the open list of agents the chosen one's mark is in ink, the others in mid", () => {
  expect(["claude", "codex", "pi"].map((agent) => listTone(agent, "codex"))).toEqual(["mid", "ink", "mid"]);
});
