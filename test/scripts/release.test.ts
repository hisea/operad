// scripts/release.ts: where it decides to go on or to stop. git is real, on
// repositories of the test's own; Apple's programs, hdiutil, gh and the build
// are fakes, so nothing here reaches a network.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { runCommand, type CommandResult } from "../../scripts/desktop-package.ts";
import {
  checkImage,
  lowestMacos,
  prepareRelease,
  publishRelease,
  releaseNotes,
  type Manifest,
  type PrepareReleaseOptions,
  type ReleaseHost,
} from "../../scripts/release.ts";
import { caskText, imageName } from "../../scripts/release-cask.ts";
import { manifestSigned, sha256Of, updateProblems } from "../../scripts/release-feed.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const LIBRARY = "src/connection/tailnet/native/darwin-arm64/libtailscale.dylib";
const MACH_O = Buffer.from("cffaedfe", "hex");
const VERSION = "0.7.2";
const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });
const no = (stderr: string): CommandResult => ({ code: 1, stdout: "", stderr });

function git(cwd: string, ...args: string[]): string {
  const done = runCommand(["git", "-C", cwd, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args]);
  if (done.code !== 0) throw new Error(done.stderr);
  return done.stdout.trim();
}

function commit(repo: string, file: string, message: string): void {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  appendFileSync(join(repo, file), `${message}\n`);
  git(repo, "add", file);
  git(repo, "commit", "-qm", message);
}

interface World {
  readonly root: string;
  readonly repo: string;
  readonly origin: string;
  readonly out: string;
  readonly key: string;
}

/** A checkout of two commits, both on its origin's main, with the tailscale library built. */
async function world(): Promise<World> {
  const root = await tempRoot();
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", repo);
  mkdirSync(join(repo, "desktop/app"), { recursive: true });
  writeFileSync(join(repo, "desktop/app/nsh.json"), JSON.stringify({ id: "io.operad.desktop", version: "0.7.0", updater: { publicKey: PUBLIC_KEY } }));
  writeFileSync(join(repo, ".gitignore"), `${LIBRARY}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "one");
  commit(repo, "src/a.ts", "two");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  mkdirSync(dirname(join(repo, LIBRARY)), { recursive: true });
  writeFileSync(join(repo, LIBRARY), "library");
  // The fake nsh signs with its own key; the file only has to be there.
  writeFileSync(join(root, "updater.secret"), "not a real key");
  return { root, repo, origin, out: join(root, "out"), key: join(root, "updater.secret") };
}

interface Behaviour {
  /** notarytool's status by submission: the app's first, then the image's. */
  readonly statuses?: readonly string[];
  /** The packaging test's report, and its exit status. */
  readonly testCases?: string | undefined;
  readonly testExit?: number;
  /** A program that fails when it is asked to check. */
  readonly failing?: string | undefined;
  readonly releaseExists?: boolean;
  /** What a public download gives instead of what was uploaded. */
  readonly downloads?: string | undefined;
  /** `nsh update-manifest` signs with another key than the app's. */
  readonly otherKey?: boolean;
  /** The version the manifest says instead of the release's. */
  readonly manifestVersion?: string | undefined;
  /** An asset GitHub does not end up holding, and one it holds changed. */
  readonly dropped?: string | undefined;
  readonly altered?: string | undefined;
}

const PASSED = '<testcase name="a" />';

/** A key pair of the test's own, and its public key as `nsh keygen` writes one. */
function updaterKey(): { readonly publicKey: string; readonly sign: (manifest: Buffer) => string } {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = Buffer.from(String(pair.publicKey.export({ format: "jwk" }).x), "base64url").toString("base64");
  return { publicKey, sign: (manifest) => sign(null, Buffer.concat([Buffer.from("nsh-updater-manifest\0"), manifest]), pair.privateKey).toString("base64") };
}

const APP_KEY = updaterKey();
const PUBLIC_KEY = APP_KEY.publicKey;

/** What `nsh update-manifest` writes for the one archive it is given. */
function writeUpdate(command: readonly string[], behaviour: Behaviour): void {
  const value = (name: string): string => command[command.indexOf(name) + 1] ?? "";
  const archive = command.at(-1) ?? "";
  const bytes = readFileSync(archive);
  const config = JSON.parse(readFileSync(join(value("--entry"), "nsh.json"), "utf8")) as { version: string };
  const manifest = Buffer.from(
    JSON.stringify({
      version: behaviour.manifestVersion ?? config.version,
      platforms: { "macos-aarch64": { url: `${value("--base-url")}/${basename(archive)}`, sha256: sha256Of(bytes), size: bytes.length } },
    }),
  );
  writeFileSync(join(value("-o"), "latest.json"), manifest);
  writeFileSync(join(value("-o"), "latest.json.sig"), (behaviour.otherKey === true ? updaterKey() : APP_KEY).sign(manifest));
}

/**
 * GitHub for one release, on this machine: its assets are served where
 * GitHub serves them, the public one also under `releases/latest`, and
 * nothing of a draft is.
 */
function standInGitHub(behaviour: Behaviour) {
  const assets = new Map<string, Uint8Array>();
  const release = { tag: "", draft: true };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { origin, pathname } = new URL(request.url);
      const [, under = "", name = ""] = /^\/hisea\/operad\/releases\/(latest\/download|download\/[^/]+)\/(.+)$/.exec(pathname) ?? [];
      if (release.draft) return new Response("", { status: 404 });
      if (under === "latest/download") return Response.redirect(`${origin}/hisea/operad/releases/download/${release.tag}/${name}`, 302);
      const bytes = under === `download/${release.tag}` ? assets.get(name) : undefined;
      return bytes === undefined ? new Response("", { status: 404 }) : new Response(behaviour.downloads ?? bytes);
    },
  });
  return {
    assets,
    release,
    create(tag: string, files: readonly string[], draft: boolean): void {
      release.tag = tag;
      release.draft = draft;
      for (const file of files) {
        if (basename(file) === behaviour.dropped) continue;
        assets.set(basename(file), basename(file) === behaviour.altered ? Buffer.from("something else") : readFileSync(file));
      }
    },
    async download(url: string): Promise<Uint8Array> {
      const answer = await fetch(url.replace("https://github.com", `http://127.0.0.1:${server.port}`));
      if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
      return await answer.bytes();
    },
    stop: () => server.stop(true),
  };
}

