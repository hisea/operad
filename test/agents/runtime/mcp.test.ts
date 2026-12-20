import { describe, expect, test } from "bun:test";
import type { AgentStartRequest } from "../../../src/agents/adapter.ts";
import { mcpServersOf } from "../../../src/agents/runtime/mcp.ts";

function request(extra: Partial<AgentStartRequest>): AgentStartRequest {
  return { cwd: "/work", prompt: "go", access: {}, ...extra };
}

const RESERVED = 'the MCP server name "operad" is reserved';

describe("the server's name and its family", () => {
  const spellings = ["operad", "operad_", "operad-", "operad--x", "operad.-x", "operad_-x", "OPERAD x", "Operad", "operad.", "operadx"];
  for (const name of spellings) {
    test(`"${name}" is refused in the list form and in the map form`, () => {
      expect(() => mcpServersOf(request({ mcpServers: [{ name, command: "/bin/x", args: [] }] }))).toThrow(RESERVED);
      expect(() => mcpServersOf(request({ mcpServers: { [name]: { command: "/bin/x" } } }))).toThrow(RESERVED);
    });
  }

  test("other names pass, and the server's own carries the tools it offers", () => {
    const servers = mcpServersOf(
      request({
        operad: { command: "/bin/o", args: ["mcp"], tools: ["list_tasks"] },
        mcpServers: [{ name: "notes", command: "/bin/x", args: [] }, { name: "op-erad", command: "/bin/y", args: [] }],
      }),
    );
    expect(servers.map((server) => server.name)).toEqual(["operad", "notes", "op-erad"]);
    expect(servers[0]?.tools).toEqual(["list_tasks"]);
  });

  test("two servers whose names are equal after the agents' replacement are refused", () => {
    const message = 'two MCP servers have the name "a_b" in the agents';
    expect(() =>
      mcpServersOf(request({ mcpServers: [{ name: "a-b", command: "/bin/x", args: [] }, { name: "a.b", command: "/bin/x", args: [] }] })),
    ).toThrow(message);
    expect(() =>
      mcpServersOf(request({ mcpServers: [{ name: "a b", command: "/bin/x", args: [] }, { name: "A_B", command: "/bin/x", args: [] }] })),
    ).toThrow(message);
    expect(() => mcpServersOf(request({ mcpServers: { "a-b": { command: "/bin/x" }, "a.b": { command: "/bin/x" } } }))).toThrow(message);
  });
});
