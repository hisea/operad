/** The verdict on one call of pi, one table row for each way, with no pi. */

import { expect, test } from "bun:test";
import type { AccessProfile } from "../../../src/agents/access/index.ts";
import { judgeCall, type JudgeOptions } from "../../../src/agents/pi/judge.ts";

type Outcome = "allow" | "ask" | "refuse";

const RULES: AccessProfile = { denyCommands: ["rm -rf"] };
const OWN: Partial<JudgeOptions> = { ownSettings: true };

const cases: readonly (readonly [
  string,
  AccessProfile,
  string,
  Record<string, unknown>,
  Partial<JudgeOptions>,
  Outcome,
])[] = [
  ["a command no rule names", RULES, "bash", { command: "make" }, {}, "allow"],
  ["a denied command", RULES, "bash", { command: "rm -rf build" }, {}, "refuse"],
  ["an asked command", { askCommands: ["make"] }, "bash", { command: "make" }, {}, "ask"],
  ["a denied path", { denyPaths: ["/secret"] }, "read", { path: "/secret/a" }, {}, "refuse"],
  ["operad's own tool, under any rule", RULES, "operad_ask", {}, { ownTools: new Set(["operad_ask"]) }, "allow"],
  ["a tool of the server named operad", { allowMcp: [] }, "mcp__operad__say", {}, { ownMcpTools: ["say"] }, "allow"],
  ["a tool it does not offer", { allowMcp: [] }, "mcp__operad__say", {}, { ownMcpTools: [] }, "ask"],
  ["another server's tool, with a rule but no list", RULES, "mcp__notes__echo", {}, {}, "refuse"],
  ["another server's tool the profile lists", { allowMcp: ["notes.*"] }, "mcp__notes__echo", {}, {}, "allow"],
  ["another server's tool it does not list", { allowMcp: [] }, "mcp__notes__echo", {}, {}, "ask"],
  ["an extension's tool without a rule", {}, "deploy", {}, OWN, "allow"],
  ["an extension's tool with a rule", RULES, "deploy", {}, OWN, "refuse"],
  ["an extension's tool under a lower level", { level: "ask" }, "deploy", {}, OWN, "refuse"],
  ["an extension's tool at full", { level: "full" }, "deploy", {}, OWN, "allow"],
  ["an unknown tool with the person's settings off", RULES, "deploy", {}, {}, "allow"],
  ["a command that names none, with a rule and the person's settings", RULES, "bash", {}, OWN, "refuse"],
  ["a command that names none, with the person's settings off", RULES, "bash", {}, {}, "allow"],
  ["a listing without a path", RULES, "ls", {}, OWN, "allow"],
];

test.each([...cases])("%s", (_name, profile, tool, input, options, expected) => {
  const { verdict } = judgeCall(profile, tool, input, {
    cwd: "/work",
    ownTools: new Set(),
    ownMcpTools: [],
    ownSettings: false,
    ...options,
  });
  expect(verdict.allow ? "allow" : verdict.ask === true ? "ask" : "refuse").toBe(expected);
});

test("a call to another server is judged, and its grant looked up, by server and tool", () => {
  const { call } = judgeCall({ allowMcp: [] }, "mcp__notes__echo", { text: "x" }, {
    cwd: "/work",
    ownTools: new Set(),
    ownMcpTools: [],
    ownSettings: false,
  });
  expect(call.input).toEqual({ server: "notes", tool: "echo" });
});
