/**
 * Packages the desktop app (`desktop/app`) as a signed macOS app and its
 * update archive, from a commit of the repository (HEAD by default):
 *
 *   bun scripts/desktop-package.ts --sign <identity> [--commit <rev>] [--out <dir>] [--repo <dir>]
 *       [--release [--bun <file>] [--tailscale <dylib>]]
 *   bun scripts/desktop-package.ts set-key <updater .pub file> [--repo <dir>]
 *
 * `--sign` is a code signing identity, "Developer ID Application: …", or `-`
 * to sign ad hoc (tests). The app is copied from the commit with `git archive`
 * into `<out>/build` (kept between runs: nsh keeps its Rust build there), its
 * version set to `<major>.<minor>.<build>` of `desktop/app/nsh.json` with the
 * commit count as the build number (nsh's updater compares versions only, so
 * the build number must be part of it), and the PATH it runs `operad` with
 * stored in `app/launchpath.ts` (the folders of this machine's `operad` and
 * `bun` before the system's: opened from Finder, the app's own PATH has
 * neither). `nsh package --target macos` packages it into `<out>`
 * (default `dist/desktop`, ignored by git); the app is signed again with the
 * Hardened Runtime, its signature checked (`codesign --verify --deep --strict`,
 * the runtime flag on, no `get-task-allow`), and its update archive written
 * again from the signed app and checked once unpacked.
 *
 * `--release` makes the app a person downloads (ADR 0002 D10, Apple Silicon
 * only): it stores no PATH, carries the server with a pinned Bun in its
 * Resources (`desktop-release.ts`), and nothing of this machine. `--bun` gives
 * that Bun from a file instead of its download, `--tailscale` the built
 * library instead of the repository's. A release looks for a newer one at the
 * GitHub releases of operad, not at a server: its updater names that address,
 * takes none from the app's code, and takes no code packages.
 *
 * `set-key` writes the updater's public key into `desktop/app/nsh.json`: the
 * key that signs the update manifest and certifies the code packages.
 *
 * It uploads nothing and installs nothing.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, posix, resolve } from "node:path";
import { homedir } from "node:os";
import { addServer, buildEnvironment, releaseProblems, signServer, sizeReport, stageServer } from "./desktop-release.ts";
import { RELEASE_FEED_URL } from "./release-cask.ts";

export const REPO_ROOT = resolve(import.meta.dir, "..");
/** The app's folder in the repository. */
export const APP_FOLDER = "desktop/app";
/** The folders of `desktop/` the app is not built from; every other one is staged. */
export const UNBUILT_FOLDERS: readonly string[] = [
  "desktop/chat-check",
  "desktop/design",
  "desktop/operad-path-check",
  "desktop/research",
  "desktop/scripts",
  "desktop/test",
];
/**
 * The files of the app's folders that only tests use: the tests, and in
 * `desktop/app/` the pages they drive (`*-check.tsx`) and their helpers. They
 * are no part of the app, and may import from a folder that is not staged.
 */
const TEST_ONLY_FILE = /\.test\.tsx?$|^desktop\/app\/(?:[^/]*-check\.tsx|check-harness\.ts|test-app\.ts)$/;

/**
 * Whether the app is built from a file of the repository: what is staged, looked
 * at for missing imports, and published when it changes.
 */
