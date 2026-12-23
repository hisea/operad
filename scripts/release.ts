/**
 * Releases the desktop app: a signed and notarized disk image on the GitHub
 * releases of hisea/operad, the update the installed apps take from there, and
 * the Homebrew recipe. CONTRIBUTING.md says the steps.
 *
 *   bun scripts/release.ts prepare --sign <identity> (--notary-profile <name> | --skip-apple)
 *       [--commit <rev>] [--out <dir>] [--key <updater .secret>]
 *   bun scripts/release.ts publish --out <dir>
 *
 * `prepare` takes a commit that is on origin's main (HEAD by default), and in a
 * clone of it runs the packaging test, then makes the release app
 * (`desktop-package.ts --release`), has Apple notarize the app and the image
 * that holds it, and checks a copy taken out of the finished image as a
 * person's Mac does. It writes the image, its SHA-256, the update (the archive
 * of the app, `latest.json` naming it and the manifest's signature), a draft of
 * the release notes, `operad.rb` and `release.json` into `<out>` (default
 * `dist/release`) and publishes nothing. `--skip-apple` asks Apple nothing, for trying the
 * steps; `publish` refuses what it made.
 *
 * `publish` checks all of that again and makes a draft of the GitHub release
 * with `gh`. Only when the draft holds every file under its name, unchanged, is
 * the release made public, which makes the tag. It then downloads the files
 * back without a login, the update's from where the apps look, compares them,
 * and prints the change for hisea/homebrew-tap. It asks nothing and pushes to
 * no repository itself.
 *
 * A notary profile is passed to `notarytool` by its name only, and the updater
 * key to `nsh` by its file only: no credential or key is read, printed or stored
 * here. The key is `$OPERAD_HOME/secrets/desktop-updater.secret` by default.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { homeOf } from "../src/cli/home.ts";
import { DESKTOP_UPDATER_KEY } from "../src/connection/desktop-updates.ts";
import {
  appVersion,
  commitOf,
  configAt,
  optionOf,
  REPO_ROOT,
  runCommand,
  stagedConfig,
  withReleaseFeed,
  writeArchive,
  type CommandResult,
  type NshConfig,
} from "./desktop-package.ts";
import { filesUnder, isMachO } from "./desktop-release.ts";
import { countJunit } from "./rerun-test.ts";
import { archiveName, caskText, downloadUrl, imageName, LATEST_URL, macosName, RELEASE_REPOSITORY, releaseUrl, TAP_REPOSITORY } from "./release-cask.ts";
import { sha256Of, UPDATE_MANIFEST, UPDATE_SIGNATURE, updateFiles, updateProblems } from "./release-feed.ts";

export const PACKAGE_TEST = "test/heavy/desktop-package.test.ts";
const LIBRARY = join("src", "connection", "tailnet", "native", "darwin-arm64", "libtailscale.dylib");
const MANIFEST = "release.json";
const NOTES = "release-notes.md";
const RECIPE = "operad.rb";

export interface HostOptions {
  readonly cwd?: string | undefined;
  readonly env?: Record<string, string> | undefined;
}

/** The programs and the network a release uses; a test supplies fakes. */
export interface ReleaseHost {
  /** Runs a command and returns what it wrote. */
  run(command: readonly string[], options?: HostOptions): CommandResult;
  /** Runs a command whose output is shown while it runs; returns its exit status. */
  show(command: readonly string[], options?: HostOptions): number;
  /** The bytes at `url`, asked for without a login. */
  download(url: string): Promise<Uint8Array>;
  log(line: string): void;
}

export const realReleaseHost: ReleaseHost = {
  run: (command, options = {}) =>
    runCommand(command, {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env }),
    }),
  show: (command, options = {}) =>
    Bun.spawnSync({
      cmd: [...command],
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: { ...process.env, ...options.env },
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    }).exitCode,
  async download(url) {
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
    return await answer.bytes();
  },
  log: (line) => console.log(line),
};

function said(done: CommandResult): string {
  return `${done.stdout}${done.stderr}`.trim();
}

function must(host: ReleaseHost, command: readonly string[], options?: HostOptions): string {
  const done = host.run(command, options);
  if (done.code !== 0) throw new Error(`${command.slice(0, 3).join(" ")} failed (${done.code}): ${said(done)}`);
  return done.stdout;
}

