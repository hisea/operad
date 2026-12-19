import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const script = join(root, "scripts", "build-libtailscale.sh");
const patch = join(root, "ios", "native", "nsh-tailnet", "scripts", "libtailscale-userlog.patch");
const packageScript = join(root, "ios", "native", "nsh-tailnet", "scripts", "build-libtailscale.sh");
const iosBuildScript = join(root, "ios", "scripts", "build-tailscalekit.sh");
const iosBuildJson = join(root, "ios", "Vendor", "build.json");
const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const platforms = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"];

/** The build script with fake git and go tools, so no network or Go build is needed. */
function repository(): { root: string; calls: string; bin: string } {
  const root = mkdtempSync(join(tmpdir(), "build-libtailscale-"));
  roots.push(root);
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "ios", "native", "nsh-tailnet", "scripts"), { recursive: true });
  cpSync(script, join(root, "scripts", "build-libtailscale.sh"));
  cpSync(patch, join(root, "ios", "native", "nsh-tailnet", "scripts", "libtailscale-userlog.patch"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const calls = join(root, "calls");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$CALLS"
if [ "$1" = "init" ]; then
  for last do :; done
  mkdir -p "$last/tstestcontrol"
fi
exit 0
`,
  );
  writeFileSync(
    join(bin, "go"),
    `#!/bin/sh
case "$1" in
  env)
    if [ "$2" = "GOOS" ]; then printf '%s\\n' "\${FAKE_GOOS:-darwin}"; else printf '%s\\n' "\${FAKE_GOARCH:-arm64}"; fi
    ;;
  version) printf 'go version go1.26.1 %s/%s\\n' "\${FAKE_GOOS:-darwin}" "\${FAKE_GOARCH:-arm64}" ;;
  build)
    printf 'build %s %s %s %s\\n' "$GOOS" "$GOARCH" "\${MACOSX_DEPLOYMENT_TARGET:-}" "\${CGO_CFLAGS:-}" >> "$CALLS"
    out=
    while [ $# -gt 0 ]; do
      case "$1" in
        -o) out=$2; shift 2 ;;
        *) shift ;;
      esac
    done
    [ -n "$out" ] || exit 3
    if [ "$GOOS" = "linux" ] || [ -n "\${FAKE_ELF:-}" ]; then printf '\\177ELF fake\\n' > "$out"; else printf 'fake library\\n' > "$out"; fi
    ;;
  *) exit 4 ;;
esac
`,
  );
  chmodSync(join(bin, "git"), 0o755);
  chmodSync(join(bin, "go"), 0o755);
  const fakeReadelf = join(bin, "readelf");
  writeFileSync(
    fakeReadelf,
    `#!/bin/sh