const standIns: ReturnType<typeof standInGitHub>[] = [];
afterEach(async () => {
  for (const one of standIns.splice(0)) await one.stop();
});

/** A host whose outside programs are fakes; `calls` holds what was asked, one line each. */
function fake(behaviour: Behaviour = {}): ReleaseHost & {
  readonly calls: string[];
  readonly lines: string[];
  /** What each shown command was given. */
  readonly shown: { readonly command: string; readonly env: Readonly<Record<string, string | undefined>> }[];
} {
  const calls: string[] = [];
  const shown: { command: string; env: Readonly<Record<string, string | undefined>> }[] = [];
  const lines: string[] = [];
  let submissions = 0;
  const github = standInGitHub(behaviour);
  standIns.push(github);
  const appAt = (folder: string): void => {
    mkdirSync(join(folder, "Contents/MacOS"), { recursive: true });
    writeFileSync(join(folder, "Contents/MacOS/operad"), MACH_O);
  };
  const run: ReleaseHost["run"] = (command, options) => {
    const [program, first = "", second = ""] = command;
    const last = command.at(-1) ?? "";
    if (program === "git") return runCommand(command, options?.cwd === undefined ? {} : { cwd: options.cwd });
    calls.push(command.join(" "));
    if (behaviour.failing !== undefined && command.join(" ").startsWith(behaviour.failing)) return no("rejected: source=Unnotarized");
    if (program === "xcrun" && first === "notarytool") {
      if (second === "log") return ok("Apple's log: the signature of the binary is invalid");
      const status = behaviour.statuses?.[submissions] ?? "Accepted";
      submissions += 1;
      return ok(JSON.stringify({ id: `sub-${submissions}`, status }));
    }
    if (program === "hdiutil" && first === "create") writeFileSync(last, "the image");
    if (program === "hdiutil" && first === "attach") appAt(join(command.at(-2) ?? "", "operad.app"));
    if (program === "ditto" && first === "-c") writeFileSync(last, "zip");
    else if (program === "ditto") cpSync(first, second, { recursive: true });
    if (program === "plutil") return ok(second === "LSMinimumSystemVersion" ? "14.0\n" : `${VERSION}\n`);
    if (program === "vtool") return ok("      cmd LC_BUILD_VERSION\n    minos 13.0\n      sdk 26.0\n");
    if (program === "tar") writeFileSync(command[command.indexOf("-czf") + 1] ?? "", "the archive");
    if (program === "nsh") writeUpdate(command, behaviour);
    if (program === "gh" && second === "view") {
      if (command.includes("--json")) return ok(JSON.stringify({ isDraft: github.release.draft, assets: [...github.assets.keys()].map((name) => ({ name })) }));
      return behaviour.releaseExists === true ? ok() : no("release not found");
    }
    if (program === "gh" && second === "create") github.create(command[3] ?? "", command.slice(4, command.indexOf("--draft")), command.includes("--draft"));
    if (program === "gh" && second === "download") {
      for (const [name, bytes] of github.assets) writeFileSync(join(command[command.indexOf("--dir") + 1] ?? "", name), bytes);
    }
    if (program === "gh" && second === "edit" && command.includes("--draft=false")) github.release.draft = false;
    return ok();
  };
  return {
    calls,
    lines,
    shown,
    run,
    show: (command, options) => {
      shown.push({ command: command.join(" "), env: options?.env ?? {} });
      calls.push(command.slice(1).join(" "));
      const report = command.find((word) => word.startsWith("--reporter-outfile="))?.split("=")[1];
      if (report !== undefined) {
        if (behaviour.testCases !== "") writeFileSync(report, behaviour.testCases ?? PASSED);
        return behaviour.testExit ?? 0;
      }
      appAt(join(command[command.indexOf("--out") + 1] ?? "", "operad.app"));
      return 0;
    },
    download: async (url) => {
      calls.push(`download ${url}`);
      return await github.download(url);
    },
    log: (line) => lines.push(line),
  };
}