/**
 * The commit a release is made of: `rev`, which must be on origin's main, in a
 * checkout with its whole history, since the version counts the commits.
 */
export function releaseCommit(host: ReleaseHost, repo: string, rev: string): { readonly sha: string; readonly version: string } {
  if (must(host, ["git", "-C", repo, "rev-parse", "--is-shallow-repository"]).trim() !== "false") {
    throw new Error("this clone is shallow, so its commit count and the version would be wrong: run `git fetch --unshallow`");
  }
  must(host, ["git", "-C", repo, "fetch", "--quiet", "--tags", "origin", "main"]);
  const { sha, build } = commitOf(repo, rev);
  const on = host.run(["git", "-C", repo, "merge-base", "--is-ancestor", sha, "refs/remotes/origin/main"]);
  if (on.code !== 0) throw new Error(`${sha.slice(0, 12)} is not on origin's main: only a commit that is there is released`);
  return { sha, version: appVersion(String(configAt(repo, sha)["version"]), build) };
}

/**
 * Has Apple notarize `file` and waits for the answer. A rejection prints
 * Apple's log of the submission and stops.
 */
export function notarize(host: ReleaseHost, file: string, profile: string): void {
  host.log(`Sending ${file} to Apple and waiting for the answer`);
  const done = host.run(["xcrun", "notarytool", "submit", file, "--keychain-profile", profile, "--wait", "--output-format", "json"]);
  let id: unknown;
  let status: unknown;
  try {
    const answer = JSON.parse(done.stdout) as Record<string, unknown>;
    id = answer["id"];
    status = answer["status"];
  } catch {
    // No answer to read: what notarytool wrote is shown below.
  }
  if (done.code === 0 && status === "Accepted") return;
  if (typeof id === "string") host.log(said(host.run(["xcrun", "notarytool", "log", id, "--keychain-profile", profile])));
  throw new Error(`Apple did not accept ${file} (${typeof status === "string" ? status : said(done)})`);
}

/** The lowest macOS a program says it runs on, from `vtool -show-build`. */
export function minimumOf(shown: string): string[] {
  const found = [...shown.matchAll(/^\s*minos (\d+(?:\.\d+)*)/gm)].map((match) => match[1] ?? "");
  const old = [...shown.matchAll(/cmd LC_VERSION_MIN_MACOSX\s+cmdsize \d+\s+version (\d+(?:\.\d+)*)/g)].map((match) => match[1] ?? "");
  return [...found, ...old];
}

function newer(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  return (left[0] ?? 0) - (right[0] ?? 0) || (left[1] ?? 0) - (right[1] ?? 0);
}

function plistValue(host: ReleaseHost, app: string, key: string): string {
  return must(host, ["plutil", "-extract", key, "raw", "-o", "-", join(app, "Contents", "Info.plist")]).trim();
}

/** The lowest macOS the whole app runs on: the highest that its `Info.plist` or a program in it asks for. */
export function lowestMacos(host: ReleaseHost, app: string): string {
  let lowest = plistValue(host, app, "LSMinimumSystemVersion");
  for (const file of filesUnder(app).filter(isMachO)) {
    for (const version of minimumOf(must(host, ["vtool", "-show-build", file]))) {
      if (newer(version, lowest) > 0) lowest = version;
    }
  }
  return lowest;
}

/**
 * Checks what a person's Mac checks, on a copy of the app taken out of the
 * finished image. With `apple` false, only the signatures: nothing was
 * notarized.
 */