printf 'Version definition section for %s:\\n' "$1"
printf '  0x01: Name: %s Flags: none\\n' "\${FAKE_GLIBC:-GLIBC_2.17}"
`,
  );
  chmodSync(fakeReadelf, 0o755);
  return { root, calls, bin };
}

function run(root: string, calls: string, bin: string, args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync({
    cmd: ["bash", "scripts/build-libtailscale.sh", ...args],
    cwd: root,
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      CALLS: calls,
      ...env,
    },
    stdin: "ignore",
  });
  return {
    code: result.exitCode ?? 1,
    out: `${result.stdout}${result.stderr}`,
  };
}

function nativeDirectory(root: string, platform: string): string {
  return join(root, "src", "connection", "tailnet", "native", platform);
}

describe("scripts/build-libtailscale.sh", () => {
  test("an explicit target builds that native directory and records the pinned commit", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], { CC: "fake-cc" });
    expect(ran.code).toBe(0);
    const directory = nativeDirectory(root, "linux-x64");
    expect(existsSync(join(directory, "libtailscale.so"))).toBe(true);
    expect(existsSync(join(directory, "libtstestcontrol.so"))).toBe(true);
    const build = JSON.parse(readFileSync(join(directory, "build.json"), "utf8")) as {
      commit: string;
      go: string;
      os: string;
      arch: string;
      library: string;
      controlLibrary: string;
    };
    expect(build).toMatchObject({
      commit: "6e39932dde8ba75d13a79281cb0792d78e74e79f",
      go: "go1.26.1",
      os: "linux",
      arch: "x64",
      library: "libtailscale.so",
      controlLibrary: "libtstestcontrol.so",
    });
    const log = readFileSync(calls, "utf8");
    expect(log).toContain("fetch --quiet --depth 1 origin 6e39932dde8ba75d13a79281cb0792d78e74e79f");
    expect(log).toContain("build linux amd64");
  });

  test("a macOS package is built for macOS 13, not only the newest macOS", () => {
    const { root, calls, bin } = repository();
    // The caller's deployment target must not reach the build.
    const ran = run(root, calls, bin, [], { MACOSX_DEPLOYMENT_TARGET: "" });
    expect(ran.code).toBe(0);
    const built = readFileSync(calls, "utf8")
      .split("\n")
      .find((line) => line.startsWith("build darwin arm64 "));
    expect(built).toBeDefined();
    expect(built).toContain("13.0");
    expect(built).toContain("-mmacos-version-min=13.0");
  });

  test("a Linux library that cannot be checked for its glibc floor is refused", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], {
      CC: "fake-cc",
      READELF: "/nonexistent/readelf",
    });
    expect(ran.code).toBe(1);
    expect(ran.out).toContain("cannot check libtailscale.so's glibc floor without readelf");
    expect(existsSync(join(nativeDirectory(root, "linux-x64"), "libtailscale.so"))).toBe(false);
  });

  test("a Linux library above the glibc floor is refused", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], {
      CC: "fake-cc",
      FAKE_ELF: "1",
      FAKE_GLIBC: "GLIBC_2.34",
    });
    expect(ran.code).toBe(1);
    expect(ran.out).toContain("needs glibc 2.34, above the 2.17 floor");
    expect(existsSync(join(nativeDirectory(root, "linux-x64"), "libtailscale.so"))).toBe(false);
  });

  test("a Linux library within the glibc floor records it", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], {
      CC: "fake-cc",
      FAKE_ELF: "1",
      FAKE_GLIBC: "GLIBC_2.17",
    });
    expect(ran.code).toBe(0);
    const build = JSON.parse(
      readFileSync(join(nativeDirectory(root, "linux-x64"), "build.json"), "utf8"),
    ) as { glibc: string };
    expect(build.glibc).toBe("2.17");
  });

  test("a cross target without CC is refused before it builds anything", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], { CC: "" });
    expect(ran.code).toBe(1);
    expect(ran.out).toContain("cross-building linux-x64 needs CC");
    expect(existsSync(join(nativeDirectory(root, "linux-x64"), "libtailscale.so"))).toBe(false);
  });

  test("with no target a Linux amd64 host builds the linux-x64 directory", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, [], { FAKE_GOOS: "linux", FAKE_GOARCH: "amd64" });
    expect(ran.code).toBe(0);
    expect(existsSync(join(nativeDirectory(root, "linux-x64"), "libtailscale.so"))).toBe(true);
    expect(ran.out).toContain("building libtailscale.so for linux/amd64");
    expect(readFileSync(calls, "utf8")).toContain("build linux amd64");
  });

  test("the package, the server, the iOS build and the iOS record pin the same libtailscale commit", () => {
    const commitOf = (path: string): string | undefined => {
      const text = readFileSync(path, "utf8");
      const match = /^commit="([0-9a-f]+)"$/m.exec(text)?.[1] ?? /"commit": "([0-9a-f]+)"/.exec(text)?.[1];
      return match;
    };
    const commit = commitOf(packageScript);
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    expect(commitOf(script)).toBe(commit);
    expect(commitOf(iosBuildScript)).toBe(commit);
    expect(commitOf(iosBuildJson)).toBe(commit);
    expect(existsSync(patch)).toBe(true);
    expect(existsSync(join(root, "scripts", "libtailscale-userlog.patch"))).toBe(false);
    expect(readFileSync(script, "utf8")).toContain(
      "ios/native/nsh-tailnet/scripts/libtailscale-userlog.patch",
    );
  });

  test("a target it does not know is a usage error", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["windows-x64"]);
    expect(ran.code).toBe(2);
    expect(ran.out).toContain("usage: build-libtailscale.sh");
  });
});

interface PackageFixture {
  readonly root: string;
  readonly packageDir: string;
  readonly scriptPath: string;
  readonly patchPath: string;
  readonly cwd: string;
  readonly bin: string;
  readonly calls: string;
}

/** Only the package script and its patch, with fake git/go/make/xcrun tools. */
function packageFixture(): PackageFixture {
  const root = mkdtempSync(join(tmpdir(), "package-libtailscale-"));
  roots.push(root);
  const packageDir = join(root, "package");
  mkdirSync(join(packageDir, "scripts"), { recursive: true });
  const scriptPath = join(packageDir, "scripts", "build-libtailscale.sh");
  const patchPath = join(packageDir, "scripts", "libtailscale-userlog.patch");
  cpSync(packageScript, scriptPath);
  cpSync(patch, patchPath);
  const cwd = join(root, "elsewhere");
  mkdirSync(cwd);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const calls = join(root, "calls");
  const tools: Record<string, string> = {
    git: `#!/bin/sh
printf '%s\\n' "$*" >> "$CALLS"
if [ "$1" = "init" ]; then
  for last do :; done
  mkdir -p "$last"
elif [ "$1" = "-C" ]; then
  case "$*" in
    *apply*)
      for last do :; done
      [ -f "$last" ] || exit 9
      ;;
  esac
fi
exit 0
`,
    go: `#!/bin/sh
if [ "$1" = "version" ]; then printf 'go version go1.26.1 darwin/arm64\\n'; exit 0; fi
exit 4
`,
    make: `#!/bin/sh
