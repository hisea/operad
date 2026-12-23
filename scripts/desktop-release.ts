/**
 * What makes a packaged desktop app a release build (ADR 0002 D10): the server
 * it carries in its Resources, the `operad` script, the notices, the
 * signatures of every Mach-O file, and the checks of the result. Used by
 * `scripts/desktop-package.ts --release`. Apple Silicon only.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PACKAGED_SERVER_FILE } from "../src/platform/packaged.ts";
import { mustRun, runCommand } from "./desktop-package.ts";

/** The Bun a release carries, and the SHA-256 of its release archive; they move together. */
export const BUN_VERSION = "1.4.3";
export const BUN_ARCHIVE = "bun-darwin-aarch64";
export const BUN_SHA256 = "80afd4c069b46a6fa8f3ec520bebc750a7843e4a8d5b9583d29ad436c00a3403";
const BUN_URL = `https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${BUN_ARCHIVE}.zip`;

/**
 * What Bun needs under the Hardened Runtime, each proven by a failure without
 * it: `bun:ffi` needs the JIT, and a library signed by another maker (a native
 * module of the person's pi) is not loaded with library validation on.
 */
export const BUN_ENTITLEMENTS: readonly string[] = [
  "com.apple.security.cs.allow-jit",
  "com.apple.security.cs.disable-library-validation",
];

/** The package that may not be shipped, and its platform packages. */
export const UNSHIPPED_PACKAGE = "@anthropic-ai/claude-agent-sdk";

/** What the server is taken from at the packaged commit: `bin/`, `src/` and what it reads by its own folder. */
export const SERVER_PATHS: readonly string[] = ["bin", "src", "docs/user", "skills", "package.json", "bun.lock"];

const LIBRARY_FOLDER = join("src", "connection", "tailnet", "native", "darwin-arm64");

/** The `operad` the app holds, linked into the PATH by brew. */
export function operadScript(): string {
  return `#!/bin/sh
# operad's command line, run with the Bun this app carries, from the copy of
# the server the app keeps outside itself. brew links it as \`operad\`.
set -e
# readlink -f needs macOS 12.3; the app needs 14.
server=$(dirname "$(readlink -f "$0")")/../server
program=$("$server/bun" --no-env-file --config=/dev/null "$server/src/cli/app-server.ts" --from "$server" --lines)
bun=$(printf '%s\\n' "$program" | sed -n 1p)
script=$(printf '%s\\n' "$program" | sed -n 2p)
exec "$bun" --no-env-file --config=/dev/null "$script" "$@"
`;
}

