// The desktop app's packaging and update feed (scripts/desktop-package.ts,
// scripts/desktop-publish.ts), for real: the desktop app of this repository's
// commit, in a repository of its own, packaged once with `nsh package`,
// signed ad hoc with the Hardened Runtime, and published into a feed with a
// throwaway updater key made in this test's folder. It needs a Mac with nsh
// (MAC_TEST_FILES), and runs alone (SERIAL_TEST_FILES): the first package of a
// folder builds nsh's release runner and the app's native crates, minutes of
// compiling, which is why the tests that may package have long timeouts. Every
// case uses the one folder `dist`, so only that first package compiles. Each
// case makes what it needs (the updater key, the packaged app) when no case
// before it did, so one can be run alone, as the check reruns a failed test.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readPng } from "../../desktop/scripts/macos-icon.ts";
import { signatureProblems } from "../../scripts/desktop-package.ts";

const ROOT = resolve(import.meta.dir, "../..");
// Off while no app package is released (owner, 2026-12-22): it builds for many
// minutes. OPERAD_PACKAGE_TEST=1 runs it, before a release at the latest.
const asked = process.env.OPERAD_PACKAGE_TEST === "1";
if (!asked) console.warn("the packaging test is off: set OPERAD_PACKAGE_TEST=1 to run it");
const ready = asked && process.platform === "darwin" && Bun.which("nsh") !== null && Bun.which("codesign") !== null;
/** Compiling nsh's release runner for a new folder takes minutes; nothing here waits on time. */
const BUILD_MS = 900_000;
const LAUNCH_PATH = "/opt/operad-test/bin:/usr/bin:/bin";

let root = "";
let repo = "";
let keys = "";
let dist = "";
let feed = "";

