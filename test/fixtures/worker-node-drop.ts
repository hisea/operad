#!/usr/bin/env bun
/**
 * A child process standing in for the ssh session's parent. It starts the
 * node command script and waits. Killing it must end the command's group.
 */
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";

const script = process.env.OPERAD_NODE_SCRIPT;
if (script === undefined) {
  process.stderr.write("missing OPERAD_NODE_SCRIPT\n");
  process.exit(2);
}
const child = spawn("bash", ["-s"], {
  detached: true,
  stdio: ["pipe", "ignore", "ignore"],
});
child.stdin.write(readFileSync(script));
child.stdin.end();
child.unref();
await new Promise(() => undefined);