/** The environment that keeps this machine's folders out of the app's compiled code. */
export function buildEnvironment(home: string, out: string): Record<string, string> {
  const maps = [[home, "/builder"], [out, "/build"]] as const;
  return {
    RUSTFLAGS: maps.map(([from, to]) => `--remap-path-prefix=${from}=${to}`).join(" "),
    CFLAGS: maps.map(([from, to]) => `-ffile-prefix-map=${from}=${to}`).join(" "),
  };
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/**
 * Puts the pinned Bun at `to`: the one given, or the release archive, kept in
 * `cache` and checked against its SHA-256.
 */
export function placeBun(cache: string, to: string, given: string | undefined): void {
  if (given !== undefined) {
    // The program itself: a link would leave the app pointing outside it.
    cpSync(realpathSync(given), to);
  } else {
    mkdirSync(cache, { recursive: true });
    const archive = join(cache, `${BUN_ARCHIVE}-${BUN_VERSION}.zip`);
    if (!existsSync(archive) || sha256(archive) !== BUN_SHA256) mustRun(["curl", "-fsSL", "-o", archive, BUN_URL]);
    const got = sha256(archive);
    if (got !== BUN_SHA256) throw new Error(`${BUN_URL} has SHA-256 ${got}, not the pinned ${BUN_SHA256}`);
    const unpacked = mkdtempSync(join(tmpdir(), "operad-bun-"));
    try {
      mustRun(["ditto", "-x", "-k", archive, unpacked]);
      cpSync(join(unpacked, BUN_ARCHIVE, "bun"), to);
    } finally {
      rmSync(unpacked, { recursive: true, force: true });
    }
  }
  chmodSync(to, 0o755);
  const version = mustRun([to, "--version"]).trim();
  if (version !== BUN_VERSION) throw new Error(`the Bun for the app is ${version}, not the pinned ${BUN_VERSION}`);
}

/** Every file under `folder`, links not followed. */
export function filesUnder(folder: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) files.push(...filesUnder(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

const MACH_O: ReadonlySet<string> = new Set(["cffaedfe", "cefaedfe", "cafebabe", "cafebabf"]);

export function isMachO(file: string): boolean {
  const head = Buffer.alloc(4);
  const fd = openSync(file, "r");
  try {
    return readSync(fd, head, 0, 4, 0) === 4 && MACH_O.has(head.toString("hex"));
  } finally {
    closeSync(fd);
  }
}

/**
 * The package folders under `server/node_modules` that `roots` reach through
 * their dependencies, looked up from each package's folder as Bun does.
 */
export function reachablePackages(server: string, roots: readonly string[]): Set<string> {
  const reached = new Set<string>();
  const find = (from: string, name: string): string | undefined => {
    for (let folder = from; ; folder = dirname(folder)) {
      const candidate = join(folder, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) return candidate;
      if (folder === server) return undefined;
    }
  };
  const walk = (from: string, names: readonly string[]): void => {
    for (const name of names) {
      const folder = find(from, name);
      if (folder === undefined || reached.has(folder)) continue;
      reached.add(folder);
      const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Record<string, unknown>;
      walk(folder, ["dependencies", "optionalDependencies", "peerDependencies"].flatMap((key) => Object.keys((manifest[key] ?? {}) as object)));
    }
  };
  walk(server, roots);
  return reached;
}

/** Every package folder of a `node_modules`, the nested ones included. */
export function packageFolders(modules: string): string[] {
  if (!existsSync(modules)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(modules, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const folders = entry.name.startsWith("@")
      ? readdirSync(join(modules, entry.name)).map((name) => join(modules, entry.name, name))
      : [join(modules, entry.name)];
    for (const folder of folders) {
      if (!existsSync(join(folder, "package.json"))) continue;
      found.push(folder, ...packageFolders(join(folder, "node_modules")));
    }
  }
  return found;
}

/** The one platform a release ships, as a `prebuilds` folder names it. */
const SHIPPED_PREBUILD = "darwin-arm64";

/** Keeps of every `prebuilds` folder only the shipped platform's, so a platform a package adds is not shipped. */
function dropOtherPrebuilds(folder: string): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(folder, entry.name);
    if (basename(folder) === "prebuilds" && entry.name !== SHIPPED_PREBUILD) rmSync(path, { recursive: true, force: true });
    else dropOtherPrebuilds(path);
  }
}

/**
 * Installs the runtime packages of the staged server, at the locked versions:
 * what its `dependencies` reach, but the one that may not be shipped. No links,
 * source maps or programs of another platform stay.
 */
export function installPackages(server: string): void {
  mustRun([process.execPath, "install", "--production", "--frozen-lockfile", "--ignore-scripts"], { cwd: server });
  rmSync(join(server, "bun.lock"), { force: true });
  const manifest = JSON.parse(readFileSync(join(server, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  const roots = Object.keys(manifest.dependencies ?? {}).filter((name) => name !== UNSHIPPED_PACKAGE);
  const reached = reachablePackages(server, roots);
  const modules = join(server, "node_modules");
  for (const folder of packageFolders(modules)) {
    if (!reached.has(folder)) rmSync(folder, { recursive: true, force: true });
  }
  rmSync(join(modules, ".bin"), { recursive: true, force: true });
  rmSync(join(modules, ".cache"), { recursive: true, force: true });
  dropOtherPrebuilds(modules);
  for (const path of filesUnder(modules)) {
    if (path.endsWith(".map")) rmSync(path);
  }
}

interface Package {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly by: string;
  readonly texts: readonly string[];
}

const NOTICE_FILE = /^(licen[sc]e|copying|notice)([.-].*)?$/i;

/** What each package of a `node_modules` says of itself and of its licence. */
function packagesIn(modules: string): Package[] {
  return packageFolders(modules).map((folder) => {
    const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Record<string, unknown>;
    const author = manifest["author"];
    const by = typeof author === "string" ? author : typeof author === "object" && author !== null ? String(Reflect.get(author, "name") ?? "") : "";
    return {
      name: String(manifest["name"]),
      version: String(manifest["version"]),
      license: typeof manifest["license"] === "string" ? manifest["license"] : "not stated",
      by,
      texts: readdirSync(folder)
        .filter((name) => NOTICE_FILE.test(name) && statSync(join(folder, name)).isFile())
        .sort()
        .map((name) => readFileSync(join(folder, name), "utf8").trim()),
    };
  });
}

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

/**
 * Who holds Bun's own code. Bun publishes a licence file that says it is MIT
 * and holds no copyright line and no text of that licence, so both are said
 * here: they must be under Bun's heading whatever the packages bring.
 */
const BUN_HOLDER = "Copyright (c) the authors of Bun, https://github.com/oven-sh/bun. Bun states no copyright line of its own; it is under the MIT licence:";

/** A module of another maker that the desktop app is built with: nsh fetches its source, so it is no package of the server's. */
export interface AppModule {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly source: string;
  readonly commit: string;
  readonly text: string;
}

/** nsh-mermaid as the app's lock file pins it, with the licence kept in `scripts/notices/`. */
export function mermaidModule(lock: string, text: string): AppModule {
  const { packages } = JSON.parse(lock) as { packages?: { name?: unknown; version?: unknown; source?: unknown; commit?: unknown }[] };
  const found = packages?.find((one) => one.name === "nsh-mermaid");
  const { version, source, commit } = found ?? {};
  if (typeof version !== "string" || typeof source !== "string" || typeof commit !== "string") {
    throw new Error("desktop/app/nsh.lock pins no nsh-mermaid commit");
  }
  return { name: "nsh-mermaid", version, license: "Apache-2.0", source: source.replace(/^git\+/, "").replace(/\?.*$/, ""), commit, text };
}

/**
 * The notices of everything a release ships that others made: Bun, the
 * tailscale library, the app's modules and every package. A package with no licence file of its
 * own gets the standard text of its licence; one whose licence has no text
 * here stops the build.
 */
export function noticesText(server: string, bunNotices: string, libraryNotices: readonly string[], modules: readonly AppModule[]): string {
  const packages = packagesIn(join(server, "node_modules")).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const apache = packages.filter((one) => one.license === "Apache-2.0").flatMap((one) => one.texts).find((text) => text.includes("TERMS AND CONDITIONS FOR USE"));
  const standard: Record<string, string | undefined> = { MIT, "Apache-2.0": apache };
  const parts = [
    "# Third-party notices\n\nThe server this app carries holds the work below, each under its own licence.",
    `# Bun ${BUN_VERSION}\n\n${BUN_HOLDER}\n\n${MIT}\n\n${bunNotices.trim()}`,
    `# The tailscale library\n\n${libraryNotices.map((text) => text.trim()).join("\n\n")}`,
    ...modules.map((one) => `# ${one.name} ${one.version} (${one.license}), built into the app\n\n${one.source} at ${one.commit}\n\n${one.text.trim()}`),
    "# Packages",
  ];
  const used = new Set<string>();
  for (const one of packages) {
    let body: string;
    if (one.texts.length > 0) body = one.texts.join("\n\n");
    else {
      if (standard[one.license] === undefined) throw new Error(`${one.name} ${one.version} has no licence file and no standard text for "${one.license}"`);
      used.add(one.license);
      body = `No licence file in the package${one.by === "" ? "" : `; author: ${one.by}`}. The ${one.license} licence text is at the end.`;
    }
    parts.push(`## ${one.name} ${one.version} (${one.license})\n\n${body}`);
  }
  for (const license of [...used].sort()) parts.push(`## The ${license} licence\n\n${standard[license] ?? ""}`);
  return `${parts.join("\n\n")}\n`;
}

export interface StageServerOptions {
  readonly repo: string;
  readonly sha: string;
  readonly version: string;
  /** Where the server folder is made. */
  readonly server: string;
  /** Where downloads are kept. */
  readonly cache: string;
  /** A Bun of the pinned version already on disk, instead of the download. */
  readonly bun?: string | undefined;
  /** The built tailscale library; the one under `repo` when not given. */
  readonly tailscale?: string | undefined;
}

/** Makes the server folder of a release from a commit. */
export function stageServer(options: StageServerOptions): void {
  const { repo, sha, server } = options;
  rmSync(server, { recursive: true, force: true });
  mkdirSync(server, { recursive: true });
  const archive = `${server}.tar`;
  mustRun(["git", "-C", repo, "archive", "--format=tar", "-o", archive, sha, "--", ...SERVER_PATHS]);
  mustRun(["tar", "-xf", archive, "-C", server]);
  rmSync(archive);
  writeFileSync(join(server, "OPERAD_COMMIT"), `${sha}\n`);
  writeFileSync(join(server, PACKAGED_SERVER_FILE), `${JSON.stringify({ version: options.version })}\n`);
  installPackages(server);
  placeBun(options.cache, join(server, "bun"), options.bun);

  const library = options.tailscale ?? join(repo, LIBRARY_FOLDER, "libtailscale.dylib");
  if (!existsSync(library)) throw new Error(`there is no tailscale library at ${library}: run bash scripts/build-libtailscale.sh darwin-arm64, or give --tailscale`);
  mkdirSync(join(server, LIBRARY_FOLDER), { recursive: true });
  cpSync(library, join(server, LIBRARY_FOLDER, "libtailscale.dylib"));

  const tailnet = join(server, "src", "connection", "tailnet");
  const notices = noticesText(
    server,
    mustRun(["git", "-C", repo, "show", `${sha}:scripts/notices/bun-LICENSE.md`]),
    [readFileSync(join(tailnet, "LICENSE"), "utf8"), readFileSync(join(tailnet, "THIRD-PARTY-NOTICES"), "utf8")],
    [mermaidModule(mustRun(["git", "-C", repo, "show", `${sha}:desktop/app/nsh.lock`]), mustRun(["git", "-C", repo, "show", `${sha}:scripts/notices/nsh-mermaid-LICENSE`]))],
  );
  writeFileSync(join(server, "THIRD-PARTY-NOTICES"), notices);
}

/** Puts the server and the `operad` script into a packaged app's Resources. */
export function addServer(app: string, server: string): void {
  const resources = join(app, "Contents", "Resources");
  cpSync(server, join(resources, "server"), { recursive: true, verbatimSymlinks: true });
  mkdirSync(join(resources, "bin"), { recursive: true });
  writeFileSync(join(resources, "bin", "operad"), operadScript());
  chmodSync(join(resources, "bin", "operad"), 0o755);
}

function entitlementsPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${BUN_ENTITLEMENTS.map((key) => `<key>${key}</key><true/>`).join("")}</dict></plist>
`;
}

/** Signs every Mach-O file of the server with the Hardened Runtime; only Bun gets entitlements. The app is signed after. */
export function signServer(app: string, identity: string, run: (cmd: readonly string[]) => unknown = mustRun): void {
  const server = join(app, "Contents", "Resources", "server");
  const folder = mkdtempSync(join(tmpdir(), "operad-entitlements-"));
  try {
    const plist = join(folder, "bun.plist");
    writeFileSync(plist, entitlementsPlist());
    const timestamp = identity === "-" ? "--timestamp=none" : "--timestamp";
    for (const file of filesUnder(server).filter(isMachO).sort()) {
      const entitlements = file === join(server, "bun") ? ["--entitlements", plist] : [];
      run(["codesign", "--force", "--options", "runtime", timestamp, ...entitlements, "--sign", identity, file]);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** What is wrong with a release app; empty when it is sound. `local` are this machine's folders, which may not be in it. */
export function releaseProblems(app: string, identity: string, local: readonly string[]): string[] {
  const problems: string[] = [];
  const resources = join(app, "Contents", "Resources");
  const server = join(resources, "server");
  for (const needed of ["bun", "bin/operad.ts", PACKAGED_SERVER_FILE, "THIRD-PARTY-NOTICES", "docs/user/index.md", "skills/lead/SKILL.md", "skills/start-project/SKILL.md",`${LIBRARY_FOLDER}/libtailscale.dylib`]) {
    if (!existsSync(join(server, needed))) problems.push(`the server has no ${needed}`);
  }
  // Bun fetches the newest version of a missing package by itself where no
  // `node_modules` is found above the code: without this folder it would fetch
  // the SDK that is not shipped.
  if (!existsSync(join(server, "node_modules"))) problems.push("the server has no node_modules");
  const team = (file: string): string => /TeamIdentifier=(.*)/.exec(runCommand(["codesign", "-dv", "--verbose=4", file]).stderr)?.[1] ?? "";
  const appTeam = team(app);
  for (const file of filesUnder(app)) {
    const name = file.slice(app.length + 1);
    const bytes = readFileSync(file);
    for (const folder of local) {
      if (bytes.includes(`${folder}/`)) problems.push(`${name} names ${folder}, a folder of this machine`);
    }
    if (basename(file) === "package.json") {
      const text = bytes.toString("utf8");
      if (/"name"\s*:\s*"@anthropic-ai\/claude-agent-sdk/.test(text)) problems.push(`${name}: the Claude SDK is shipped`);
    }
    if (!file.startsWith(`${server}/`) || !isMachO(file)) continue;
    const verified = runCommand(["codesign", "--verify", "--strict", file]);
    if (verified.code !== 0) problems.push(`${name} is not signed: ${verified.stderr.trim()}`);
    const shown = runCommand(["codesign", "-dv", "--verbose=4", file]).stderr;
    if (!/flags=0x[0-9a-f]+\([^)]*runtime/.test(shown)) problems.push(`${name}: the Hardened Runtime is off`);
    if (identity !== "-") {
      if (!shown.includes("Timestamp=")) problems.push(`${name} has no timestamp`);
      if (team(file) !== appTeam) problems.push(`${name} is signed by another identity than the app`);
    }
    const entitled = runCommand(["codesign", "-d", "--entitlements", "-", "--xml", file]).stdout;
    const keys = [...entitled.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1] ?? "").sort();
    const wanted = file === join(server, "bun") ? [...BUN_ENTITLEMENTS].sort() : [];
    if (keys.join() !== wanted.join()) problems.push(`${name} has the entitlements [${keys.join(", ")}], not [${wanted.join(", ")}]`);
  }
  for (const file of filesUnder(app)) {
    if (file.includes(`/node_modules/${UNSHIPPED_PACKAGE}`)) {
      problems.push(`${dirname(file.slice(app.length + 1))}: the Claude SDK is shipped`);
      break;
    }
  }
  return problems;
}

function bytesUnder(path: string): number {
  if (!existsSync(path)) return 0;
  if (statSync(path).isFile()) return statSync(path).size;
  return filesUnder(path).reduce((sum, file) => sum + statSync(file).size, 0);
}

/** The size of a release app and what makes it up, one line each. */
export function sizeReport(app: string, archive: string): string[] {
  const server = join(app, "Contents", "Resources", "server");
  const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;
  const parts = [
    ["Bun", bytesUnder(join(server, "bun"))],
    ["packages (pi and what it needs)", bytesUnder(join(server, "node_modules"))],
    ["tailscale library", bytesUnder(join(server, LIBRARY_FOLDER))],
    ["server code, manual, skills and notices", bytesUnder(server) - bytesUnder(join(server, "bun")) - bytesUnder(join(server, "node_modules")) - bytesUnder(join(server, LIBRARY_FOLDER))],
    ["the app itself", bytesUnder(app) - bytesUnder(server)],
  ] as const;
  return [`app ${mb(bytesUnder(app))}, archive ${mb(bytesUnder(archive))}`, ...parts.map(([what, bytes]) => `  ${what}: ${mb(bytes)}`)];
}
