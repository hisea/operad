// The decisions of the desktop app's packaging and publishing, as plain
// functions (scripts/desktop-package.ts, scripts/desktop-publish.ts); the real
// packaging is test/heavy/desktop-package.test.ts, on a Mac.
import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { appVersion, desktopFiles, isStagedFile, launchPath, launchPathModule, missingFiles, stageCommit, stagedConfig, stagedProblems, updaterProblem, withUpdaterKey } from "../../scripts/desktop-package.ts";
import { changedFiles, isNativeFile, keptFiles, publishKind, type FeedState } from "../../scripts/desktop-publish.ts";
import { cleanupTempRoots, tempRootSync } from "../support.ts";

afterAll(cleanupTempRoots);

const KEY = "XoUDL0iu902BTTWTwn5hq0wWeaoKWvJGPqd2EQNF+BE=";

test("the version is nsh.json's major and minor with the build number, which nsh's updater compares", () => {
  expect(appVersion("0.7.0", 1432)).toBe("0.7.1432");
  expect(appVersion("1.2.9", 3)).toBe("1.2.3");
  expect(() => appVersion("0.7", 3)).toThrow("not major.minor.patch");
  expect(() => appVersion("0.7.0", 0)).toThrow("positive whole number");
});

test("the stored PATH has the folders of operad and bun before the system's, never a relative one", () => {
  expect(launchPath({ operad: "/opt/me/.bun/bin/operad", bun: "/opt/me/.bun/bin/bun" })).toBe("/opt/me/.bun/bin:/usr/bin:/bin:/usr/sbin:/sbin");
  expect(launchPath({ operad: "/opt/homebrew/bin/operad", bun: "/opt/me/.bun/bin/bun" })).toBe("/opt/homebrew/bin:/opt/me/.bun/bin:/usr/bin:/bin:/usr/sbin:/sbin");
  expect(launchPath({ operad: "bin/operad", bun: undefined })).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
});

test("the stored PATH is a string module the app imports", () => {
  expect(launchPathModule('/a b/"c":/usr/bin')).toBe(
    '// Written by scripts/desktop-package.ts when the app was packaged.\nexport const LAUNCH_PATH: string | undefined = "/a b/\\"c\\":/usr/bin";\n',
  );
});

test("the packaged nsh.json carries the version and the build, keeping the rest", () => {
  const staged = stagedConfig({ name: "operad", version: "0.7.0", macos: { infoPlist: { LSUIElement: false } } }, { version: "0.7.9", build: 9 });
  expect(staged).toEqual({ name: "operad", version: "0.7.9", build: 9, macos: { infoPlist: { LSUIElement: false } } });
});

test("set-key writes the updater from the public key, and an app without one is refused", () => {
  expect(updaterProblem({ name: "operad" })).toContain("set-key");
  const keyed = withUpdaterKey({ name: "operad" }, `${KEY}\n`);
  expect(keyed["updater"]).toEqual({ source: "runtime", allowHttp: true, publicKey: KEY, packages: { roots: [KEY], source: "runtime", allowHttp: true } });
  expect(updaterProblem(keyed)).toBeUndefined();
  expect(() => withUpdaterKey({}, "not a key")).toThrow("nsh public key");
});

const STATE: FeedState = {
  commit: "b",
  full: { commit: "a", version: "0.7.10", build: 10, archive: "operad-0.7.10-macos-aarch64.tar.gz", nsh: "nsh 0.10.0" },
  package: { commit: "b", build: 11, file: "operad-11.nshpkg" },
};

test("publishes the whole app first, when the native part or nsh changed, and only the code otherwise", () => {
  expect(publishKind(undefined, [], "nsh 0.10.0")).toBe("full");
  expect(publishKind(STATE, ["README.md", "src/index.ts"], "nsh 0.10.0")).toBe("none");
  expect(publishKind(STATE, ["desktop/test/logic/tray.test.ts", "desktop/design/README.md"], "nsh 0.10.0")).toBe("none");
  const testOnly = ["App.test.tsx", "commandcard-check.tsx", "check-harness.ts", "test-app.ts"].map((name) => `desktop/app/${name}`);
  expect(publishKind(STATE, testOnly, "nsh 0.10.0")).toBe("none");
  expect(publishKind(STATE, ["desktop/themes/dark.tokens.json"], "nsh 0.10.0")).toBe("package");
  expect(publishKind(STATE, ["desktop/app/App.tsx", "desktop/src/logic/tray.ts"], "nsh 0.10.0")).toBe("package");
  expect(publishKind(STATE, ["desktop/app/App.tsx"], "nsh 0.11.0")).toBe("full");
  for (const native of ["desktop/native/nsh-keychain/src/lib.rs", "desktop/assets/icon/AppIcon-1024.png", "desktop/app/nsh.json", "desktop/app/nsh.lock"]) {
    expect(isNativeFile(native)).toBe(true);
    expect(publishKind(STATE, ["desktop/app/App.tsx", native], "nsh 0.10.0")).toBe("full");
  }
});

test("the feed keeps its state, its manifest and the files the manifest names", () => {
  expect([...keptFiles(STATE)].sort()).toEqual(["latest.json", "latest.json.sig", "operad-0.7.10-macos-aarch64.tar.gz", "operad-11.nshpkg", "state.json"]);
  expect(keptFiles({ commit: "a", full: STATE.full }).has("operad-11.nshpkg")).toBe(false);
});