function options(at: World, more: Partial<PrepareReleaseOptions> = {}): PrepareReleaseOptions {
  return { repo: at.repo, out: at.out, key: at.key, commit: "HEAD", sign: "Developer ID Application: A (T)", profile: "operad-notary", ...more };
}

const made = (at: World): boolean => existsSync(join(at.out, "release.json"));

describe("prepare", () => {
  test("tests, builds, notarizes the app and then the image, checks a copy out of the image and writes the release", async () => {
    const at = await world();
    const host = fake();
    const manifest = prepareRelease(options(at), host);
    const image = join(at.out, imageName(VERSION));
    const sha256 = sha256Of(readFileSync(image));
    expect(manifest).toEqual({
      version: VERSION,
      commit: git(at.repo, "rev-parse", "HEAD"),
      sha256,
      identity: "Developer ID Application: A (T)",
      notarized: true,
    });
    expect(JSON.parse(readFileSync(join(at.out, "release.json"), "utf8"))).toEqual(manifest);
    expect(readFileSync(`${image}.sha256`, "utf8")).toBe(`${sha256}  operad-0.7.2-arm64.dmg\n`);
    expect(readFileSync(join(at.out, "operad.rb"), "utf8")).toBe(caskText({ version: VERSION, sha256, macos: "sonoma" }));
    expect(readFileSync(join(at.out, "release-notes.md"), "utf8")).toStartWith("# operad 0.7.2\n");

    const order = (start: string): number => host.calls.findIndex((call) => call.includes(start));
    const steps = [
      "desktop-package.test.ts",
      "scripts/desktop-package.ts --release",
      "notarytool submit",
      "stapler staple",
      "hdiutil create",
      "codesign --force",
      "hdiutil attach",
      "spctl -a -t exec",
      "spctl -a -t open --context context:primary-signature",
      "tar --no-mac-metadata",
      "nsh update-manifest",
    ];
    expect(steps.map(order)).toEqual(steps.map(order).toSorted((a, b) => a - b));
    expect(steps.map(order)).not.toContain(-1);
    // Without this the packaging test's cases are off.
    expect(host.shown.find((one) => one.command.includes("desktop-package.test.ts"))?.env["OPERAD_PACKAGE_TEST"]).toBe("1");
    // Both the app and the image, by the profile's name only; nothing is published.
    const submitted = host.calls.filter((call) => call.startsWith("xcrun notarytool submit"));
    expect(submitted.map((call) => call.includes("--keychain-profile operad-notary --wait"))).toEqual([true, true]);
    expect(host.calls.filter((call) => call.startsWith("xcrun stapler staple"))).toHaveLength(2);
    expect(host.calls.filter((call) => call.startsWith("gh "))).toEqual([]);
    // The update: the finished app's archive and a manifest that names it under this release's tag, signed with the key file.
    expect(host.calls.find((call) => call.startsWith("nsh update-manifest"))).toContain(`--key ${at.key} --base-url https://github.com/hisea/operad/releases/download/v${VERSION}`);
    expect(updateProblems(at.out, VERSION, PUBLIC_KEY)).toEqual([]);
  });

  test.each([
    ["is signed with another key than the app's", { otherKey: true }, "is not a signature of latest.json"],
    ["says an older version", { manifestVersion: "0.7.1" }, "is of version 0.7.1, not 0.7.2"],
  ] as const)("stops when the update %s", async (_what, behaviour, says) => {
    const at = await world();
    expect(() => prepareRelease(options(at), fake(behaviour))).toThrow(says);
    expect(made(at)).toBe(false);
  });

  test("needs the updater key file, before anything is built", async () => {
    const at = await world();
    const host = fake();
    expect(() => prepareRelease(options(at, { key: join(at.root, "none.secret") }), host)).toThrow("there is no updater key");
    expect(host.calls).toEqual([]);
  });

  test.each([
    ["the app", ["Invalid"], 1],
    ["the image", ["Accepted", "Invalid"], 2],
  ] as const)("a rejected notarization of %s prints Apple's log and stops everything", async (_what, statuses, rejected) => {
    const at = await world();
    const host = fake({ statuses });
    expect(() => prepareRelease(options(at), host)).toThrow("Apple did not accept");
    expect(host.lines).toContain("Apple's log: the signature of the binary is invalid");
    expect(host.calls).toContain(`xcrun notarytool log sub-${rejected} --keychain-profile operad-notary`);
    // Nothing after the rejection.
    expect(host.calls.at(-1)).toStartWith("xcrun notarytool log");
    expect(made(at)).toBe(false);
    // The clone and the built app do not stay behind.
    const work = host.lines.find((line) => line.startsWith("Working in "))?.slice("Working in ".length);
    expect(work).toBeDefined();
    expect(existsSync(work ?? "")).toBe(false);
  });

  test.each([
    ["a case fails", { testCases: `${PASSED}<testcase name="b"><failure /></testcase>`, testExit: 1 }],
    ["a case is skipped", { testCases: `${PASSED}<testcase name="b"><skipped /></testcase>` }],
    ["no case runs", { testCases: "<testsuites />" }],
    ["no report is written", { testCases: "" }],
    ["bun fails", { testExit: 1 }],
  ] as const)("stops before it signs anything when %s in the packaging test", async (_what, behaviour) => {
    const at = await world();
    const host = fake(behaviour);
    expect(() => prepareRelease(options(at), host)).toThrow("the packaging test did not pass");
    expect(host.calls.filter((call) => /desktop-package\.ts|codesign|xcrun|hdiutil/.test(call))).toEqual([]);
    expect(made(at)).toBe(false);
  });

  test("a run that stops leaves nothing of an earlier one to publish", async () => {
    const at = await world();
    prepareRelease(options(at), fake());
    expect(() => prepareRelease(options(at), fake({ statuses: ["Invalid"] }))).toThrow();
    expect(made(at)).toBe(false);
    expect(existsSync(join(at.out, imageName(VERSION)))).toBe(false);
  });

  test("stops when the copy out of the image is refused as a person's Mac would", async () => {
    const at = await world();
    expect(() => prepareRelease(options(at), fake({ failing: "spctl -a -t exec" }))).toThrow("would be refused");
    expect(made(at)).toBe(false);
  });

  test("refuses a commit that is not on origin's main", async () => {
    const at = await world();
    commit(at.repo, "src/a.ts", "not pushed");
    const host = fake();
    expect(() => prepareRelease(options(at), host)).toThrow("is not on origin's main");
    expect(host.calls).toEqual([]);
  });

  test("refuses a shallow clone, whose commit count would be a wrong version", async () => {
    const at = await world();
    const shallow = join(at.root, "shallow");
    git(at.root, "clone", "-q", "--depth", "1", `file://${at.origin}`, shallow);
    const host = fake();
    expect(() => prepareRelease(options(at, { repo: shallow }), host)).toThrow("shallow");
    expect(host.calls).toEqual([]);
  });

  test("--skip-apple asks Apple nothing, and publish refuses what it made", async () => {
    const at = await world();
    const host = fake();
    const manifest = prepareRelease(options(at, { sign: "-", profile: undefined }), host);
    expect(manifest.notarized).toBe(false);
    expect(host.calls.filter((call) => /notarytool|stapler|spctl/.test(call))).toEqual([]);
    const publishing = fake();
    await expect(publishRelease({ repo: at.repo, out: at.out }, publishing)).rejects.toThrow("--skip-apple");
    expect(publishing.calls).toEqual([]);
  });

  test("refuses to send an app signed ad hoc to Apple", async () => {
    const at = await world();
    expect(() => prepareRelease(options(at, { sign: "-" }), fake())).toThrow("--skip-apple");
  });

  test("needs a notary profile or --skip-apple, not neither and not both", () => {
    const script = join(import.meta.dir, "../../scripts/release.ts");
    for (const args of [["prepare", "--sign", "-"], ["prepare", "--sign", "-", "--skip-apple", "--notary-profile", "p"], ["publish"]]) {
      expect(runCommand([process.execPath, script, ...args]).code).toBe(2);
    }
  });
});

