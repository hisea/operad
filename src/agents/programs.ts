// The program each agent starts; undefined for one that runs inside the server.

import { homedir } from "node:os";
import { posix } from "node:path";
import { findProgram, type CommandProgram } from "../platform/command-program.ts";
import { usualServiceFolders } from "../platform/service.ts";

export const AGENT_PROGRAMS: Readonly<Record<string, string | undefined>> = {
  claude: "claude",
  codex: "codex",
  grok: "grok",
  agy: "agy",
  radian: "radian",
  pi: undefined,
  fake: undefined,
};

// The PATH an agent's program is looked up on: the given PATH, then the usual folders of the person's home, so a
// service with a short PATH still finds a program installed after it started.
export function agentSearchPath(
  path: string,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
  folders: readonly string[] = usualServiceFolders(home, platform),
): string {
  const separator = platform === "win32" ? ";" : ":";
  return [
    ...path.split(separator),
    ...folders,
    ...(platform === "win32" ? [] : [posix.join(home, ".pi", "agent", "bin")]),
  ]
    .filter((part, at, all) => part.length > 0 && all.indexOf(part) === at)
    .join(separator);
}

export interface FindAgentProgramOptions {
  readonly path?: string | undefined;
  readonly home?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly cwd?: string | undefined;
  readonly folders?: readonly string[] | undefined;
}

// The program of one agent, looked up on the agent search path.
export function findAgentProgram(agent: string, options: FindAgentProgramOptions = {}): CommandProgram | undefined {
  const platform = options.platform ?? process.platform;
  const name = AGENT_PROGRAMS[agent];
  if (name === undefined) return undefined;
  const path = agentSearchPath(
    options.path ?? process.env.PATH ?? "",
    options.home ?? homedir(),
    platform,
    options.folders,
  );
  return findProgram(name, {
    platform,
    path,
    cwd: options.cwd ?? process.cwd(),
  });
}