export function checkImage(host: ReleaseHost, image: string, version: string, apple: boolean): { readonly macos: string } {
  const work = mkdtempSync(join(tmpdir(), "operad-release-check-"));
  try {
    const mount = join(work, "image");
    const app = join(work, "operad.app");
    mkdirSync(mount);
    must(host, ["hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, image]);
    try {
      must(host, ["ditto", join(mount, "operad.app"), app]);
    } finally {
      must(host, ["hdiutil", "detach", mount]);
    }
    const checks: (readonly string[])[] = [
      ["codesign", "--verify", "--deep", "--strict", app],
      ["codesign", "--verify", "--strict", image],
      ...(apple
        ? [
            ["spctl", "-a", "-t", "exec", "-vv", app],
            ["xcrun", "stapler", "validate", app],
            ["spctl", "-a", "-t", "open", "--context", "context:primary-signature", "-vv", image],
            ["xcrun", "stapler", "validate", image],
          ]
        : []),
    ];
    const problems = checks.flatMap((command) => {
      const done = host.run(command);
      return done.code === 0 ? [] : [`${command.join(" ")}: ${said(done)}`];
    });
    if (problems.length > 0) throw new Error(`the app in ${image} would be refused:\n- ${problems.join("\n- ")}`);
    const got = plistValue(host, app, "CFBundleShortVersionString");
    if (got !== version) throw new Error(`the app in ${image} is version ${got}, not ${version}`);
    return { macos: macosName(lowestMacos(host, app)) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Runs the packaging test of the commit, its output shown as it runs. A case
 * that fails or is skipped stops the release.
 */
export function packagingTest(host: ReleaseHost, source: string, report: string): void {
  host.log("Running the packaging test");
  const code = host.show(
    [process.execPath, "test", "--timeout", "30000", "--reporter=junit", `--reporter-outfile=${report}`, `./${PACKAGE_TEST}`],
    { cwd: source, env: { OPERAD_PACKAGE_TEST: "1" } },
  );
  const counts = countJunit(existsSync(report) ? readFileSync(report, "utf8") : "");
  if (code !== 0 || counts.failed > 0 || counts.skipped > 0 || counts.passed === 0) {
    throw new Error(`the packaging test did not pass: ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`);
  }
}

/** The built tailscale library of this checkout, or of the main checkout of a work tree. */
function tailscaleLibrary(host: ReleaseHost, repo: string): string {
  const main = dirname(must(host, ["git", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"]).trim());
  const found = [repo, main].map((folder) => join(folder, LIBRARY)).find((file) => existsSync(file));
  if (found === undefined) throw new Error(`there is no ${LIBRARY}: run bash scripts/build-libtailscale.sh darwin-arm64`);
  return found;
}

const NOTED_PATHS: readonly string[] = ["src", "desktop/app", "desktop/src", "desktop/native", "ios", "skills", "docs/user"];

/** A draft of what changed since the last release, for the person who publishes to rewrite. */
export function releaseNotes(host: ReleaseHost, repo: string, sha: string, version: string): string {
  const last = must(host, ["git", "-C", repo, "tag", "--list", "v*", "--merged", sha, "--sort=-v:refname"])
    .split("\n")
    .find((tag) => tag !== "" && tag !== `v${version}`);
  const head = `# operad ${version}\n\n`;
  const foot = "\nFor Macs with Apple Silicon. Download the disk image, or run `brew install --cask hisea/tap/operad`.\n";
  if (last === undefined) {
    return `${head}The first download of operad. Open the disk image, move operad to Applications and open it: the app brings its server with it.\n${foot}`;
  }
  const subjects = must(host, ["git", "-C", repo, "log", "--no-merges", "--format=%s", `${last}..${sha}`, "--", ...NOTED_PATHS])
    .split("\n")
    .map((line) => line.replace(/\s*\([^()]*\d{6}-[a-z0-9]{4}[^()]*\)$/, "").trim())
    .filter((line) => line !== "" && !/^(Merge|Review)\b/.test(line));
  const changes = [...new Set(subjects)].map((line) => `- ${line}`).join("\n");
  return `${head}Changed since ${last.slice(1)}:\n\n${changes === "" ? "- Small fixes." : changes}\n${foot}`;
}

export interface Manifest {
  readonly version: string;
  readonly commit: string;
  readonly sha256: string;
  readonly identity: string;
  /** False when Apple was skipped: such a release is not published. */
  readonly notarized: boolean;
}

export interface PrepareReleaseOptions {
  readonly repo: string;
  readonly out: string;
  readonly commit: string;
  readonly sign: string;
  /** The notary profile's name; undefined skips Apple. */
  readonly profile: string | undefined;
  /** The updater's secret key file, whose public key the commit's app holds. */
  readonly key: string;
}

function clearOut(out: string): void {
  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(out)) {
    if (
      [MANIFEST, NOTES, RECIPE, UPDATE_MANIFEST, UPDATE_SIGNATURE].includes(name) ||
      /^operad-.*(\.dmg(\.sha256)?|\.tar\.gz)$/.test(name)
    ) {
      rmSync(join(out, name), { force: true });
    }
  }
}

export function prepareRelease(options: PrepareReleaseOptions, host: ReleaseHost): Manifest {
  const { repo, out, sign, profile } = options;
  if (sign === "-" && profile !== undefined) throw new Error("Apple notarizes no app signed ad hoc: use --skip-apple with --sign -");
  // First of all, so a run that stops leaves nothing to publish.
  clearOut(out);
  if (!existsSync(options.key)) throw new Error(`there is no updater key at ${options.key}: give --key`);
  const { sha, version } = releaseCommit(host, repo, options.commit);
  appKey(repo, sha);
  const library = tailscaleLibrary(host, repo);
  host.log(`Releasing operad ${version} (${sha.slice(0, 12)})`);
  const work = mkdtempSync(join(tmpdir(), "operad-release-"));
  host.log(`Working in ${work}`);
  // Removed however the run ends: a clone and a built app are hundreds of MB.
  try {
    return makeRelease(options, host, { sha, version, library, work });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** `nsh.json` of the commit and the updater's public key in it, which the installed app checks an update with. */
function appKey(repo: string, sha: string): { readonly config: NshConfig; readonly publicKey: string } {
  const config = configAt(repo, sha);
  const publicKey = (config["updater"] as { publicKey?: unknown } | undefined)?.publicKey;
  if (typeof publicKey !== "string" || publicKey === "") throw new Error(`desktop/app/nsh.json of ${sha.slice(0, 12)} has no updater.publicKey`);
  return { config, publicKey };
}

/** Writes the update of `app` into the out folder: its archive, and the signed manifest that names it. */
function makeUpdate(options: PrepareReleaseOptions, host: ReleaseHost, { sha, version, work }: Release, app: string): void {
  const { repo, out, key } = options;
  const { config, publicKey } = appKey(repo, sha);
  // Written again from the finished app, which carries Apple's ticket by now.
  const archive = join(out, archiveName(version));
  writeArchive(app, archive, (command, how) => must(host, command, how));
  // `nsh update-manifest` reads the version and the key from a nsh.json, and wants an entry module beside it.
  const entry = join(work, "manifest-entry");
  mkdirSync(entry);
  const stamped = stagedConfig(config, { version, build: commitOf(repo, sha).build });
  writeFileSync(join(entry, "nsh.json"), `${JSON.stringify(withReleaseFeed(stamped), null, 2)}\n`);
  writeFileSync(join(entry, "App.tsx"), "");
  must(host, ["nsh", "update-manifest", "--entry", entry, "--key", key, "--base-url", releaseUrl(version), "-o", out, archive]);
  const problems = updateProblems(out, version, publicKey);
  if (problems.length > 0) throw new Error(`the update would not be taken: ${problems.join("; ")}`);
}

interface Release {
  readonly sha: string;
  readonly version: string;
  /** The built tailscale library. */
  readonly library: string;
  /** The folder the release is built in. */
  readonly work: string;
}

function makeRelease(options: PrepareReleaseOptions, host: ReleaseHost, { sha, version, library, work }: Release): Manifest {
  const { repo, out, sign, profile } = options;
  // A clone of its own, so the test and the app are of the commit and nothing else.
  const source = join(work, "source");
  must(host, ["git", "clone", "--quiet", "--shared", "--no-checkout", repo, source]);
  must(host, ["git", "-C", source, "checkout", "--quiet", "--detach", sha]);
  mkdirSync(dirname(join(source, LIBRARY)), { recursive: true });
  cpSync(library, join(source, LIBRARY));
  must(host, [process.execPath, "install", "--frozen-lockfile"], { cwd: source });

  packagingTest(host, source, join(work, "packaging-test.xml"));

  const built = join(work, "app");
  const packaged = host.show(
    [process.execPath, "scripts/desktop-package.ts", "--release", "--sign", sign, "--commit", sha, "--out", built, "--repo", source],
    { cwd: source },
  );
  if (packaged !== 0) throw new Error(`packaging the app failed (${packaged})`);
  const app = join(built, "operad.app");
  if (profile !== undefined) {
    const zip = join(work, "operad.zip");
    must(host, ["ditto", "-c", "-k", "--keepParent", app, zip]);
    notarize(host, zip, profile);
    must(host, ["xcrun", "stapler", "staple", app]);
  }

  const contents = join(work, "image");
  mkdirSync(contents);
  must(host, ["ditto", app, join(contents, "operad.app")]);
  symlinkSync("/Applications", join(contents, "Applications"));
  const image = join(out, imageName(version));
  must(host, ["hdiutil", "create", "-volname", "operad", "-srcfolder", contents, "-fs", "HFS+", "-format", "UDZO", "-ov", image]);
  must(host, ["codesign", "--force", sign === "-" ? "--timestamp=none" : "--timestamp", "--sign", sign, image]);
  if (profile !== undefined) {
    notarize(host, image, profile);
    must(host, ["xcrun", "stapler", "staple", image]);
  }
  const { macos } = checkImage(host, image, version, profile !== undefined);
  makeUpdate(options, host, { sha, version, library, work }, app);

  const sha256 = sha256Of(readFileSync(image));
  const manifest: Manifest = { version, commit: sha, sha256, identity: sign, notarized: profile !== undefined };
  writeFileSync(`${image}.sha256`, `${sha256}  ${imageName(version)}\n`);
  writeFileSync(join(out, NOTES), releaseNotes(host, repo, sha, version));
  writeFileSync(join(out, RECIPE), caskText({ version, sha256, macos }));
  writeFileSync(join(out, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  host.log(`Made ${image}, its SHA-256, the update, ${NOTES} and ${RECIPE} in ${out}. Nothing was published.`);
  return manifest;
}

function readManifest(out: string): Manifest {
  const file = join(out, MANIFEST);
  if (!existsSync(file)) throw new Error(`there is no ${file}: run prepare first`);
  const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const { version, commit, sha256, identity, notarized } = value;
  if (
    typeof version !== "string" ||
    typeof commit !== "string" ||
    typeof sha256 !== "string" ||
    typeof identity !== "string" ||
    typeof notarized !== "boolean"
  ) {
    throw new Error(`${file} is not what prepare writes`);
  }
  return { version, commit, sha256, identity, notarized };
}

/** Refuses a release whose tag or GitHub release is already there. */
function refuseTaken(host: ReleaseHost, repo: string, tag: string): void {
  if (host.run(["git", "-C", repo, "rev-parse", "--quiet", "--verify", `refs/tags/${tag}`]).code === 0) {
    throw new Error(`the tag ${tag} exists`);
  }
  if (must(host, ["git", "-C", repo, "ls-remote", "--tags", "origin", `refs/tags/${tag}`]).trim() !== "") {
    throw new Error(`the tag ${tag} exists on origin`);
  }
  const view = host.run(["gh", "release", "view", tag, "--repo", RELEASE_REPOSITORY]);
  if (view.code === 0) throw new Error(`there is already a release ${tag}`);
  if (!view.stderr.includes("release not found")) throw new Error(`gh could not look for the release ${tag}: ${said(view)}`);
}

export async function publishRelease(options: { readonly repo: string; readonly out: string }, host: ReleaseHost): Promise<void> {
  const { repo, out } = options;
  const manifest = readManifest(out);
  const { version, sha256 } = manifest;
  if (!manifest.notarized || manifest.identity === "-") {
    throw new Error("this release was prepared without Apple (--skip-apple): it is not published");
  }
  const image = join(out, imageName(version));
  const hashFile = `${image}.sha256`;
  const notes = join(out, NOTES);
  const recipe = join(out, RECIPE);
  for (const file of [image, hashFile, notes, recipe]) {
    if (!existsSync(file)) throw new Error(`there is no ${file}: run prepare again`);
  }
  if (sha256Of(readFileSync(image)) !== sha256 || readFileSync(hashFile, "utf8") !== `${sha256}  ${imageName(version)}\n`) {
    throw new Error(`${image} or its SHA-256 changed since prepare: run prepare again`);
  }
  if (releaseCommit(host, repo, manifest.commit).version !== version) {
    throw new Error(`the commit ${manifest.commit.slice(0, 12)} is not version ${version}`);
  }
  const { publicKey } = appKey(repo, manifest.commit);
  const problems = updateProblems(out, version, publicKey);
  if (problems.length > 0) throw new Error(`the update in ${out} changed since prepare (run prepare again): ${problems.join("; ")}`);
  const { macos } = checkImage(host, image, version, true);
  const cask = caskText({ version, sha256, macos });
  if (readFileSync(recipe, "utf8") !== cask) throw new Error(`${recipe} changed since prepare: run prepare again`);
  const tag = `v${version}`;
  refuseTaken(host, repo, tag);

  const assets = [image, hashFile, ...updateFiles(version).map((name) => join(out, name))];
  must(host, [
    "gh", "release", "create", tag, ...assets, "--draft",
    "--repo", RELEASE_REPOSITORY, "--target", manifest.commit, "--title", `operad ${version}`, "--notes-file", notes,
  ]);
  checkDraft(host, tag, assets);
  must(host, ["gh", "release", "edit", tag, "--draft=false", "--latest", "--repo", RELEASE_REPOSITORY]);
  const latest = [UPDATE_MANIFEST, UPDATE_SIGNATURE].map((name) => [`${LATEST_URL}/${name}`, join(out, name)] as const);
  const archive = archiveName(version);
  for (const [url, file] of [[downloadUrl(version), image] as const, ...latest, [`${releaseUrl(version)}/${archive}`, join(out, archive)] as const]) {
    host.log(`Downloading ${url}`);
    const got = sha256Of(await host.download(url));
    const wanted = sha256Of(readFileSync(file));
    if (got !== wanted) {
      throw new Error(`${url} has SHA-256 ${got}, not ${wanted}: the release ${tag} is out and wrong, so remove it by hand and leave the tap as it is`);
    }
  }
  host.log(`The release ${tag} is out and its downloads are the prepared files.`);
  host.log(`Now put this in Casks/operad.rb of ${TAP_REPOSITORY}, with the commit message "operad ${version}":\n\n${cask}`);
}

/**
 * Refuses to go on unless the draft holds exactly these files, under their
 * names, each as it was uploaded. A draft that fails stays a draft, so no app
 * and no person is offered it.
 */
function checkDraft(host: ReleaseHost, tag: string, files: readonly string[]): void {
  const stays = (why: string): Error => new Error(`${why}: the release ${tag} stays a draft, so remove it by hand with \`gh release delete ${tag} --repo ${RELEASE_REPOSITORY}\``);
  const shown = JSON.parse(must(host, ["gh", "release", "view", tag, "--repo", RELEASE_REPOSITORY, "--json", "isDraft,assets"])) as {
    isDraft?: unknown;
    assets?: { name?: unknown }[];
  };
  if (shown.isDraft !== true) throw new Error(`the release ${tag} is not a draft, so it may be public before it was checked`);
  const names = files.map((file) => basename(file)).sort();
  const held = (shown.assets ?? []).map((asset) => String(asset.name)).sort();
  if (held.join("\n") !== names.join("\n")) throw stays(`the draft holds ${held.join(", ") || "nothing"}, not ${names.join(", ")}`);
  const folder = mkdtempSync(join(tmpdir(), "operad-release-draft-"));
  try {
    must(host, ["gh", "release", "download", tag, "--repo", RELEASE_REPOSITORY, "--dir", folder]);
    for (const file of files) {
      const copy = join(folder, basename(file));
      if (!existsSync(copy) || sha256Of(readFileSync(copy)) !== sha256Of(readFileSync(file))) {
        throw stays(`the draft's ${basename(file)} is not the prepared file`);
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const USAGE = `usage: bun scripts/release.ts prepare --sign <identity> (--notary-profile <name> | --skip-apple) [--commit <rev>] [--out <dir>] [--key <updater .secret>]
       bun scripts/release.ts publish --out <dir>`;

async function main(args: readonly string[]): Promise<number> {
  const [what] = args;
  const out = optionOf(args, "--out");
  if (what === "publish" && out !== undefined) {
    await publishRelease({ repo: REPO_ROOT, out: resolve(out) }, realReleaseHost);
    return 0;
  }
  const sign = optionOf(args, "--sign");
  const profile = optionOf(args, "--notary-profile");
  if (what !== "prepare" || sign === undefined || (profile === undefined) !== args.includes("--skip-apple")) {
    console.error(USAGE);
    return 2;
  }
  const key = resolve(optionOf(args, "--key") ?? join(homeOf(), DESKTOP_UPDATER_KEY));
  prepareRelease(
    { repo: REPO_ROOT, out: resolve(out ?? join(REPO_ROOT, "dist", "release")), commit: optionOf(args, "--commit") ?? "HEAD", sign, profile, key },
    realReleaseHost,
  );
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(`release: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