export function isStagedFile(file: string): boolean {
  return file.startsWith("desktop/") && !UNBUILT_FOLDERS.some((folder) => file.startsWith(`${folder}/`)) && !TEST_ONLY_FILE.test(file);
}
/** The system's folders, after those of `operad` and `bun`, on the PATH the app runs `operad` with. */
export const SYSTEM_PATH: readonly string[] = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a command and returns its output; it never throws for a failed exit. */
export function runCommand(cmd: readonly string[], options: { readonly cwd?: string; readonly env?: Record<string, string> } = {}): CommandResult {
  const done = Bun.spawnSync({
    cmd: [...cmd],
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: { ...process.env, ...(options.env ?? {}) },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: done.exitCode, stdout: done.stdout.toString(), stderr: done.stderr.toString() };
}

/** Runs a command, throwing with its output when it fails. */
export function mustRun(cmd: readonly string[], options: { readonly cwd?: string; readonly env?: Record<string, string> } = {}): string {
  const done = runCommand(cmd, options);
  if (done.code !== 0) {
    throw new Error(`${cmd.slice(0, 2).join(" ")} failed (${done.code}): ${(done.stderr || done.stdout).trim()}`);
  }
  return done.stdout;
}

/** The version the packaged app carries: the major and minor of `nsh.json`'s version and the build number. */
export function appVersion(version: string, build: number): string {
  const match = /^(\d+)\.(\d+)\.\d+$/.exec(version);
  if (match === null) throw new Error(`desktop/app/nsh.json: version "${version}" is not major.minor.patch`);
  if (!Number.isInteger(build) || build < 1) throw new Error(`the build number ${build} is not a positive whole number`);
  return `${match[1]}.${match[2]}.${build}`;
}

/**
 * The PATH the packaged app runs `operad` with: the folders of `operad` and
 * `bun` as found here (`operad` is a Bun script and needs `bun` on its PATH),
 * then the system's. Relative or empty folders are left out.
 */
export function launchPath(found: { readonly operad?: string | undefined; readonly bun?: string | undefined }): string {
  const folders: string[] = [];
  for (const program of [found.operad, found.bun]) {
    if (program === undefined || !program.startsWith("/")) continue;
    folders.push(dirname(program));
  }
  folders.push(...SYSTEM_PATH);
  return [...new Set(folders)].join(":");
}

/**
 * The source of `app/launchpath.ts` in the packaged copy: the PATH the app
 * runs `operad` with (`desktop/src/logic/launchpath.ts`).
 */
export function launchPathModule(path: string | undefined): string {
  return `// Written by scripts/desktop-package.ts when the app was packaged.\nexport const LAUNCH_PATH: string | undefined = ${path === undefined ? "undefined" : JSON.stringify(path)};\n`;
}

/** The programs a packaged app runs, as this machine's PATH finds them. */
export function foundPrograms(): { readonly operad: string | undefined; readonly bun: string | undefined } {
  return { operad: Bun.which("operad") ?? undefined, bun: Bun.which("bun") ?? process.execPath };
}

export type NshConfig = Record<string, unknown>;

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** `nsh.json` as it is packaged: its version and build. */
export function stagedConfig(config: NshConfig, options: { readonly version: string; readonly build: number }): NshConfig {
  return { ...config, version: options.version, build: options.build };
}

/** Why `nsh.json` cannot make an app that updates itself, or undefined when it can. */
export function updaterProblem(config: NshConfig): string | undefined {
  const updater = objectOf(config["updater"]);
  if (typeof updater["publicKey"] !== "string" || updater["publicKey"] === "") {
    return "desktop/app/nsh.json has no updater.publicKey: run `bun scripts/desktop-package.ts set-key <updater .pub file>` first";
  }
  return undefined;
}

/** `nsh.json` with the updater's public key: it checks the manifest, and is the root that certifies code packages. */
export function withUpdaterKey(config: NshConfig, publicKey: string): NshConfig {
  const key = publicKey.trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(key)) throw new Error("the file does not hold an nsh public key (`nsh keygen`'s .pub)");
  return {
    ...config,
    updater: {
      source: "runtime",
      allowHttp: true,
      publicKey: key,
      packages: { roots: [key], source: "runtime", allowHttp: true },
    },
  };
}

/**
 * A release's `nsh.json`: its updater looks at the GitHub releases and takes
 * only a manifest signed with the app's key. With `url` and no `source`, nsh
 * lets the app's code name no other address; without `packages`, it runs none.
 */
export function withReleaseFeed(config: NshConfig): NshConfig {
  return { ...config, updater: { url: RELEASE_FEED_URL, publicKey: objectOf(config["updater"])["publicKey"] } };
}

/** The source of `app/releasebuild.ts` in the packaged copy. */
export function releaseBuildModule(release: boolean): string {
  return `// Written by scripts/desktop-package.ts when the app was packaged.\nexport const RELEASE_BUILD: boolean = ${release};\n`;
}

