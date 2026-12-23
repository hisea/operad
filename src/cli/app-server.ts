/**
 * Puts the server the desktop app carries where it runs from (ADR 0002 D10).
 * A release build of the app runs this with the Bun it carries, at its start,
 * and its `operad` script runs it before the command line:
 *
 *   bun src/cli/app-server.ts --from <the server folder in the app> [--into <folder>] [--lines]
 *
 * It copies the server to `<into>/<version>/`, whole or not at all; moves a
 * service installed from an app under its earlier name to the new one; points a
 * service installed from an app at the newer server and restarts it; removes
 * older copies nothing runs from, keeping one; and prints the program the app
 * runs `operad` with. A service that runs from anywhere else (a source
 * checkout) is never changed.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { compareServerVersions, isServerVersion, packagedServer, processCommands } from "../platform/packaged.ts";
import { writeFileAtomicSync } from "../platform/atomic-write.ts";
import { cloneTree } from "../platform/clone.ts";
import { isAlive } from "../platform/file-lock.ts";
import { messageOf } from "../platform/support.ts";
import { EARLIER_SERVICE_LABEL } from "./earlier-names.ts";
import { DEFAULT_SERVICE_LABEL, realServiceHost, serviceFilePath, type ServiceHost } from "./service.ts";

/** What the service of this machine runs. */
export type InstalledService =
  | { readonly kind: "none" }
  /** A copy this app (or an earlier one) made: its version, and whether it is whole. */
  | { readonly kind: "app"; readonly version: string; readonly whole: boolean }
  /** Anything else: a source checkout, or a service file that does not say. */
  | { readonly kind: "other"; readonly bun?: string | undefined; readonly script?: string | undefined };

export interface ServerChoice {
  /** The version of the copy to use; undefined when the service runs from somewhere else. */
  readonly version: string | undefined;
  /** The bundled server has to be copied first. */
  readonly copy: boolean;
  /** The service installed from an app has to be pointed at the version and restarted. */
  readonly repoint: boolean;
}

/**
 * Which copy of the server is used. `installed` are the versions of the whole
 * copies. A newer server, installed from a newer app, is left alone; a service
 * from anywhere else is left alone whatever its version.
 */
export function chooseServer(bundled: string, installed: readonly string[], service: InstalledService): ServerChoice {
  if (service.kind === "other") return { version: undefined, copy: false, repoint: false };
  if (service.kind === "app" && service.whole && compareServerVersions(service.version, bundled) >= 0) {
    return { version: service.version, copy: false, repoint: false };
  }
  const newest = [bundled, ...installed].reduce((best, one) => (compareServerVersions(one, best) > 0 ? one : best), bundled);
  return {
    version: newest,
    copy: newest === bundled && !installed.includes(bundled),
    repoint: service.kind === "app" && (service.version !== newest || !service.whole),
  };
}

/** The program of a copy: its own Bun and command line. */
export interface ServerProgram {
  readonly bun: string;
  readonly script: string;
}

export function programOf(folder: string): ServerProgram {
  return { bun: join(folder, "bun"), script: join(folder, "bin", "operad.ts") };
}

/**
 * A copy is whole when its `server.json` names the version of its folder and
 * its Bun is there: it got its name by one rename, and one that lost its
 * program since is made again.
 */
export function wholeCopy(into: string, version: string): boolean {
  const folder = join(into, version);
  return packagedServer(folder)?.version === version && existsSync(programOf(folder).bun);
}

function copies(into: string): string[] {
  return existsSync(into) ? readdirSync(into).filter((name) => isServerVersion(name)) : [];
}

const PARTIAL = /^\.partial-.*-(\d+)$/;

/** A folder being made beside the copies, named by the process that makes it. */
function partialName(into: string, what: string): string {
  return join(into, `.partial-${what}-${process.pid}`);
}

export interface CopyHooks {
  /** How the folder is cloned; a test makes it fail. */
  readonly clone?: ((from: string, to: string) => boolean) | undefined;
  /** Runs when the copy is written and not yet named: a test kills the process here. */
  readonly beforeRename?: ((partial: string) => void) | undefined;
}