printf 'make %s\\n' "$*" >> "$CALLS"
for target do
  case "$target" in
    libtailscale_ios_sim_arm64.a|libtailscale_ios.a) printf 'fake ios archive\\n' > "$target" ;;
  esac
done
exit 0
`,
    xcrun: `#!/bin/sh
if [ "$1" = "--sdk" ] && [ "$3" = "--show-sdk-path" ]; then printf '/fake/sdk\\n'; exit 0; fi
exit 1
`,
  };
  for (const [name, text] of Object.entries(tools)) {
    const path = join(bin, name);
    writeFileSync(path, text);
    chmodSync(path, 0o755);
  }
  return { root, packageDir, scriptPath, patchPath, cwd, bin, calls };
}

function runPackage(
  fixture: PackageFixture,
  args: string[],
  env: Record<string, string> = {},
) {
  const result = Bun.spawnSync({
    cmd: ["bash", fixture.scriptPath, ...args],
    cwd: fixture.cwd,
    env: {
      PATH: `${fixture.bin}${delimiter}${process.env.PATH ?? ""}`,
      CALLS: fixture.calls,
      HOME: join(fixture.root, "home"),
      ...env,
    },
    stdin: "ignore",
  });
  return {
    code: result.exitCode ?? 1,
    out: `${result.stdout}${result.stderr}`,
  };
}

describe("ios/native/nsh-tailnet/scripts/build-libtailscale.sh", () => {
  test("builds from another cwd with an empty NSH_TAILNET_CACHE and reuses the cache", () => {
    const fixture = packageFixture();
    const cache = join(fixture.root, "empty-cache");
    expect(existsSync(cache)).toBe(false);
    const commit = "6e39932dde8ba75d13a79281cb0792d78e74e79f";
    const ran = runPackage(fixture, ["ios-sim-arm64"], { NSH_TAILNET_CACHE: cache });
    expect(ran.code).toBe(0);
    expect(ran.out).toContain("build-libtailscale: building libtailscale_ios_sim_arm64.a");

    const cacheDir = join(cache, "libtailscale-ios", commit);
    const archive = join(cacheDir, "libtailscale_ios_sim_arm64.a");
    expect(readFileSync(archive, "utf8")).toBe("fake ios archive\n");
    expect(existsSync(`${archive}.done`)).toBe(true);
    const build = JSON.parse(readFileSync(join(cacheDir, "build.json"), "utf8")) as {
      commit: string;
      go: string;
      patches: string[];
      simulatorArm64: { archive: string; bytes: number };
      deviceArm64: { archive: string; bytes: number };
    };
    expect(build).toMatchObject({
      commit,
      go: "go1.26.1",
      patches: ["libtailscale-userlog.patch"],
      simulatorArm64: { archive: "libtailscale_ios_sim_arm64.a" },
      deviceArm64: { archive: "libtailscale_ios.a", bytes: 0 },
    });
    expect(build.simulatorArm64.bytes).toBeGreaterThan(0);

    const vendor = join(fixture.packageDir, "vendor");
    expect(readlinkSync(join(vendor, "libtailscale_ios_sim_arm64.a"))).toBe(archive);
    expect(readlinkSync(join(vendor, "build.json"))).toBe(join(cacheDir, "build.json"));

    const log = readFileSync(fixture.calls, "utf8");
    expect(log).toContain(`fetch --quiet --depth 1 origin ${commit}`);
    expect(log).toContain(`apply --quiet ${fixture.patchPath}`);
    expect(log).toContain("make libtailscale_ios_sim_arm64.a");

    const again = runPackage(fixture, ["ios-sim-arm64"], {
      NSH_TAILNET_CACHE: cache,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    });
    expect(again.code).toBe(0);
    expect(again.out).toContain("build-libtailscale: linked vendor/libtailscale_ios_sim_arm64.a");
    expect(readFileSync(fixture.calls, "utf8")).toBe(log);
  });

  test("uses the neutral cache under HOME when NSH_TAILNET_CACHE is unset", () => {
    const fixture = packageFixture();
    const home = join(fixture.root, "home");
    const ran = runPackage(fixture, ["ios-arm64"], { HOME: home });
    expect(ran.code).toBe(0);
    const commit = "6e39932dde8ba75d13a79281cb0792d78e74e79f";
    const cacheDir = join(home, "Library", "Caches", "nsh-tailnet", "libtailscale-ios", commit);
    const archive = join(cacheDir, "libtailscale_ios.a");
    expect(existsSync(archive)).toBe(true);
    expect(readlinkSync(join(fixture.packageDir, "vendor", "libtailscale_ios.a"))).toBe(archive);
    const build = JSON.parse(readFileSync(join(cacheDir, "build.json"), "utf8")) as {
      deviceArm64: { bytes: number };
    };
    expect(build.deviceArm64.bytes).toBeGreaterThan(0);
  });
});