/** The full commit of `rev`, and its build number: how many commits lead to it. */
export function commitOf(repo: string, rev: string): { readonly sha: string; readonly build: number } {
  const sha = mustRun(["git", "-C", repo, "rev-parse", "--verify", `${rev}^{commit}`]).trim();
  const build = Number(mustRun(["git", "-C", repo, "rev-list", "--count", sha]).trim());
  return { sha, build };
}

/** `desktop/app/nsh.json` at a commit. */
export function configAt(repo: string, sha: string): NshConfig {
  const text = mustRun(["git", "-C", repo, "show", `${sha}:${APP_FOLDER}/nsh.json`]);
  return objectOf(JSON.parse(text));
}

/**
 * Copies the app's folders at `sha` into `build`, leaving nsh's own folders
 * (`.nsh`, `target`) there so its Rust build is kept between runs.
 */
export function stageCommit(repo: string, sha: string, build: string): void {
  const fresh = mkdtempSync(join(tmpdir(), "operad-desktop-stage-"));
  try {
    const archive = join(fresh, "desktop.tar");
    const present = mustRun(["git", "-C", repo, "ls-tree", "-z", "--name-only", sha, "desktop/"]).split("\0");
    const entries = present.filter((entry) => entry !== "" && !UNBUILT_FOLDERS.includes(entry));
    mustRun(["git", "-C", repo, "archive", "--format=tar", "-o", archive, sha, "--", ...entries]);
    const tree = join(fresh, "tree");
    mkdirSync(tree);
    mustRun(["tar", "-xf", archive, "-C", tree]);
    for (const file of desktopFiles(tree)) {
      if (!isStagedFile(file)) rmSync(join(tree, file));
    }
    mkdirSync(build, { recursive: true });
    mustRun(["rsync", "-a", "--delete", "--exclude", ".nsh/", "--exclude", "target/", `${tree}/`, `${build}/`]);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}

const SOURCE_FILE = /\.(ts|tsx)$/;
const RELATIVE_IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g;
const RESOLVED_ENDINGS: readonly string[] = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/** The files under `root`'s `desktop/`, named from `root` with `/`; nsh's own folders and packages are left out. */
export function desktopFiles(root: string, folder = "desktop"): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    if (entry.name === ".nsh" || entry.name === "target" || entry.name === "node_modules") continue;
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) files.push(...desktopFiles(root, path));
    else files.push(path);
  }
  return files;
}

/**
 * What an app made of `files` (named as `desktopFiles` names them) misses: the
 * icon its `nsh.json` names, and every file a relative import of its sources
 * names. Empty when nothing is missing.
 */
export function missingFiles(files: readonly string[], read: (file: string) => string): string[] {
  const present = new Set(files);
  const problems: string[] = [];
  const icon = objectOf(JSON.parse(read(`${APP_FOLDER}/nsh.json`)))["icon"];
  if (typeof icon === "string" && !present.has(posix.join(APP_FOLDER, icon))) problems.push(`nsh.json names the icon ${icon}, which is not staged`);
  for (const file of files) {
    if (!SOURCE_FILE.test(file)) continue;
    for (const match of read(file).matchAll(RELATIVE_IMPORT)) {
      const target = posix.join(posix.dirname(file), match[1] ?? "");
      if (!RESOLVED_ENDINGS.some((ending) => present.has(`${target}${ending}`))) {
        problems.push(`${file.slice("desktop/".length)} imports ${match[1] ?? ""}, which is not staged`);
      }
    }
  }
  return problems;
}

/** What a staged app (the `desktop/app` of a staged tree) misses, as `missingFiles` finds it. */
export function stagedProblems(staged: string): string[] {
  const root = resolve(staged, "..", "..");
  return missingFiles(desktopFiles(root), (file) => readFileSync(join(root, file), "utf8"));
}

/** What is wrong with a packaged app's signature; empty when it is sound. */
export function signatureProblems(app: string): string[] {
  const problems: string[] = [];
  const verified = runCommand(["codesign", "--verify", "--deep", "--strict", "--verbose=2", app]);
  if (verified.code !== 0) problems.push(`codesign --verify failed: ${(verified.stderr || verified.stdout).trim()}`);
  const shown = runCommand(["codesign", "-dv", "--verbose=4", app]);
  const flags = /flags=0x[0-9a-f]+\(([^)]*)\)/.exec(shown.stderr)?.[1] ?? "";
  if (!flags.split(",").includes("runtime")) problems.push(`the Hardened Runtime is off (flags: ${flags || "none"})`);
  const entitlements = runCommand(["codesign", "-d", "--entitlements", "-", app]);
  if (`${entitlements.stdout}${entitlements.stderr}`.includes("get-task-allow")) {
    problems.push("the app has the get-task-allow entitlement");
  }
  return problems;
}

