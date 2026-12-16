/**
 * Finds the installed pi. The `pi` command on PATH is resolved to its package
 * directory and library entry; when there is no such command, the pi operad
 * installed in the home's plugin project is used. Installation, login probes
 * and model listing belonged to the old plugin interface and are not here.
 */

import { messageOf } from "../../platform/support.ts";
import { BUN_SCRIPT_FLAGS, findProgram, type CommandProgram } from "../../platform/index.ts";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, posix, resolve, sep, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "../../platform/support.ts";

/** The package the adapter uses. */
export const PI_PACKAGE = "@earendil-works/pi-coding-agent";

/** The version operad installs into the home. */
export const PI_VERSION = "1.7.0";

/** The oldest pi the worker's calls are written for. */
export const PI_FLOOR = "1.5.0";

/** The command looked up on PATH when none is configured. */
export const DEFAULT_PI_COMMAND = "pi";

/** pi could not be found, or is not one the worker can use; the message says why. */
export class PiInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PiInstallError";
  }
}

/** The pi is there, and the person has to upgrade it first. */
export class PiTooOldError extends PiInstallError {
  constructor(message: string) {
    super(message);
    this.name = "PiTooOldError";
  }
}

/** Where a pi lives and what it is. */
export interface PiInstall {
  readonly command: string;
  readonly args: readonly string[];
  readonly realPath: string;
  readonly dir: string;
  readonly version: string;
  readonly entry: string;
}

export interface FindPiOptions {
  readonly path?: string | undefined;
  readonly cwd?: string | undefined;
  readonly floor?: string | undefined;
  readonly home?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly realpath?: ((path: string) => string) | undefined;
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function parseVersion(version: string): readonly number[] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  if (match === null) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Negative, zero or positive as `a` is below, equal to or above `b`. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === undefined || right === undefined) {
    throw new PiInstallError(`not a version: ${left === undefined ? a : b}`);
  }
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** `exports["."]` as a file path relative to the package; undefined if none. */
export function entryOf(exportsField: unknown): string | undefined {
  const pick = (value: unknown): string | undefined => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = pick(item);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (isRecord(value)) {
      for (const key of ["import", "bun", "default"]) {
        if (key in value) {
          const found = pick(value[key]);
          if (found !== undefined) return found;
        }
      }
    }
    return undefined;
  };
  if (typeof exportsField === "string" || Array.isArray(exportsField)) return pick(exportsField);
  if (isRecord(exportsField)) {
    if ("." in exportsField) return pick(exportsField["."]);
    return pick(exportsField);
  }
  return undefined;
}

/** The home's Bun project, where operad installs a plugin's package. */
const HOME_PLUGIN_PROJECT = "plugins";

/** The package directory operad installs into the home's Bun project. */
export function homePiPackageDir(home: string): string {
  return join(home, HOME_PLUGIN_PROJECT, "node_modules", PI_PACKAGE);
}

/** True when there is a pi to look at: the command on PATH, or the home's install. */
export function piPresent(home: string, path: string = process.env.PATH ?? ""): boolean {
  return (
    findProgram(DEFAULT_PI_COMMAND, { path, cwd: process.cwd() }) !== undefined ||
    existsSync(join(homePiPackageDir(home), "package.json"))
  );
}

function programOf(packageDir: string): string {
  const path = join(packageDir, "package.json");
  const declared = readJson(path)?.bin;
  const relative = typeof declared === "string" ? declared : isRecord(declared) ? declared.pi : undefined;
  if (typeof relative !== "string" || !existsSync(join(packageDir, relative))) {
    throw new PiInstallError(`${path}: bin names no pi program in the package`);
  }
  return join(packageDir, relative);
}

function installAt(packageDir: string, floor: string): Pick<PiInstall, "dir" | "version" | "entry"> {
  const manifest = readJson(join(packageDir, "package.json"));
  if (manifest === undefined || manifest.name !== PI_PACKAGE) {
    throw new PiInstallError(`${packageDir} is not a ${PI_PACKAGE} package`);
  }
  const version = manifest.version;
  if (typeof version !== "string" || parseVersion(version) === undefined) {
    throw new PiInstallError(`${join(packageDir, "package.json")}: version is missing or not a version`);
  }
  if (compareVersions(version, floor) < 0) {
    throw new PiTooOldError(
      `pi ${version} at ${packageDir} is older than the floor ${floor}; upgrade pi (${PI_PACKAGE} ${floor} or newer)`,
    );
  }
  const relative = entryOf(manifest.exports);
  if (relative === undefined) {
    throw new PiInstallError(`${join(packageDir, "package.json")}: exports["."] names no file`);
  }
  const entry = resolve(packageDir, relative);
  if (!entry.startsWith(packageDir + sep) || !existsSync(entry)) {
    throw new PiInstallError(`${join(packageDir, "package.json")}: exports["."] names ${relative}, which is not a file in the package`);
  }
  return { dir: packageDir, version, entry };
}

