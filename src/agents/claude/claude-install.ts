/**
 * Finds the user's own `claude` command, never bundled. Only the lookup the
 * session needs is kept here; installation checks and sign-in probes belonged
 * to the old plugin interface.
 */

import { realpathSync } from "node:fs";
import { findProgram, type CommandProgram } from "../../platform/index.ts";

/** The command looked up on PATH when none is configured. */
export const DEFAULT_CLAUDE_COMMAND = "claude";

/** claude could not be found; the message says what to do. */
export class ClaudeNotFoundError extends Error {
  constructor(command: string) {
    super(
      `no \`${command}\` command was found; install claude first (https://code.claude.com) or set the command setting to its path`,
    );
    this.name = "ClaudeNotFoundError";
  }
}

function whichClaude(command: string | undefined, path: string | undefined): CommandProgram {
  const wanted = command ?? DEFAULT_CLAUDE_COMMAND;
  const found = findProgram(wanted, {
    platform: process.platform,
    path: path ?? "",
    cwd: process.cwd(),
  });
  if (found === undefined) throw new ClaudeNotFoundError(wanted);
  return found;
}

/** The real path of the claude command: a name looked up on `path`, or a path. */
export function findClaude(command: string | undefined, path: string | undefined = process.env.PATH): string {
  return realpathSync(whichClaude(command, path).path);
}