/** Signs the app again with the Hardened Runtime, keeping its entitlements. */
export function signWithRuntime(app: string, identity: string): void {
  const timestamp = identity === "-" ? "--timestamp=none" : "--timestamp";
  mustRun(["codesign", "--force", "--options", "runtime", "--preserve-metadata=entitlements", timestamp, "--sign", identity, app]);
}

/** Writes the update archive of a signed app: a `.tar.gz` holding the app's folder and nothing else. */
export function writeArchive(
  app: string,
  archive: string,
  run: (cmd: readonly string[], options: { readonly env: Record<string, string> }) => unknown = mustRun,
): void {
  rmSync(archive, { force: true });
  run(["tar", "--no-mac-metadata", "-czf", archive, "-C", dirname(app), basename(app)], { env: { COPYFILE_DISABLE: "1" } });
}

/** Unpacks an update archive and checks the app inside it as `signatureProblems` does. */
export function archiveProblems(archive: string, appName: string): string[] {
  const into = mkdtempSync(join(tmpdir(), "operad-desktop-archive-"));
  try {
    mustRun(["tar", "-xzf", archive, "-C", into]);
    const entries = readdirSync(into);
    if (entries.length !== 1 || entries[0] !== appName) return [`the archive holds ${entries.join(", ") || "nothing"}, not ${appName} alone`];
    return signatureProblems(join(into, appName)).map((problem) => `in the archive: ${problem}`);
  } finally {
    rmSync(into, { recursive: true, force: true });
  }
}

