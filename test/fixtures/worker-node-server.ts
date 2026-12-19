#!/usr/bin/env bun
/**
 * A child process standing in for the server. It runs one watched command
 * that writes its pid and sleeps. Killing this process must end that command.
 */
import { writeFileSync } from "node:fs";
import { shellQuote } from "../../src/projects/commands.ts";
import { runWatchedCommand } from "../../src/projects/node-session.ts";

const pidFile = process.env.OPERAD_NODE_PID;
const marker = process.env.OPERAD_NODE_MARKER;
if (pidFile === undefined || marker === undefined) {
  process.stderr.write("missing OPERAD_NODE_PID or OPERAD_NODE_MARKER\n");
  process.exit(2);
}

const controller = new AbortController();
await runWatchedCommand({
  line: `echo $$ > ${shellQuote(pidFile)}; exec sleep 300`,
  cwd: process.cwd(),
  signal: controller.signal,
  onOutput: () => undefined,
});
writeFileSync(marker, "ended\n");
