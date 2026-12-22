/** What a run of any ACP agent is made of before the agent starts. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  acpCommandOf,
  acpConfigOf,
  acpProfileOf,
  acpServersOf,
  startAcp,
} from "../../../src/agents/acp/start.ts";
import type { AgentStartRequest } from "../../../src/agents/index.ts";
import { SessionRuntime } from "../../../src/agents/runtime/session.ts";
import { cleanupTempRoots, runSession, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const REFUSED = "command must be a non-empty list of strings: the program and its arguments";

test.each([
  ["unset", undefined, ["agent"]],
  ["a program", ["other"], ["other"]],
  ["a program and its arguments", ["other", "--flag", "x"], ["other", "--flag", "x"]],
] as const)("the command: %s", (_name, setting, expected) => {
  expect(acpCommandOf(setting, "agent")).toEqual([...expected]);
});

test.each([
  ["a string", "other"],
  ["an empty list", []],
  ["an empty word", ["other", ""]],
  ["a word that is no string", ["other", 1]],
  ["null", null],
])("the command is refused: %s", (_name, setting) => {
  expect(() => acpCommandOf(setting, "agent")).toThrow(REFUSED);
});

test.each([
  ["neither", undefined, undefined, []],
  ["the model", "m", undefined, [{ configId: "model", value: "m" }]],
  ["the effort, by the agent's own name for it", undefined, "high", [{ configId: "thought", value: "high" }]],
  ["the model before the effort", "m", "high", [{ configId: "model", value: "m" }, { configId: "thought", value: "high" }]],
] as const)("the session settings: %s", (_name, model, effort, expected) => {
  expect(acpConfigOf(model, effort, "thought")).toEqual([...expected]);
});

describe("the MCP servers of a run", () => {
  const server = (name: string, command: string) => ({ name, command, args: [] });
  const request = (mcpServers?: AgentStartRequest["mcpServers"]): AgentStartRequest => ({
    cwd: "/",
    prompt: "hello",
    access: {},
    ...(mcpServers === undefined ? {} : { mcpServers }),
  });
  const named = (servers: ReturnType<typeof acpServersOf>) => servers.map((entry) => `${entry.name}=${entry.command}`);

  test("the request's come first, then the adapter's own", () => {
    expect(named(acpServersOf(request([server("a", "1")]), [server("b", "2")]))).toEqual(["a=1", "b=2"]);
  });

  test("one the request names wins over the adapter's own of that name", () => {
    expect(named(acpServersOf(request([server("a", "1")]), [server("a", "2")]))).toEqual(["a=1"]);
  });

  test("a bare name among the adapter's own is no server", () => {
    expect(named(acpServersOf(request(), ["a", server("b", "2")]))).toEqual(["b=2"]);
  });

  test("a name that is operad's own is refused", () => {
    expect(() => acpServersOf(request([server("operad", "1")]))).toThrow('the MCP server name "operad" is reserved');
  });
});

describe("a run that cannot be prepared", () => {
  test("an access profile that cannot be read is refused, naming the field", () => {
    const access: unknown = { level: "sideways" };
    expect(() => acpProfileOf({ cwd: "/", prompt: "hello", access: access as AgentStartRequest["access"] })).toThrow(
      /^access\./,
    );
  });

  test("a folder that is not there is refused", async () => {
    const cwd = join(await tempRoot(), "absent");
    expect(() => acpProfileOf({ cwd, prompt: "hello", access: {} })).toThrow(`cwd does not exist: ${cwd}`);
  });

  test.each([
    ["a new session", undefined, null],
    ["a session it was asked to go on in", "s1", "s1"],
  ] as const)("ends failed with the message of what was thrown, not retryable: %s", async (_name, resume, sessionId) => {
    const runtime = new SessionRuntime();
    const running = runSession(runtime);
    await startAcp(runtime, resume, () => {
      throw new Error("ECONNRESET");
    });
    expect((await running).events).toEqual([{ type: "end", reason: "failed", sessionId, message: "ECONNRESET" }]);
  });
});
