/**
 * Publishes the desktop app's update of a commit into a feed folder the server
 * serves (`/updates/desktop/`, ADR 0001 D6: no cloud service):
 *
 *   bun scripts/desktop-publish.ts --repo <dir> --feed <dir> --key <updater .secret> --sign <identity>
 *       [--commit <rev>] [--work <dir>] [--launch-path <PATH>]
 *
 * Nothing is published when no file the app is built from changed since the last
 * published commit (files under `desktop/` but `UNBUILT_FOLDERS`: tests,
 * designs and the like). When the app's native part changed since the last full
 * app (`desktop/native/`, `desktop/assets/`, the app's `nsh.json` or
 * `nsh.lock`, or the nsh that packages it), the whole app is packaged (`desktop-package.ts`) and its
 * archive is the update; otherwise only the app's code is published, as a
 * signed package (`nsh publish`, a `.nshpkg`) the installed app runs without a
 * new app. The manifest (`latest.json`, signed with the key by
 * `nsh update-manifest`) names the last full archive and the newest code
 * package. The key certifies itself for the app once (`nsh certify`, the
 * certificate beside it), as the root the app trusts
 * (`updater.packages.roots`). Files the manifest no longer names are removed.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { appVersion, commitOf, mustRun, optionOf, packageDesktop, stageApp, UNBUILT_FOLDERS, type NshConfig } from "./desktop-package.ts";

/** What the feed holds, kept beside the manifest. */
export interface FeedState {
  /** The last commit published. */
  readonly commit: string;
  /** The last full app: its commit, version, build, archive file and the nsh that packaged it. */
  readonly full: { readonly commit: string; readonly version: string; readonly build: number; readonly archive: string; readonly nsh: string };
  /** The newest code package, when one was published after the full app. */
  readonly package?: { readonly commit: string; readonly build: number; readonly file: string } | undefined;
}

export const STATE_FILE = "state.json";
export const MANIFEST_FILES: readonly string[] = ["latest.json", "latest.json.sig"];

/** Files whose change needs a new app, not only new code: the native part, the bundle's icon, nsh's settings. */
export function isNativeFile(file: string): boolean {
  return (
    file.startsWith("desktop/native/") ||
    file.startsWith("desktop/assets/") ||
    file === "desktop/app/nsh.json" ||
    file === "desktop/app/nsh.lock"
  );
}

/** Files the app is built from: `desktop/` but its tests, designs and notes. */
export function isBuiltFile(file: string): boolean {
  return file.startsWith("desktop/") && !UNBUILT_FOLDERS.some((folder) => file.startsWith(`${folder}/`));
}

export type PublishKind = "none" | "full" | "package";

/** What a commit publishes, from the files changed since the last published commit. */
export function publishKind(state: FeedState | undefined, changed: readonly string[], nshVersion: string): PublishKind {
  if (state === undefined) return "full";
  if (!changed.some(isBuiltFile)) return "none";
  if (state.full.nsh !== nshVersion) return "full";
  return changed.some(isNativeFile) ? "full" : "package";
}

/** The files a feed keeps: its state, its manifest, and what the manifest names. */
export function keptFiles(state: FeedState): Set<string> {
  return new Set([STATE_FILE, ...MANIFEST_FILES, state.full.archive, ...(state.package === undefined ? [] : [state.package.file])]);
}

export function readState(feed: string): FeedState | undefined {
  const file = join(feed, STATE_FILE);
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, "utf8")) as FeedState;
}