export interface PackageOptions {
  readonly repo: string;
  readonly commit: string;
  readonly out: string;
  readonly sign: string;
  /** The PATH the app runs `operad` with; found on this machine when not given. */
  readonly launchPath?: string | undefined;
  /** Makes a release build: the server in the app, and no PATH. */
  readonly release?: { readonly bun?: string | undefined; readonly tailscale?: string | undefined } | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

export interface Packaged {
  readonly sha: string;
  readonly build: number;
  readonly version: string;
  readonly app: string;
  readonly archive: string;
  /** The staged app folder `nsh package` read, for `nsh publish`. */
  readonly staged: string;
  /** `nsh.json` as it was packaged. */
  readonly config: NshConfig;
}

/** The staged app of a commit: copied, with `nsh.json` set as it is packaged. */
export function stageApp(options: Omit<PackageOptions, "sign">): Omit<Packaged, "app" | "archive"> {
  const { sha, build } = commitOf(options.repo, options.commit);
  const original = configAt(options.repo, sha);
  const problem = updaterProblem(original);
  if (problem !== undefined) throw new Error(problem);
  const version = appVersion(String(original["version"]), build);
  const buildFolder = join(options.out, "build");
  stageCommit(options.repo, sha, buildFolder);
  const staged = join(buildFolder, APP_FOLDER);
  const stamped = stagedConfig(original, { version, build });
  const config = options.release === undefined ? stamped : withReleaseFeed(stamped);
  writeFileSync(join(staged, "nsh.json"), `${JSON.stringify(config, null, 2)}\n`);
  const path = options.release === undefined ? (options.launchPath ?? launchPath(foundPrograms())) : undefined;
  writeFileSync(join(staged, "launchpath.ts"), launchPathModule(path));
  writeFileSync(join(staged, "releasebuild.ts"), releaseBuildModule(options.release !== undefined));
  const missing = stagedProblems(staged);
  if (missing.length > 0) throw new Error(`the staged app misses files:\n- ${missing.join("\n- ")}`);
  return { sha, build, version, staged, config };
}

/** Packages, signs and checks the app of a commit; throws with what failed. */
export function packageDesktop(options: PackageOptions): Packaged {
  const log = options.log ?? ((line: string) => console.log(line));
  const stage = stageApp(options);
  const name = String(stage.config["name"]);
  const app = join(options.out, `${name}.app`);
  for (const entry of existsSync(options.out) ? readdirSync(options.out) : []) {
    if (entry.endsWith(".app") || entry.endsWith(".tar.gz") || entry === ".nsh-updater.json") {
      rmSync(join(options.out, entry), { recursive: true, force: true });
    }
  }
  log(`operad ${stage.version} (build ${stage.build}, ${stage.sha.slice(0, 12)}), signed as: ${options.sign}`);
  const release = options.release;
  if (release !== undefined && (process.platform !== "darwin" || process.arch !== "arm64")) {
    throw new Error("a release build is made on a Mac with Apple Silicon");
  }
  const server = join(options.out, "server");
  if (release !== undefined) {
    stageServer({ repo: options.repo, sha: stage.sha, version: stage.version, server, cache: join(options.out, "cache"), ...release });
  }
  const env = release === undefined ? {} : buildEnvironment(homedir(), options.out);
  mustRun(["nsh", "package", "--target", "macos", "--sign", options.sign, "-o", options.out, stage.staged], { env });
  const archiveName = readdirSync(options.out).find((entry) => entry.startsWith(`${name}-${stage.version}-macos-`) && entry.endsWith(".tar.gz"));
  if (!existsSync(app) || archiveName === undefined) throw new Error(`nsh package made no ${name}.app with an update archive in ${options.out}`);
  if (release !== undefined) {
    // The linker's debug map names the object files by their folders.
    mustRun(["strip", "-S", join(app, "Contents", "MacOS", name)]);
    addServer(app, server);
    signServer(app, options.sign);
  }
  signWithRuntime(app, options.sign);
  const problems = signatureProblems(app);
  if (release !== undefined) problems.push(...releaseProblems(app, options.sign, [homedir(), options.repo, options.out]));
  if (problems.length > 0) throw new Error(`${app} is not sound:\n- ${problems.join("\n- ")}`);
  const archive = join(options.out, archiveName);
  writeArchive(app, archive);
  const inArchive = archiveProblems(archive, `${name}.app`);
  if (inArchive.length > 0) throw new Error(`the update archive is not sound:\n- ${inArchive.join("\n- ")}`);
  log(`Made ${app}`);
  log(`Made ${archive}`);
  if (release !== undefined) for (const line of sizeReport(app, archive)) log(line);
  return { ...stage, app, archive };
}

/** Writes the updater's public key into `desktop/app/nsh.json`. */
export function setKey(repo: string, publicKeyFile: string): string {
  const file = join(repo, APP_FOLDER, "nsh.json");
  const config = objectOf(JSON.parse(readFileSync(file, "utf8")));
  const next = withUpdaterKey(config, readFileSync(publicKeyFile, "utf8"));
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(temporary, file);
  return file;
}

/** The value after `--name` in `args`, or undefined. */
export function optionOf(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const value = args[at + 1];
  if (value === undefined || (value.startsWith("--") && value !== "-")) throw new Error(`${name} needs a value`);
  return value;
}

function main(args: readonly string[]): number {
  const repo = resolve(optionOf(args, "--repo") ?? REPO_ROOT);
  if (args[0] === "set-key") {
    const file = args[1];
    if (file === undefined) throw new Error("set-key needs the updater's .pub file");
    console.log(`Wrote the updater's public key into ${setKey(repo, file)}`);
    return 0;
  }
  const sign = optionOf(args, "--sign");
  if (sign === undefined) {
    console.error('usage: bun scripts/desktop-package.ts --sign <"Developer ID Application: …" | -> [--commit <rev>] [--out <dir>] [--repo <dir>] [--release [--bun <file>] [--tailscale <dylib>]]');
    return 2;
  }
  const release = args.includes("--release") ? { bun: optionOf(args, "--bun"), tailscale: optionOf(args, "--tailscale") } : undefined;
  packageDesktop({
    release,
    repo,
    commit: optionOf(args, "--commit") ?? "HEAD",
    out: resolve(optionOf(args, "--out") ?? join(repo, "dist", "desktop")),
    sign,
    launchPath: optionOf(args, "--launch-path"),
  });
  return 0;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`desktop-package: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