async function prepared(): Promise<{ readonly at: World; readonly manifest: Manifest }> {
  const at = await world();
  return { at, manifest: prepareRelease(options(at), fake()) };
}

const uploads = (calls: readonly string[]): string[] => calls.filter((call) => call.startsWith("gh release create"));

describe("publish", () => {
  test("uploads a draft, checks it, makes it public, downloads the files back and only then says the tap's change", async () => {
    const { at, manifest } = await prepared();
    const host = fake();
    await publishRelease({ repo: at.repo, out: at.out }, host);
    const image = join(at.out, imageName(VERSION));
    const files = ["latest.json", "latest.json.sig", "operad-0.7.2-macos-aarch64.tar.gz"].map((name) => join(at.out, name)).join(" ");
    expect(uploads(host.calls)).toEqual([
      `gh release create v0.7.2 ${image} ${image}.sha256 ${files} --draft --repo hisea/operad --target ${manifest.commit} --title operad 0.7.2 --notes-file ${join(at.out, "release-notes.md")}`,
    ]);
    const order = ["gh release create", "--json isDraft,assets", "gh release download", "gh release edit v0.7.2 --draft=false --latest", "download https://"];
    const places = order.map((step) => host.calls.findIndex((call) => call.includes(step)));
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(places).not.toContain(-1);
    // The stand-in answers these as GitHub does: the update from where the apps look.
    expect(host.calls.filter((call) => call.startsWith("download "))).toEqual([
      "download https://github.com/hisea/operad/releases/download/v0.7.2/operad-0.7.2-arm64.dmg",
      "download https://github.com/hisea/operad/releases/latest/download/latest.json",
      "download https://github.com/hisea/operad/releases/latest/download/latest.json.sig",
      "download https://github.com/hisea/operad/releases/download/v0.7.2/operad-0.7.2-macos-aarch64.tar.gz",
    ]);
    expect(host.lines.at(-1)).toContain("Casks/operad.rb of hisea/homebrew-tap");
    expect(host.lines.at(-1)).toContain(readFileSync(join(at.out, "operad.rb"), "utf8"));
  });

  test.each([
    ["lacks the signature", { dropped: "latest.json.sig" }, "the draft holds"],
    ["lacks the archive", { dropped: "operad-0.7.2-macos-aarch64.tar.gz" }, "the draft holds"],
    ["holds another manifest", { altered: "latest.json" }, "latest.json is not the prepared file"],
  ] as const)("a draft that %s is not made public", async (_what, behaviour, says) => {
    const { at } = await prepared();
    const host = fake(behaviour);
    await expect(publishRelease({ repo: at.repo, out: at.out }, host)).rejects.toThrow(says);
    expect(host.calls.filter((call) => call.startsWith("gh release edit"))).toEqual([]);
    expect(host.lines.filter((line) => line.includes("Casks/operad.rb"))).toEqual([]);
  });

  test("a download with another hash fails and says no change for the tap", async () => {
    const { at } = await prepared();
    const host = fake({ downloads: "something else" });
    await expect(publishRelease({ repo: at.repo, out: at.out }, host)).rejects.toThrow("has SHA-256");
    expect(host.lines.filter((line) => line.includes("Casks/operad.rb"))).toEqual([]);
  });

  interface Refusal {
    readonly name: string;
    readonly says: string;
    readonly change?: (at: World) => void;
    readonly behaviour?: Behaviour;
  }

  const refusals: readonly Refusal[] = [
    { name: "the image changed", says: "changed since prepare", change: (at) => appendFileSync(join(at.out, imageName(VERSION)), "!") },
    { name: "the hash file changed", says: "changed since prepare", change: (at) => appendFileSync(join(at.out, `${imageName(VERSION)}.sha256`), "!") },
    { name: "the manifest changed", says: "is not a signature of latest.json", change: (at) => appendFileSync(join(at.out, "latest.json"), " ") },
    { name: "the archive changed", says: "is not the archive latest.json names", change: (at) => appendFileSync(join(at.out, "operad-0.7.2-macos-aarch64.tar.gz"), "!") },
    { name: "the signature is gone", says: "there is no latest.json.sig", change: (at) => rmSync(join(at.out, "latest.json.sig")) },
    { name: "the recipe changed", says: "operad.rb changed since prepare", change: (at) => appendFileSync(join(at.out, "operad.rb"), "# more\n") },
    { name: "the commit left origin's main", says: "not on origin's main", change: (at) => void git(at.origin, "update-ref", "refs/heads/main", "refs/heads/main~1") },
    { name: "the tag exists here", says: "the tag v0.7.2 exists", change: (at) => void git(at.repo, "tag", "v0.7.2") },
    { name: "the tag exists on origin", says: "exists", change: (at) => void git(at.origin, "tag", "v0.7.2", "main") },
    { name: "the release exists", says: "already a release v0.7.2", behaviour: { releaseExists: true } },
    { name: "Gatekeeper refuses the app now", says: "would be refused", behaviour: { failing: "spctl -a -t exec" } },
    { name: "the image's ticket is gone", says: "would be refused", behaviour: { failing: "xcrun stapler validate" } },
    { name: "a signature is broken", says: "would be refused", behaviour: { failing: "codesign --verify --deep" } },
    { name: "gh cannot look", says: "gh could not look", behaviour: { failing: "gh release view" } },
  ];

  test.each(refusals.map((one) => [one.name, one] as const))("uploads nothing when %s", async (_name, { says, change, behaviour }) => {
    const { at } = await prepared();
    change?.(at);
    const host = fake(behaviour);
    await expect(publishRelease({ repo: at.repo, out: at.out }, host)).rejects.toThrow(says);
    expect(uploads(host.calls)).toEqual([]);
  });
});