/** The pi operad installed in the home, or undefined when the home has none. */
export function findHomePi(home: string, floor: string = PI_FLOOR): PiInstall | undefined {
  const dir = homePiPackageDir(home);
  const manifest = readJson(join(dir, "package.json"));
  if (manifest === undefined || manifest.name !== PI_PACKAGE) return undefined;
  const install = installAt(dir, floor);
  return { command: process.execPath, args: [...BUN_SCRIPT_FLAGS, programOf(dir)], realPath: dir, ...install };
}

/** What runs `command` where `findPi` could not describe it. */
export function unfoundCommand(command: string, options: FindPiOptions = {}): Pick<PiInstall, "command" | "args"> {
  const found = findProgram(command, {
    platform: options.platform,
    path: options.path,
    cwd: options.cwd,
  });
  if (found === undefined) return { command, args: [] };
  return { command: found.argv[0] ?? found.path, args: found.argv.slice(1) };
}

function wordsOf(program: CommandProgram, command: string): Pick<PiInstall, "command" | "args"> {
  if (program.argv.length > 1 || program.path !== command) {
    return { command: program.argv[0] ?? program.path, args: program.argv.slice(1) };
  }
  return { command: program.path, args: [] };
}

/** Finds the installed pi and checks its version against the floor. */
export function findPi(command: string = DEFAULT_PI_COMMAND, options: FindPiOptions = {}): PiInstall {
  const floor = options.floor ?? PI_FLOOR;
  const program = findProgram(command, {
    platform: options.platform,
    path: options.path,
    cwd: options.cwd,
  });
  if (program === undefined) {
    if (command === DEFAULT_PI_COMMAND && options.home !== undefined) {
      const install = findHomePi(options.home, floor);
      if (install !== undefined) return install;
    }
    throw new PiInstallError(
      `no ${command === DEFAULT_PI_COMMAND ? "pi command" : `"${command}"`} was found on PATH` +
        (options.home === undefined ? "" : " and the home has no pi installed") +
        `; pi needs ${PI_PACKAGE} ${floor} or newer installed (bun add -g ${PI_PACKAGE}, or npm i -g ${PI_PACKAGE})`,
    );
  }
  const realPath = program.path;
  let real: string;
  try {
    real = (options.realpath ?? realpathSync)(realPath);
  } catch (error) {
    throw new PiInstallError(`${realPath}: ${messageOf(error)}`);
  }
  let dir = dirname(real);
  let packageDir: string | undefined;
  for (;;) {
    const candidate = readJson(join(dir, "package.json"));
    if (candidate !== undefined && candidate.name === PI_PACKAGE) {
      packageDir = dir;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (packageDir === undefined) {
    throw new PiInstallError(
      `${command} resolves to ${real}, which is not inside a ${PI_PACKAGE} package ` +
        `(a shell wrapper cannot be followed); set the pi "command" setting to the package's bin`,
    );
  }
  const base = program.path === command ? program : { ...program, path: command };
  return { ...wordsOf(program, base.path), realPath: real, ...installAt(packageDir, floor) };
}

/** One word as a person's shell reads it: POSIX quoting. */
function shellWord(text: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, "'\\''")}'`;
}

/** The command a person runs to log in to a provider with pi itself. */
export function signInCommandFor(
  provider: string | undefined,
  command: string = DEFAULT_PI_COMMAND,
  options: FindPiOptions = {},
): string {
  const pi = findPi(command, options);
  const typed = [pi.command, ...pi.args].map(shellWord).join(" ");
  return provider === undefined ? typed : `${typed} auth login ${shellWord(provider)}`;
}

/** The library's own module type, for the call sites. */
export type PiLibrary = typeof import("@earendil-works/pi-coding-agent");

/** pi's own table of the model each provider starts with. */
export async function loadPiDefaultModels(install: PiInstall): Promise<Readonly<Record<string, unknown>>> {
  try {
    const url = new URL("./core/model-resolver.js", pathToFileURL(install.entry));
    const found: unknown = await import(url.href);
    const table = isRecord(found) ? found["defaultModelPerProvider"] : undefined;
    return isRecord(table) ? table : {};
  } catch {
    return {};
  }
}

/** Loads the library file of an install with a dynamic import. */
export async function loadPi(install: PiInstall): Promise<PiLibrary> {
  return (await import(pathToFileURL(install.entry).href)) as PiLibrary;
}

// Keep path helpers referenced for the platform shape on every system.
void posix;
void win32;
