/**
 * The agents a worker node has (ADR 0002 D8): where claude is, and which
 * version of claude and of pi the daemon names when it says hello. Each is
 * found as a run of it finds it.
 */

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname } from "node:path";
import { findPi } from "../agents/pi/pi-install.ts";
import { withoutAccountNames } from "../agents/worker/environment.ts";
import type { NodeAgentName } from "../agents/adapter.ts";
import { findProgram } from "../platform/command-program.ts";
import { existingServiceFolders, servicePath } from "./service.ts";

/** The agents a node has, each with its version. */
export type NodeAgentVersions = Readonly<Partial<Record<NodeAgentName, string>>>;

/** Said for a version that cannot be read. */
export const UNKNOWN_VERSION = "unknown";

/**
 * The PATH claude is looked for on and runs with: the daemon's own, then the
 * usual folders of the person's home that exist, which the PATH of a service
 * has none of.
 */
export function claudePath(
  path: string,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
  exists: (folder: string) => boolean = existsSync,
): string {
  return servicePath(path, "", existingServiceFolders(home, platform, exists), platform, true);
}

/** The real path of the claude on `path`, or undefined when there is none. */
export function findNodeClaude(path: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const found = findProgram("claude", { platform, path, cwd: process.cwd() });
  return found === undefined ? undefined : realpathSync(found.path);
}

async function claudeVersion(command: string, path: string, signal: AbortSignal): Promise<string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
  try {
    const child = Bun.spawn({
      cmd: [command, "--version"],
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...withoutAccountNames(env), PATH: path, DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" },
      signal,
    });
    const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return (code === 0 ? /\d+\.\d+\.\d+[\w.+-]*/.exec(out)?.[0] : undefined) ?? UNKNOWN_VERSION;
  } catch {
    return UNKNOWN_VERSION;
  }
}

function piVersion(home: string, path: string): string | undefined {
  try {
    return findPi(undefined, { home, path }).version;
  } catch {
    return undefined;
  }
}

/** What the agents are looked for in; a test says, so that no program of its machine is found. */
export interface NodeMachine {
  readonly path: string;
  readonly home: string;
  readonly exists: (folder: string) => boolean;
  /** The folder of the node's bun, which is on the PATH of every run. */
  readonly bun: string;
}

/** What this node has now. `dir` is the daemon's folder, whose plugin project may hold a pi. */
export async function nodeAgentVersions(
  dir: string,
  signal: AbortSignal,
  machine: NodeMachine = { path: process.env.PATH ?? "", home: homedir(), exists: existsSync, bun: dirname(process.execPath) },
): Promise<NodeAgentVersions> {
  const path = claudePath(machine.path, machine.home, process.platform, machine.exists);
  const claude = findNodeClaude(path);
  const pi = piVersion(dir, [machine.bun, machine.path].join(delimiter));
  return {
    ...(claude === undefined ? {} : { claude: await claudeVersion(claude, path, signal) }),
    ...(pi === undefined ? {} : { pi }),
  };
}
