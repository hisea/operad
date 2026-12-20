/**
 * A real MCP server over standard input and output for the tests of a bot's
 * tool servers. Which tools it offers is read from the file named by
 * its first argument at each `tools/list`, so a test can change them between two
 * starts. Its second argument is a file it writes its process id to. With
 * `FAKE_MCP_FAIL` set it prints that variable's value to its error output and
 * ends at once, as a server does that cannot start.
 */

import { readFileSync, writeFileSync } from "node:fs";

const pidFile = process.argv[3];
if (pidFile !== undefined) writeFileSync(pidFile, String(process.pid));

const failWith = process.env["FAKE_MCP_FAIL"];
if (failWith !== undefined) {
  process.stderr.write(`cannot start with ${process.env[failWith] ?? ""}\n`);
  process.exit(3);
}

function toolsNow(): unknown {
  const file = process.argv[2];
  if (file === undefined) return [];
  return JSON.parse(readFileSync(file, "utf8"));
}

let buffer = "";
process.stdin.on("data", (chunk: Buffer) => {
  buffer += chunk.toString("utf8");
  for (;;) {
    const end = buffer.indexOf("\n");
    if (end < 0) break;
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (line.trim().length === 0) continue;
    const message: unknown = JSON.parse(line);
    if (typeof message !== "object" || message === null) continue;
    const id: unknown = Reflect.get(message, "id");
    const method: unknown = Reflect.get(message, "method");
    if (id === undefined) continue;
    if (method === "initialize") {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } },
        })}\n`,
      );
    } else if (method === "tools/list") {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: { tools: toolsNow() } })}\n`);
    }
  }
});
