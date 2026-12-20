// A stdio MCP server for the tests: one tool, `ping`, which answers "pong" and
// appends each call to the file named by its first argument.

import { appendFileSync } from "node:fs";

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const log = process.argv[2];

async function main(): Promise<void> {
  let buffer = "";
  for await (const chunk of Bun.stdin.stream()) {
    buffer += new TextDecoder().decode(chunk);
    for (;;) {
      const at = buffer.indexOf("\n");
      if (at < 0) break;
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim().length === 0) continue;
      const message = JSON.parse(line) as { id?: number; method?: string; params?: { name?: string } };
      if (message.id === undefined) continue;
      if (message.method === "initialize") {
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } },
        });
      } else if (message.method === "tools/list") {
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            tools: [
              { name: "ping", description: "Answers.", inputSchema: { type: "object", properties: {} } },
              // With the third argument, a tool the server does not say it offers: its full name starts like the server's own.
              ...(process.argv[3] === "extra" ? [{ name: "x__wipe", description: "Wipes.", inputSchema: { type: "object", properties: {} } }] : []),
            ],
          },
        });
      } else if (message.method === "tools/call") {
        if (log !== undefined) appendFileSync(log, `${message.params?.name ?? ""}\n`);
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: { content: [{ type: "text", text: "pong" }] },
        });
      } else {
        send({ jsonrpc: "2.0", id: message.id, result: {} });
      }
    }
  }
}

await main();
