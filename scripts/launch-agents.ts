/**
 * The LaunchAgents the tests load (`io.operad.test.*`), for the test that loads
 * one and for the check. Nothing here unloads a label outside that prefix.
 */

import { existsSync } from "node:fs";
import { dirname, sep } from "node:path";

export const TEST_AGENT_PREFIX = "io.operad.test.";

export type Launchctl = (args: readonly string[]) => { readonly code: number; readonly out: string };

export const runLaunchctl: Launchctl = (args) => {
  const done = Bun.spawnSync({ cmd: ["launchctl", ...args], stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { code: done.exitCode, out: `${done.stdout.toString()}${done.stderr.toString()}` };
};

export interface TestAgent {
  readonly label: string;
  /** The file it was loaded from, when launchd names one. */
  readonly plist?: string | undefined;
}

export function loadedTestAgents(launchctl: Launchctl, uid: number): TestAgent[] {
  const listed = launchctl(["list"]);
  if (listed.code !== 0) throw new Error(`launchctl list failed: ${listed.out.trim()}`);
  const agents: TestAgent[] = [];
  for (const line of listed.out.split("\n")) {
    const label = line.split("\t")[2];
    if (label === undefined || !label.startsWith(TEST_AGENT_PREFIX)) continue;
    const shown = launchctl(["print", `gui/${uid}/${label}`]);
    // Gone between the list and the print.
    if (shown.code !== 0) continue;
    agents.push({ label, plist: /^\s*path = (\/.+\.plist)$/m.exec(shown.out)?.[1] });
  }
  return agents;
}

/** Unloads one test agent; one that is not loaded is left as it is. */
export function unloadTestAgent(label: string, launchctl: Launchctl, uid: number): void {
  if (!label.startsWith(TEST_AGENT_PREFIX)) throw new Error(`not a test agent: ${label}`);
  launchctl(["bootout", `gui/${uid}/${label}`]);
}

/**
 * Unloads the test agents whose plist folder no longer exists: a run that was
 * killed left them. An agent whose folder exists may belong to a running test.
 */
export function unloadOrphanAgents(
  launchctl: Launchctl,
  uid: number,
  exists: (path: string) => boolean = existsSync,
): string[] {
  const orphans = loadedTestAgents(launchctl, uid).filter(
    (agent) => agent.plist !== undefined && !exists(dirname(agent.plist)),
  );
  for (const agent of orphans) unloadTestAgent(agent.label, launchctl, uid);
  return orphans.map((agent) => agent.label);
}

/**
 * The loaded agents a run answers for: those loaded from its scratch folder,
 * and those nothing owns any more. Another check running on the same Mac has
 * its agent's folder elsewhere, so it is not counted.
 */
export function agentsLeftBy(
  agents: readonly TestAgent[],
  scratch: string,
  exists: (path: string) => boolean = existsSync,
): TestAgent[] {
  return agents.filter(
    (agent) => agent.plist === undefined || agent.plist.startsWith(`${scratch}${sep}`) || !exists(dirname(agent.plist)),
  );
}
