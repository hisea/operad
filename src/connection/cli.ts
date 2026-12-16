#!/usr/bin/env bun
/**
 * The `operad` command. Only `mcp` is here yet:
 * `operad mcp --url <endpoint> [--token-file <path>]`. The token comes from
 * `OPERAD_TOKEN` or a file, never from the arguments, which other processes see.
 */

import { readFileSync } from "node:fs";
import { messageOf } from "../platform/support.ts";
import { runBridge } from "./bridge.ts";

function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

export function bridgeTarget(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { readonly url: string; readonly token: string } {
  if (args[0] !== "mcp") throw new Error("usage: operad mcp --url <url> [--token-file <path>]");
  const url = option(args, "--url") ?? env.OPERAD_MCP_URL;
  if (url === undefined) throw new Error("give the server's MCP url with --url or OPERAD_MCP_URL");
  const file = option(args, "--token-file") ?? env.OPERAD_TOKEN_FILE;
  const token = (file === undefined ? env.OPERAD_TOKEN : readFileSync(file, "utf8"))?.trim();
  if (token === undefined || token.length === 0) {
    throw new Error("give the token in OPERAD_TOKEN, or a file with --token-file or OPERAD_TOKEN_FILE");
  }
  return { url, token };
}

if (import.meta.main) {
  try {
    await runBridge({
      ...bridgeTarget(process.argv.slice(2), process.env),
      input: Bun.stdin.stream(),
      write: (line) => void process.stdout.write(`${line}\n`),
      error: (line) => void process.stderr.write(`${line}\n`),
    });
  } catch (error) {
    process.stderr.write(`operad mcp: ${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}
