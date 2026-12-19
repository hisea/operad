/**
 * A real MCP server process for a test: the project and token are already in
 * the root, and the variant decides whether an extra tool is listed.
 */

import { join } from "node:path";
import { FakeAdapter, openChats, openProjects, openStore, startMcpServer } from "../../src/index.ts";
import { TOOLS, type ToolDefinition } from "../../src/connection/tools.ts";
import { hookTaskSaves } from "./runner-world.ts";

const [root, portText, variant] = process.argv.slice(2);
if (root === undefined || portText === undefined) {
  throw new Error("usage: mcp-server.ts <root> <port> [extra]");
}
const port = Number(portText);
if (!Number.isInteger(port) || port < 0) throw new Error("the port must be a non-negative integer");

if (variant === "extra") {
  const tools = TOOLS as ToolDefinition[];
  tools.push({
    name: "extra_tool",
    description: "A tool only the restarted server lists.",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    run: () => ({ ok: true }),
  });
}

const store = openStore({ path: join(root, "store.sqlite") });
hookTaskSaves(store);
const adapter = new FakeAdapter("fake");
const chats = openChats({ store, adapters: [adapter] });
const projects = openProjects({
  store,
  projectPath: join(root, "p"),
  projectId: "p",
  home: join(root, "home"),
});
const server = startMcpServer({
  store,
  chats,
  projects: [{ id: "p", projects }],
  port,
});
process.stdout.write(`ready ${server.url}\n`);

let stopping = false;
const stop = (): void => {
  if (stopping) return;
  stopping = true;
  void server.stop().then(() => {
    store.close();
    process.exit(0);
  });
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