/** Copies the server at `from` to `<into>/<version>/`, whole or not at all. */
export function installCopy(from: string, into: string, version: string, hooks: CopyHooks = {}): void {
  if (wholeCopy(into, version)) return;
  mkdirSync(into, { recursive: true });
  const partial = partialName(into, version);
  rmSync(partial, { recursive: true, force: true });
  // A clone takes a fraction of a second and no space; where there is none, every file is copied.
  if (!(hooks.clone ?? cloneTree)(from, partial)) {
    rmSync(partial, { recursive: true, force: true });
    cpSync(from, partial, { recursive: true, verbatimSymlinks: true });
  }
  // The system marks what a download unpacked; a copy the app made of its own files is not a download.
  if (process.platform === "darwin") Bun.spawnSync({ cmd: ["/usr/bin/xattr", "-dr", "com.apple.quarantine", partial], stdout: "ignore", stderr: "ignore" });
  hooks.beforeRename?.(partial);
  const target = join(into, version);
  // A folder of that name that is not whole was damaged after it was made.
  if (existsSync(target) && !wholeCopy(into, version)) {
    const aside = partialName(into, `damaged-${version}`);
    renameSync(target, aside);
    rmSync(aside, { recursive: true, force: true });
  }
  try {
    renameSync(partial, target);
  } catch (error) {
    // Another run named the same copy first.
    if (!wholeCopy(into, version)) throw error;
    rmSync(partial, { recursive: true, force: true });
  }
}

/**
 * Removes what is not needed: copies a dead process left half made, and copies
 * older than `current`, but the newest of them and any a process runs from.
 * Newer copies stay. Nothing older goes when the processes cannot be listed.
 */
export function pruneCopies(
  into: string,
  current: string,
  commands: readonly string[] | undefined,
  alive: (pid: number) => boolean = isAlive,
): void {
  if (!existsSync(into)) return;
  for (const name of readdirSync(into)) {
    const pid = PARTIAL.exec(name)?.[1];
    if (pid !== undefined && !alive(Number(pid))) rmSync(join(into, name), { recursive: true, force: true });
  }
  if (commands === undefined) return;
  const older = copies(into)
    .filter((version) => compareServerVersions(version, current) < 0)
    .sort((a, b) => compareServerVersions(b, a));
  const kept = older.find((version) => wholeCopy(into, version));
  for (const version of older) {
    if (version === kept) continue;
    const folder = `${join(into, version)}${sep}`;
    if (commands.some((command) => command.includes(folder))) continue;
    rmSync(join(into, version), { recursive: true, force: true });
  }
}

function unescapeXml(text: string): string {
  return text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");
}

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** The arguments a launchd service file runs; empty when it does not say. */
export function programArguments(plist: string): string[] {
  const list = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)?.[1] ?? "";
  return [...list.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((match) => unescapeXml(match[1] ?? ""));
}

/** What the service file at `plist` runs, seen from the copies in `into`. */
export function installedService(plist: string, into: string): InstalledService {
  if (!existsSync(plist)) return { kind: "none" };
  let words: string[];
  try {
    words = programArguments(readFileSync(plist, "utf8"));
  } catch {
    return { kind: "other" };
  }
  const script = words.find((word) => word.endsWith(`${sep}bin${sep}operad.ts`));
  const bun = words[0];
  if (script === undefined || bun === undefined) return { kind: "other" };
  if (script.startsWith(`${into}${sep}`)) {
    const version = script.slice(into.length + 1).split(sep)[0] ?? "";
    if (isServerVersion(version) && script === programOf(join(into, version)).script) {
      return { kind: "app", version, whole: wholeCopy(into, version) && existsSync(bun) };
    }
  }
  return { kind: "other", bun, script };
}

