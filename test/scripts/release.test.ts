// scripts/release.ts: where it decides to go on or to stop. git is real, on
// repositories of the test's own; Apple's programs, hdiutil, gh and the build
// are fakes, so nothing here reaches a network.
import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCommand, type CommandResult } from "../../scripts/desktop-package.ts";
import {
  checkImage,
  lowestMacos,
  prepareRelease,
  publishRelease,
  releaseNotes,
  sha256Of,
  type Manifest,
  type PrepareReleaseOptions,
  type ReleaseHost,
} from "../../scripts/release.ts";
import { caskText, imageName } from "../../scripts/release-cask.ts";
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
}

/** A checkout of two commits, both on its origin's main, with the tailscale library built. */
async function world(): Promise<World> {
  const root = await tempRoot();
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", repo);
  mkdirSync(join(repo, "desktop/app"), { recursive: true });
  writeFileSync(join(repo, "desktop/app/nsh.json"), JSON.stringify({ version: "0.7.0" }));
  writeFileSync(join(repo, ".gitignore"), `${LIBRARY}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "one");
  commit(repo, "src/a.ts", "two");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  mkdirSync(dirname(join(repo, LIBRARY)), { recursive: true });
  writeFileSync(join(repo, LIBRARY), "library");
  return { root, repo, origin, out: join(root, "out") };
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
  /** What the download gives instead of what was uploaded. */
  readonly downloads?: string | undefined;
}

const PASSED = '<testcase name="a" />';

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
  let uploaded: Uint8Array | undefined;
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
    if (program === "gh" && second === "view") return behaviour.releaseExists === true ? ok() : no("release not found");
    if (program === "gh" && second === "create") uploaded = readFileSync(command[4] ?? "");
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
      return behaviour.downloads === undefined ? (uploaded ?? new Uint8Array()) : Buffer.from(behaviour.downloads);
    },
    log: (line) => lines.push(line),
  };
}

function options(at: World, more: Partial<PrepareReleaseOptions> = {}): PrepareReleaseOptions {
  return { repo: at.repo, out: at.out, commit: "HEAD", sign: "Developer ID Application: A (T)", profile: "operad-notary", ...more };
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
  test("releases the prepared commit, downloads the file back and only then says the tap's change", async () => {
    const { at, manifest } = await prepared();
    const host = fake();
    await publishRelease({ repo: at.repo, out: at.out }, host);
    const image = join(at.out, imageName(VERSION));
    expect(uploads(host.calls)).toEqual([
      `gh release create v0.7.2 ${image} ${image}.sha256 --repo hisea/operad --target ${manifest.commit} --title operad 0.7.2 --notes-file ${join(at.out, "release-notes.md")}`,
    ]);
    expect(host.calls.at(-1)).toBe("download https://github.com/hisea/operad/releases/download/v0.7.2/operad-0.7.2-arm64.dmg");
    expect(host.lines.at(-1)).toContain("Casks/operad.rb of hisea/homebrew-tap");
    expect(host.lines.at(-1)).toContain(readFileSync(join(at.out, "operad.rb"), "utf8"));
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