function writeAtomic(file: string, text: string): void {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

/**
 * The files changed between two commits (all of `desktop/` when there is no
 * earlier one). A moved file is named by both its paths, and every name is as
 * it is, whatever the person's git settings are.
 */
export function changedFiles(repo: string, from: string | undefined, to: string): string[] {
  const args = from === undefined ? ["ls-tree", "-r", "-z", "--name-only", to, "--", "desktop"] : ["diff", "--no-renames", "-z", "--name-only", from, to];
  return mustRun(["git", "-C", repo, ...args]).split("\0").filter((name) => name !== "");
}

export function nshVersion(): string {
  return mustRun(["nsh", "--version"]).trim();
}

/** The certificate of the updater key for the app, made once beside the key. */
export function ensureCertificate(key: string, appId: string): string {
  const certificate = key.replace(/\.secret$/, ".cert");
  if (existsSync(certificate)) return certificate;
  const publicKey = key.replace(/\.secret$/, ".pub");
  if (!existsSync(publicKey)) throw new Error(`the updater key has no public key beside it (${publicKey})`);
  mustRun(["nsh", "certify", "--root", key, "--key", publicKey, "--apps", appId, "--days", "3650", "--out", certificate]);
  return certificate;
}

/** Writes the signed manifest of what the state names into the feed. */
export function writeManifest(options: { readonly feed: string; readonly work: string; readonly key: string; readonly config: NshConfig; readonly state: FeedState }): void {
  const entry = join(options.work, "manifest-entry");
  const written = join(options.work, "manifest");
  rmSync(entry, { recursive: true, force: true });
  rmSync(written, { recursive: true, force: true });
  mkdirSync(entry, { recursive: true });
  mkdirSync(written, { recursive: true });
  // The manifest's version is the full app's, which `nsh update-manifest` reads from the entry's nsh.json.
  writeFileSync(join(entry, "nsh.json"), `${JSON.stringify({ ...options.config, version: options.state.full.version }, null, 2)}\n`);
  // It reads only nsh.json, but wants an entry module beside it.
  writeFileSync(join(entry, "App.tsx"), "");
  const packaged = options.state.package === undefined ? [] : ["--package", join(options.feed, options.state.package.file)];
  mustRun(["nsh", "update-manifest", "--entry", entry, "--key", options.key, ...packaged, "-o", written, join(options.feed, options.state.full.archive)]);
  // The signature first: an app reading between the two renames finds a manifest its signature does not match, and asks again later.
  for (const file of [...MANIFEST_FILES].reverse()) renameSync(join(written, file), join(options.feed, file));
}

export interface PublishOptions {
  readonly repo: string;
  readonly commit: string;
  readonly feed: string;
  readonly work: string;
  readonly key: string;
  readonly sign: string;
  readonly launchPath?: string | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

/** Publishes the update of a commit; returns what it published. */
export function publish(options: PublishOptions): PublishKind {
  const log = options.log ?? ((line: string) => console.log(line));
  if (!existsSync(options.key)) throw new Error(`there is no updater key at ${options.key}`);
  mkdirSync(options.feed, { recursive: true });
  const state = readState(options.feed);
  const { sha, build } = commitOf(options.repo, options.commit);
  if (state?.commit === sha) {
    log(`${sha.slice(0, 12)} is already published`);
    return "none";
  }
  const nsh = nshVersion();
  const kind = publishKind(state, changedFiles(options.repo, state?.commit, sha), nsh);
  if (kind === "none") {
    log(`nothing the app is built from changed since ${state?.commit.slice(0, 12) ?? "the start"}`);
    return "none";
  }
  let next: FeedState;
  let config: NshConfig;
  if (kind === "full" || state === undefined) {
    const packaged = packageDesktop({ repo: options.repo, commit: sha, out: options.work, sign: options.sign, launchPath: options.launchPath, log });
    const archive = packaged.archive.slice(packaged.archive.lastIndexOf("/") + 1);
    copyFileSync(packaged.archive, join(options.feed, `${archive}.tmp`));
    renameSync(join(options.feed, `${archive}.tmp`), join(options.feed, archive));
    config = packaged.config;
    next = { commit: sha, full: { commit: sha, version: packaged.version, build, archive, nsh } };
  } else {
    const stage = stageApp({ repo: options.repo, commit: sha, out: options.work, launchPath: options.launchPath, log });
    config = stage.config;
    const certificate = ensureCertificate(options.key, String(config["id"]));
    const file = `${String(config["name"])}-${build}.nshpkg`;
    mustRun(["nsh", "publish", "--key", options.key, "--cert", certificate, "--app-version", appVersion(String(config["version"]), build), "--build", String(build), "-o", join(options.feed, file), stage.staged]);
    log(`Made the code package ${file}`);
    next = { commit: sha, full: state.full, package: { commit: sha, build, file } };
  }
  writeManifest({ feed: options.feed, work: options.work, key: options.key, config, state: next });
  writeAtomic(join(options.feed, STATE_FILE), `${JSON.stringify(next, null, 2)}\n`);
  const kept = keptFiles(next);
  for (const entry of readdirSync(options.feed)) {
    if (!kept.has(entry)) rmSync(join(options.feed, entry), { recursive: true, force: true });
  }
  log(`Published ${kind === "full" ? "the app" : "the code"} of ${sha.slice(0, 12)} (build ${build}) in ${options.feed}`);
  return kind;
}

function required(args: readonly string[], name: string): string {
  const value = optionOf(args, name);
  if (value === undefined) throw new Error(`${name} is required`);
  return value;
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const feed = resolve(required(args, "--feed"));
    publish({
      repo: resolve(required(args, "--repo")),
      commit: optionOf(args, "--commit") ?? "HEAD",
      feed,
      work: resolve(optionOf(args, "--work") ?? join(feed, "..", "work")),
      key: resolve(required(args, "--key")),
      sign: required(args, "--sign"),
      launchPath: optionOf(args, "--launch-path"),
    });
    process.exit(0);
  } catch (error) {
    console.error(`desktop-publish: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