export interface PrepareOptions {
  /** The server folder inside the app. */
  readonly from: string;
  /** Where the copies go. */
  readonly into: string;
  readonly host: ServiceHost;
  readonly label: string;
  /** The label the service had before; unset when `label` is one of its own. */
  readonly replaces?: string | undefined;
  readonly serviceDir?: string | undefined;
  readonly commands?: (() => Promise<readonly string[] | undefined>) | undefined;
  /** Waits on the app's clock between two looks at a service that is being unloaded. */
  readonly wait?: ((ms: number) => Promise<void>) | undefined;
}

export interface Prepared extends ServerProgram {
  /** What the service of this machine runs; the app installs none over `other`. */
  readonly service: InstalledService["kind"];
  /** The service was started again on a newer server, so it may not answer yet. */
  readonly restarted: boolean;
}

/**
 * 30 seconds of looks: a server with tasks running takes a while to end their
 * commands and agents, and launchd kills one that takes longer than 20.
 */
const UNLOAD_TRIES = 300;
const UNLOAD_GAP_MS = 100;

/** Waits until the manager holds `name` no longer, and says whether it let go in time. */
async function unloaded(options: PrepareOptions, name: string): Promise<boolean> {
  const wait = options.wait ?? (async (ms: number) => Bun.sleep(ms));
  for (let attempt = 0; attempt < UNLOAD_TRIES; attempt += 1) {
    if ((await options.host.run(["launchctl", "print", name])).code !== 0) return true;
    await wait(UNLOAD_GAP_MS);
  }
  return (await options.host.run(["launchctl", "print", name])).code !== 0;
}

async function load(options: PrepareOptions, plist: string): Promise<void> {
  const started = await options.host.run(["launchctl", "bootstrap", `gui/${options.host.uid}`, plist]);
  if (started.code !== 0) throw new Error(`launchctl bootstrap failed: ${started.out.trim()}`);
}

function pointedAt(text: string, into: string, from: string, to: string): string {
  return text.replaceAll(escapeXml(`${join(into, from)}${sep}`), escapeXml(`${join(into, to)}${sep}`));
}

/**
 * Moves the service an app installed under the earlier label to the new one,
 * with the same home, port and PATH. The new file waits under a name that is
 * not loaded at login until the old service is gone, so there are never two to
 * load, and it stays until the new one is started: a run after a kill finds it
 * and finishes. A service that runs from anywhere else is left alone.
 * Undefined when there is nothing to move.
 */
async function moveEarlier(options: PrepareOptions, plist: string, bundled: string): Promise<Prepared | undefined> {
  const label = options.replaces;
  if (label === undefined) return undefined;
  const earlier = join(dirname(plist), `${label}.plist`);
  const waiting = `${plist}.moving`;
  if (!existsSync(earlier) && !existsSync(waiting)) return undefined;
  const source = existsSync(earlier) ? earlier : waiting;
  const service = installedService(source, options.into);
  if (service.kind !== "app") {
    if (service.kind === "other" && service.bun !== undefined && service.script !== undefined) {
      return { bun: service.bun, script: service.script, service: "other", restarted: false };
    }
    return undefined;
  }
  const installed = copies(options.into).filter((version) => wholeCopy(options.into, version));
  const version = chooseServer(bundled, installed, service).version ?? bundled;
  installCopy(options.from, options.into, version);
  const name = `gui/${options.host.uid}/${label}`;
  // A new service a person installed since is the one to keep.
  const replaced = existsSync(plist) && !existsSync(waiting);
  if (!replaced) {
    const text = readFileSync(source, "utf8").replace(`<string>${escapeXml(label)}</string>`, `<string>${escapeXml(options.label)}</string>`);
    writeFileAtomicSync(waiting, pointedAt(text, options.into, service.version, version));
  }
  if (existsSync(earlier)) {
    const out = await options.host.run(["launchctl", "bootout", name]);
    // Booting out what is not loaded fails too: what counts is whether it is still there.
    if (!(await unloaded(options, name))) throw new Error(`launchctl bootout ${name} failed: ${out.out.trim()}`);
    rmSync(earlier, { force: true });
  }
  if (replaced) return undefined;
  const next = `gui/${options.host.uid}/${options.label}`;
  writeFileAtomicSync(plist, readFileSync(waiting, "utf8"));
  await options.host.run(["launchctl", "bootout", next]);
  await unloaded(options, next);
  await load(options, plist);
  rmSync(waiting, { force: true });
  pruneCopies(options.into, version, await (options.commands ?? processCommands)());
  return { ...programOf(join(options.into, version)), service: "app", restarted: true };
}