test("the image must hold the version that was prepared", async () => {
  const root = await tempRoot();
  expect(() => checkImage(fake(), join(root, "operad.dmg"), "0.7.3", true)).toThrow("is version 0.7.2, not 0.7.3");
});

test.each([
  ["Info.plist alone", "    minos 11.0\n", "14.0"],
  ["a program that needs more", "    minos 15.0\n", "15.0"],
  ["an older kind of load command", "      cmd LC_VERSION_MIN_MACOSX\n  cmdsize 16\n  version 26.0\n      sdk 26.0\n", "26.0"],
])("the lowest macOS is the highest asked for: %s", async (_name, shown, lowest) => {
  const app = join(await tempRoot(), "operad.app");
  mkdirSync(join(app, "Contents"), { recursive: true });
  writeFileSync(join(app, "Contents/program"), MACH_O);
  const host: ReleaseHost = { ...fake(), run: (command) => ok(command[0] === "vtool" ? shown : "14.0\n") };
  expect(lowestMacos(host, app)).toBe(lowest);
});

test("the notes of a later release list what changed for people since the last tag", async () => {
  const at = await world();
  git(at.repo, "tag", "v0.7.2");
  commit(at.repo, "src/a.ts", "Show the queue in the inbox (261222-abcd)");
  commit(at.repo, "test/a.test.ts", "Test the queue");
  commit(at.repo, "src/b.ts", "Review 261222-zzzz: names");
  const notes = releaseNotes(fake(), at.repo, git(at.repo, "rev-parse", "HEAD"), "0.7.5");
  expect(notes).toContain("Changed since 0.7.2:\n\n- Show the queue in the inbox\n\n");
  expect(notes).toContain("brew install --cask hisea/tap/operad");
});


test("a manifest nsh itself signed is taken with its key, and not with another or once it changed", () => {
  // Made with `nsh keygen` and `nsh update-manifest` of nsh 0.10.1; the secret key was not kept.
  const read = (name: string): Buffer => readFileSync(join(import.meta.dir, "fixtures/update-feed", name));
  const [manifest, signature, publicKey] = [read("latest.json"), read("latest.json.sig").toString("utf8"), read("key.pub").toString("utf8")];
  expect(manifestSigned(publicKey, manifest, signature)).toBe(true);
  expect(manifestSigned(PUBLIC_KEY, manifest, signature)).toBe(false);
  expect(manifestSigned(publicKey, Buffer.concat([manifest, Buffer.from(" ")]), signature)).toBe(false);
});
