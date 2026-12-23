/**
 * A worker node's way over to its service's new name. The node takes the
 * server's version and its service of the earlier name starts it, so the
 * daemon moves itself: from inside the old service it puts the new one in
 * place and has the manager start it, and the new one removes the old files.
 * At every step one of the two starts at boot, and the folder's lock keeps a
 * second daemon from running. It runs on a worker node: no packages.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EARLIER_NODE_SERVICE_LABEL } from "./earlier-names.ts";
import {
  copyDropIns,
  launchAgentText,
  removeEarlierService,
  serviceFilePath,
  systemdUnitText,
  unitName,
  type ServiceHost,
  type ServiceSpec,
} from "./service.ts";

/** The label of the daemon's service. */
export const NODE_SERVICE_LABEL = "io.operad.node";

/**
 * The label of the node service that runs this process, new or earlier;
 * undefined when a person started it. launchd says it in the environment,
 * systemd in the process's control group.
 */
export function runningService(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  cgroup: () => string = () => readFileSync("/proc/self/cgroup", "utf8"),
): string | undefined {
  const labels = [NODE_SERVICE_LABEL, EARLIER_NODE_SERVICE_LABEL];
  if (platform === "darwin") return labels.find((label) => env.XPC_SERVICE_NAME === label);
  if (platform !== "linux") return undefined;
  let groups: string[];
  try {
    groups = cgroup().split("\n");
  } catch {
    return undefined;
  }
  return labels.find((label) => {
    const unit = unitName(label);
    return groups.some((line) => {
      const slash = line.lastIndexOf("/");
      if (slash < 0) return false;
      const last = line.slice(slash + 1);
      return last === unit || last === `_${unit}`;
    });
  });
}

export interface NodeMove {
  /** The service under its new name, with `replaces` the earlier one. */
  readonly spec: ServiceSpec;
  readonly host: ServiceHost;
  readonly dir: string;
  /** The server the node joined, for the command a person runs when the move fails. */
  readonly server: string;
  /** What `runningService` found. */
  readonly running: string | undefined;
  readonly log: (line: string) => void;
  /** Whether the daemon was told to stop: the manager is then ending the earlier service. */
  readonly stopping: () => boolean;
}

async function must(host: ServiceHost, command: readonly string[]): Promise<void> {
  const done = await host.run(command);
  if (done.code !== 0) throw new Error(`${command.join(" ")} failed: ${done.out.trim()}`);
}

/** Whether the service file runs a daemon of this folder. */
function runsFolder(text: string | undefined, dir: string): boolean {
  if (text === undefined) return false;
  const xml = dir.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const quoted = dir.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return [`<string>${xml}</string>`, `--dir ${dir}\n`, `--dir "${quoted}"\n`].some((part) => text.includes(part));
}

async function goOver(move: NodeMove, earlier: string): Promise<void> {
  const { spec, host } = move;
  const path = serviceFilePath(spec, host.userHome);
  if (path === undefined) throw new Error(`no service for ${spec.platform}`);
  if (spec.platform === "darwin") {
    const domain = `gui/${host.uid}`;
    // A load left by a move that was cut short would make the bootstrap fail.
    await host.run(["launchctl", "bootout", `${domain}/${spec.label}`]);
    host.write(path, launchAgentText(spec), "utf8");
    try {
      await must(host, ["launchctl", "bootstrap", domain, path]);
    } catch (error) {
      host.remove(path);
      throw error;
    }
    try {
      // This ends the daemon; the new service's starts once the folder's lock is free.
      await must(host, ["launchctl", "bootout", `${domain}/${earlier}`]);
    } catch (error) {
      // The command may be ended with the daemon it was asked to end: the move is under way then.
      if (move.stopping()) return;
      // Two must not stay loaded on one folder: the new one goes again.
      await host.run(["launchctl", "bootout", `${domain}/${spec.label}`]);
      host.remove(path);
      throw error;
    }
    return;
  }
  copyDropIns(spec, host);
  host.write(path, systemdUnitText({ ...spec, conflicts: earlier }), "utf8");
  await must(host, ["systemctl", "--user", "daemon-reload"]);
  await must(host, ["systemctl", "--user", "enable", unitName(spec.label)]);
  // Without `--now` the earlier one runs on: it is this process.
  await must(host, ["systemctl", "--user", "disable", unitName(earlier)]);
  try {
    // The new unit conflicts with the earlier one, so the manager ends this daemon first.
    await must(host, ["systemctl", "--user", "start", "--no-block", unitName(spec.label)]);
  } catch (error) {
    if (move.stopping()) return;
    await host.run(["systemctl", "--user", "enable", unitName(earlier)]);
    await host.run(["systemctl", "--user", "disable", unitName(spec.label)]);
    throw error;
  }
}

/**
 * Under the earlier service: moves to the new one ("moved"), or stays on the
 * old one and says the command that moves it. Under the new one: removes what
 * is left of the earlier one. A daemon a person started changes nothing.
 */
export async function moveNodeService(move: NodeMove): Promise<"go" | "moved"> {
  const { spec, host, dir, log } = move;
  const earlier = spec.replaces;
  if (earlier === undefined || move.running === undefined) return "go";
  const path = serviceFilePath(spec, host.userHome);
  const old = serviceFilePath({ ...spec, label: earlier }, host.userHome);
  if (path === undefined || old === undefined) return "go";
  try {
    if (move.running === earlier) {
      if (!runsFolder(host.read(old), dir)) return "go";
      log(`moving from the service ${earlier} to ${spec.label}`);
      await goOver(move, earlier);
      return "moved";
    }
    // Another folder's service of the earlier name is not this daemon's to remove.
    const ours = host.exists(old) ? runsFolder(host.read(old), dir) : runsFolder(host.read(path), dir);
    if (move.running === spec.label && ours) {
      const kept = await removeEarlierService(spec, host);
      if (kept !== undefined) log(kept);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const command = `${process.execPath} ${join(dir, "current", "bin", "operad.ts")} node join ${move.server} --dir ${dir}`;
    log(`could not move to the service ${spec.label} (${reason}); to move it, run: ${command}`);
  }
  return "go";
}