/**
 * Points the service file at another copy and, when the service is loaded,
 * loads it again. Only the folder of the program changes: the home, port and
 * PATH stay as they were installed.
 */
async function repoint(options: PrepareOptions, plist: string, from: string, to: string): Promise<boolean> {
  const text = readFileSync(plist, "utf8");
  const next = pointedAt(text, options.into, from, to);
  const name = `gui/${options.host.uid}/${options.label}`;
  const loaded = (await options.host.run(["launchctl", "print", name])).code === 0;
  writeFileAtomicSync(plist, next);
  if (!loaded) return false;
  await options.host.run(["launchctl", "bootout", name]);
  await unloaded(options, name);
  await load(options, plist);
  return true;
}

/** Copies, repoints and prunes as the choice says, and says which program the app runs. */
export async function prepareServer(options: PrepareOptions): Promise<Prepared> {
  const bundled = packagedServer(options.from)?.version;
  if (bundled === undefined) throw new Error(`${options.from} holds no server`);
  mkdirSync(options.into, { recursive: true });
  const into = realpathSync(options.into);
  const at = { ...options, into };
  const plist = serviceFilePath(
    { platform: "darwin", label: options.label, serviceDir: options.serviceDir },
    options.host.userHome,
  );
  if (plist === undefined) throw new Error("the desktop app runs on a Mac");
  const moved = await moveEarlier(at, plist, bundled);
  if (moved !== undefined) return moved;
  const service = installedService(plist, into);
  if (service.kind === "other" && service.bun !== undefined && service.script !== undefined) {
    return { bun: service.bun, script: service.script, service: "other", restarted: false };
  }
  const installed = copies(into).filter((version) => wholeCopy(into, version));
  const choice = chooseServer(bundled, installed, service);
  // A service file that does not say what it runs: the bundled server answers the app's commands, and the file is left as it is.
  const version = choice.version ?? bundled;
  if (choice.copy || (choice.version === undefined && !installed.includes(bundled))) installCopy(options.from, into, version);
  const restarted = choice.repoint && service.kind === "app" ? await repoint(at, plist, service.version, version) : false;
  pruneCopies(into, version, await (options.commands ?? processCommands)());
  return { ...programOf(join(into, version)), service: service.kind, restarted };
}

/** Where the app keeps its server copies. */
export function serverCopies(userHome: string): string {
  return join(userHome, "Library", "Application Support", "io.operad.desktop", "server");
}

function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

/** `--lines` prints the Bun and the script on a line each, for the `operad` script; else one line of JSON. */
async function main(args: readonly string[]): Promise<number> {
  const from = option(args, "--from");
  if (from === undefined) {
    process.stderr.write("usage: app-server.ts --from <server folder> [--into <folder>] [--lines]\n");
    return 2;
  }
  const userHome = process.env.HOME ?? homedir();
  const prepared = await prepareServer({
    from: resolve(from),
    into: resolve(option(args, "--into") ?? serverCopies(userHome)),
    host: { ...realServiceHost(), userHome },
    label: process.env.OPERAD_SERVICE_LABEL ?? DEFAULT_SERVICE_LABEL,
    replaces: process.env.OPERAD_SERVICE_LABEL === undefined ? EARLIER_SERVICE_LABEL : undefined,
    serviceDir: process.env.OPERAD_SERVICE_DIR,
  });
  process.stdout.write(args.includes("--lines") ? `${prepared.bun}\n${prepared.script}\n` : `${JSON.stringify(prepared)}\n`);
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}