function run(cmd: readonly string[], cwd = ROOT): { code: number; out: string } {
  // A packaging command compiles for minutes and says nothing until it ends: a
  // line before each shows the check that the test is at work.
  const script = cmd.find((word) => word.startsWith("scripts/desktop-"));
  if (script !== undefined) process.stderr.write(`desktop package test: ${script} ${cmd.includes("--release") ? "--release" : ""}\n`);
  const done = Bun.spawnSync({ cmd: [...cmd], cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { code: done.exitCode, out: `${done.stdout.toString()}${done.stderr.toString()}` };
}

function git(...args: string[]): string {
  const done = run(["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], repo);
  if (done.code !== 0) throw new Error(done.out);
  return done.out.trim();
}

function write(file: string, text: string): void {
  mkdirSync(join(repo, file, ".."), { recursive: true });
  writeFileSync(join(repo, file), text);
}

function commit(message: string): void {
  git("add", "-A");
  git("commit", "-q", "-m", message);
}

function publish(): { code: number; out: string } {
  return run([
    process.execPath, "scripts/desktop-publish.ts",
    "--repo", repo, "--feed", feed, "--work", dist,
    "--key", join(keys, "updater.secret"), "--sign", "-", "--launch-path", LAUNCH_PATH,
  ]);
}

function manifest(): { version: string; platforms: Record<string, { url: string }>; package?: { build: number; url: string } } {
  return JSON.parse(readFileSync(join(feed, "latest.json"), "utf8")) as ReturnType<typeof manifest>;
}

function setKey(): { code: number; out: string } {
  return run([process.execPath, "scripts/desktop-package.ts", "set-key", join(keys, "updater.pub"), "--repo", repo]);
}

/** The repository with the updater key committed: its second commit. */
function ensureKey(): void {
  if (git("log", "--format=%s").split("\n").includes("the updater key")) return;
  const set = setKey();
  if (set.code !== 0) throw new Error(set.out);
  commit("the updater key");
}

let packaging: { code: number; out: string } | undefined;

/** `dist/operad.app`, packaged by the first case that needs it. */
function packageOnce(): { code: number; out: string } {
  ensureKey();
  packaging ??= run([process.execPath, "scripts/desktop-package.ts", "--sign", "-", "--repo", repo, "--out", dist, "--launch-path", LAUNCH_PATH]);
  return packaging;
}

beforeAll(() => {
  if (!ready) return;
  root = realpathSync(mkdtempSync(join(tmpdir(), "desktop-package-")));
  repo = join(root, "repo");
  keys = join(root, "keys");
  dist = join(root, "dist");
  feed = join(root, "feed");
  mkdirSync(repo);
  mkdirSync(keys);
  const made = run(["nsh", "keygen", join(keys, "updater")]);
  if (made.code !== 0) throw new Error(made.out);
  git("init", "-q", "-b", "main");
  // This repository's desktop app, with a version of the test's own and no updater key.
  const archive = join(root, "desktop.tar");
  for (const cmd of [["git", "archive", "-o", archive, "HEAD", "desktop"], ["tar", "-xf", archive, "-C", repo]]) {
    const done = run(cmd);
    if (done.code !== 0) throw new Error(done.out);
  }
  const config = JSON.parse(readFileSync(join(repo, "desktop/app/nsh.json"), "utf8")) as Record<string, unknown>;
  delete config["updater"];
  write("desktop/app/nsh.json", `${JSON.stringify({ ...config, version: "1.4.0", build: 1 }, null, 2)}\n`);
  commit("one");
});

afterAll(() => {
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

test.skipIf(!ready)("refuses to package an app whose nsh.json has no updater key, and set-key writes it", () => {
  const refused = run([process.execPath, "scripts/desktop-package.ts", "--sign", "-", "--repo", repo, "--out", dist]);
  expect(refused.code).toBe(1);
  expect(refused.out).toContain("has no updater.publicKey");
  const set = setKey();
  expect(set.code).toBe(0);
  const config = JSON.parse(readFileSync(join(repo, "desktop/app/nsh.json"), "utf8")) as { updater: { publicKey: string; packages: { roots: string[] } } };
  const publicKey = readFileSync(join(keys, "updater.pub"), "utf8").trim();
  expect(config.updater.publicKey).toBe(publicKey);
  expect(config.updater.packages.roots).toEqual([publicKey]);
  commit("the updater key");
});

test.skipIf(!ready)("packages a signed app with the Hardened Runtime, its version, build and launch PATH, and its update archive", () => {
  const done = packageOnce();
  expect(done.out).toContain("Made");
  expect(done.code).toBe(0);
  const packaged = join(dist, "operad.app");
  expect(signatureProblems(packaged)).toEqual([]);
  const plist = (key: string): string => run(["plutil", "-extract", key, "raw", "-o", "-", join(packaged, "Contents/Info.plist")]).out.trim();
  // Two commits: build 2, and the version's third part is the build.
  expect(plist("CFBundleShortVersionString")).toBe("1.4.2");
  expect(plist("CFBundleVersion")).toBe("2");
  // The PATH the app runs operad with, stored in the copy it was packaged from.
  expect(readFileSync(join(dist, "build", "desktop", "app", "launchpath.ts"), "utf8")).toContain(`= ${JSON.stringify(LAUNCH_PATH)};`);
  const archives = readdirSync(dist).filter((entry) => entry.endsWith(".tar.gz"));
  expect(archives).toHaveLength(1);
  expect(archives[0]).toMatch(/^operad-1\.4\.2-macos-[a-z0-9_]+\.tar\.gz$/);
  // The repository's own nsh.json is not touched by packaging.
  expect(git("status", "--porcelain")).toBe("");
}, BUILD_MS);

test.skipIf(!ready)("a check after signing finds an app without the Hardened Runtime", () => {
  expect(packageOnce().code).toBe(0);
  const plain = join(root, "plain.app");
  run(["cp", "-R", join(dist, "operad.app"), plain]);
  const signed = run(["codesign", "--force", "--sign", "-", plain]);
  expect(signed.code).toBe(0);
  expect(signatureProblems(plain).join("\n")).toContain("Hardened Runtime is off");
}, BUILD_MS);

test.skipIf(!ready)("a check after signing finds an app a debugger may attach to", () => {
  expect(packageOnce().code).toBe(0);
  const debuggable = join(root, "debuggable.app");
  run(["cp", "-R", join(dist, "operad.app"), debuggable]);
  const entitlements = join(root, "get-task-allow.plist");
  writeFileSync(
    entitlements,
    '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0"><dict><key>com.apple.security.get-task-allow</key><true/></dict></plist>\n',
  );
  const signed = run(["codesign", "--force", "--options", "runtime", "--entitlements", entitlements, "--sign", "-", debuggable]);
  expect(signed.code).toBe(0);
  // Only the entitlement is wrong: the Hardened Runtime is on.
  expect(signatureProblems(debuggable)).toEqual(["the app has the get-task-allow entitlement"]);
}, BUILD_MS);

test.skipIf(!ready)("publishes the whole app first, then code packages, then the whole app again when the native part changes", () => {
  ensureKey();
  const first = publish();
  expect(first.out).toContain("Published the app");
  expect(first.code).toBe(0);
  expect(manifest().version).toBe("1.4.2");
  expect(manifest().package).toBeUndefined();
  const [platform] = Object.values(manifest().platforms);
  expect(platform?.url).toMatch(/^operad-1\.4\.2-macos-.+\.tar\.gz$/);
  expect(existsSync(join(feed, "latest.json.sig"))).toBe(true);

  expect(publish().out).toContain("already published");

  write("README.md", "not the app\n");
  commit("outside the app");
  expect(publish().out).toContain("nothing the app is built from changed");

  write("desktop/app/App.tsx", `${readFileSync(join(repo, "desktop/app/App.tsx"), "utf8")}\n// two\n`);
  commit("code only");
  const code = publish();
  expect(code.out).toContain("Published the code");
  expect(code.code).toBe(0);
  expect(manifest().version).toBe("1.4.2");
  expect(manifest().package?.build).toBe(4);
  expect(manifest().package?.url).toBe("operad-4.nshpkg");
  const verified = run(["nsh", "verify", "--root", join(keys, "updater.pub"), join(feed, "operad-4.nshpkg")]);
  expect(verified.out).toContain("valid");
  expect(verified.code).toBe(0);

  write("desktop/native/README.md", "a changed native part\n");
  commit("native");
  const full = publish();
  expect(full.out).toContain("Published the app");
  expect(manifest().version).toBe("1.4.5");
  expect(manifest().package).toBeUndefined();
  // What the manifest no longer names is gone.
  const left = readdirSync(feed).sort();
  expect(left).toHaveLength(4);
  expect(left.filter((entry) => /^operad-1\.4\.5-macos-.+\.tar\.gz$/.test(entry))).toHaveLength(1);
  expect(left.filter((entry) => !entry.endsWith(".tar.gz"))).toEqual(["latest.json", "latest.json.sig", "state.json"]);
}, BUILD_MS);

test.skipIf(!ready)("packages the real desktop app with its icon and its themes", () => {
  // The whole app as the last publish above packaged it, or, run alone, as packaged here.
  expect(packageOnce().code).toBe(0);
  const contents = join(dist, "operad.app", "Contents");
  expect(signatureProblems(join(dist, "operad.app"))).toEqual([]);

  // The icon nsh.json names, as the bundle's largest image. Packaging writes
  // the PNG again (other chunks, other compression), so its pixels are compared.
  const config = JSON.parse(readFileSync(join(ROOT, "desktop/app/nsh.json"), "utf8")) as { icon: string };
  const iconset = join(root, "AppIcon.iconset");
  expect(run(["iconutil", "-c", "iconset", "-o", iconset, join(contents, "Resources", "AppIcon.icns")]).code).toBe(0);
  const packagedIcon = readPng(join(iconset, "icon_512x512@2x.png"));
  const namedIcon = readPng(resolve(ROOT, "desktop/app", config.icon));
  expect([packagedIcon.width, packagedIcon.height]).toEqual([namedIcon.width, namedIcon.height]);
  expect(Buffer.from(packagedIcon.pixels).equals(Buffer.from(namedIcon.pixels))).toBe(true);
  // It is the mark's dark look, and the pictures of the four looks Settings offers are in the app.
  const looks = readdirSync(join(ROOT, "desktop/assets/icon")).filter((entry) => !entry.startsWith("."));
  expect(looks.sort()).toEqual(["dark", "light", "paper", "paper-dark"]);
  const resources = join(contents, "Resources");
  const packed = new Set(readdirSync(resources, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".png")).map((file) => Bun.hash(readFileSync(join(resources, file)))));
  for (const look of looks) {
    const picture = join(ROOT, "desktop/assets/icon", look, "AppIcon-macos-1024.png");
    expect([look, packed.has(Bun.hash(readFileSync(picture)))]).toEqual([look, true]);
    expect([look, Buffer.from(readPng(picture).pixels).equals(Buffer.from(packagedIcon.pixels))]).toEqual([look, look === "dark"]);
  }

  // Every built-in theme, compiled into the app's code.
  const bundle = readFileSync(join(contents, "Resources", "nsh", "bundle.nshc")).toString("utf8");
  const themes = readdirSync(join(ROOT, "desktop/themes")).filter((entry) => entry.endsWith(".tokens.json"));
  expect(themes.length).toBeGreaterThan(0);
  for (const theme of themes) {
    const tokens = JSON.parse(readFileSync(join(ROOT, "desktop/themes", theme), "utf8")) as { $description: string };
    expect([theme, bundle.includes(tokens.$description)]).toEqual([theme, true]);
  }
}, BUILD_MS);