test("a staged app misses the icon its nsh.json names and the files its sources import from beside the app", () => {
  const desktop = join(tempRootSync(), "desktop");
  const put = (file: string, text: string): void => {
    mkdirSync(dirname(join(desktop, file)), { recursive: true });
    writeFileSync(join(desktop, file), text);
  };
  put("app/nsh.json", JSON.stringify({ name: "fixture", icon: "../assets/icon/AppIcon-1024.png" }));
  put("app/App.tsx", 'import { tray } from "../src/logic/tray";\nimport { Text } from "nsh";\n');
  put("src/logic/tray.ts", 'import dark from "../../themes/dark.tokens.json";\nexport const lazy = () => import("./later");\n');
  put("src/logic/later.ts", "export {};\n");
  expect(stagedProblems(join(desktop, "app"))).toEqual([
    "nsh.json names the icon ../assets/icon/AppIcon-1024.png, which is not staged",
    "src/logic/tray.ts imports ../../themes/dark.tokens.json, which is not staged",
  ]);
  put("assets/icon/AppIcon-1024.png", "png");
  put("themes/dark.tokens.json", "{}");
  expect(stagedProblems(join(desktop, "app"))).toEqual([]);
});

// A repository whose own git settings report renames and quote names, as a person's may.
function repository(files: readonly string[]) {
  const repo = tempRootSync();
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const put = (file: string): void => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), `the text of ${file}\n`);
  };
  const commit = (): string => {
    git("add", "-A");
    git("commit", "-qm", "change");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.com");
  git("config", "diff.renames", "copies");
  git("config", "core.quotePath", "true");
  for (const file of files) put(file);
  const move = (from: string, to: string): void => {
    mkdirSync(dirname(join(repo, to)), { recursive: true });
    renameSync(join(repo, from), join(repo, to));
  };
  return { repo, put, move, commit, start: commit() };
}

test("a file moved out of or into the native part is named by both paths, so a full app is published", () => {
  for (const [from, to] of [
    ["desktop/native/file.rs", "desktop/file.rs"],
    ["desktop/file.rs", "desktop/native/file.rs"],
  ] as const) {
    const r = repository([from]);
    r.move(from, to);
    const changed = changedFiles(r.repo, r.start, r.commit());
    expect([...changed].sort()).toEqual([from, to].sort());
    expect(publishKind(STATE, changed, "nsh 0.10.0")).toBe("full");
  }
});

test("a name that is not ASCII or has a space is given as it is", () => {
  const r = repository(["README.md"]);
  r.put("desktop/中文.ts");
  r.put("desktop/a b.ts");
  const changed = changedFiles(r.repo, r.start, r.commit());
  expect([...changed].sort()).toEqual(["desktop/a b.ts", "desktop/中文.ts"]);
  expect(publishKind(STATE, changed, "nsh 0.10.0")).toBe("package");
});

test("the first publish names every file of desktop/ as it is", () => {
  const r = repository(["README.md", "desktop/中文.ts", "desktop/a b.ts", "desktop/native/中 文.rs"]);
  expect([...changedFiles(r.repo, undefined, r.start)].sort()).toEqual(["desktop/a b.ts", "desktop/native/中 文.rs", "desktop/中文.ts"]);
});

test("staging takes the folders of desktop/ whose names are not ASCII or have a space", () => {
  const files = ["desktop/中文/a.ts", "desktop/a b/c.ts", "desktop/说明.md"];
  const r = repository(files);
  const build = join(tempRootSync(), "build");
  stageCommit(r.repo, r.start, build);
  expect(files.map((file) => existsSync(join(build, file)))).toEqual([true, true, true]);
});

test("staging leaves out the tests and what only they use, so one that imports from a folder that is not staged stops no package", () => {
  const r = repository(["README.md"]);
  const write = (file: string, text: string): void => {
    r.put(file);
    writeFileSync(join(r.repo, file), text);
  };
  write("desktop/app/nsh.json", "{}");
  write("desktop/app/App.tsx", "export const app = 1;\n");
  const testOnly = ["App.test.tsx", "card-check.tsx", "check-harness.ts", "test-app.ts"].map((name) => `desktop/app/${name}`);
  for (const file of testOnly) write(file, 'import { bot } from "../test/fixtures";\n');
  write("desktop/test/fixtures.ts", "export const bot = 1;\n");
  const build = join(tempRootSync(), "build");
  stageCommit(r.repo, r.commit(), build);
  expect(existsSync(join(build, "desktop/app/App.tsx"))).toBe(true);
  expect(testOnly.filter((file) => existsSync(join(build, file)))).toEqual([]);
  expect(stagedProblems(join(build, "desktop/app"))).toEqual([]);

  // The app itself may use none of them: the stage does not hold them.
  write("desktop/app/App.tsx", 'import "./card-check";\n');
  stageCommit(r.repo, r.commit(), build);
  expect(stagedProblems(join(build, "desktop/app"))).toEqual(["app/App.tsx imports ./card-check, which is not staged"]);
});

test("the app of this tree misses no file once it is staged", () => {
  const root = resolve(import.meta.dir, "../..");
  const files = desktopFiles(root).filter(isStagedFile);
  expect(files).toContain("desktop/app/App.tsx");
  expect(missingFiles(files, (file) => readFileSync(join(root, file), "utf8"))).toEqual([]);
});
