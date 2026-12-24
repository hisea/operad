import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { stageApp } from "../../scripts/desktop-package.ts";
import {
  addServer,
  BUN_ENTITLEMENTS,
  BUN_VERSION,
  buildEnvironment,
  installPackages,
  mermaidModule,
  noticesText,
  placeBun,
  reachablePackages,
  releaseProblems,
  signServer,
  sizeReport,
} from "../../scripts/desktop-release.ts";
import { cleanupTempRoots, tempRoot, tempRootSync } from "../support.ts";

afterAll(cleanupTempRoots);

/** A package folder with its manifest, and a licence file when `licence` is given. */
function writePackage(folder: string, manifest: Record<string, unknown>, licence?: string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify(manifest));
  if (licence !== undefined) writeFileSync(join(folder, "LICENSE"), licence);
}

describe("the Bun of a release", () => {
  test.skipIf(process.platform === "win32")("given as a link, the program itself is copied", async () => {
    const root = await tempRoot();
    const program = join(root, "program");
    writeFileSync(program, `#!/bin/sh\necho ${BUN_VERSION}\n`);
    chmodSync(program, 0o755);
    symlinkSync(program, join(root, "link"));
    placeBun(join(root, "cache"), join(root, "bun"), join(root, "link"));
    expect(lstatSync(join(root, "bun")).isFile()).toBe(true);
  });

  test.skipIf(process.platform === "win32")("of another version is refused", async () => {
    const root = await tempRoot();
    const program = join(root, "program");
    writeFileSync(program, "#!/bin/sh\necho 0.0.1\n");
    chmodSync(program, 0o755);
    expect(() => placeBun(join(root, "cache"), join(root, "bun"), program)).toThrow(`not the pinned ${BUN_VERSION}`);
  });
});

describe("the packages of a release", () => {
  test("are those the roots reach, from each package's own folder first", async () => {
    const server = await tempRoot();
    const modules = join(server, "node_modules");
    writePackage(join(modules, "a"), { dependencies: { b: "1" }, peerDependencies: { "@s/peer": "1", absent: "1" } });
    writePackage(join(modules, "a", "node_modules", "b"), { optionalDependencies: { c: "1" } });
    writePackage(join(modules, "b"), {});
    writePackage(join(modules, "c"), {});
    writePackage(join(modules, "@s", "peer"), {});
    writePackage(join(modules, "unused"), {});
    const reached = [...reachablePackages(server, ["a"])].map((folder) => relative(modules, folder)).sort();
    expect(reached).toEqual(["@s/peer", "a", join("a", "node_modules", "b"), "c"]);
  });

  test("each get their licence in the notices; one with no file, the standard text of its licence", async () => {
    const server = await tempRoot();
    const modules = join(server, "node_modules");
    writePackage(join(modules, "with-file"), { name: "with-file", version: "1.0.0", license: "ISC" }, "The ISC text of with-file\n");
    writePackage(join(modules, "without"), { name: "without", version: "2.0.0", license: "MIT", author: { name: "An Author" } });
    const notices = noticesText(server, "bun's notices", ["the library's licence"], []);
    for (const part of ["bun's notices", "the library's licence", "## with-file 1.0.0 (ISC)", "The ISC text of with-file", "## without 2.0.0 (MIT)", "author: An Author", "## The MIT licence", "Permission is hereby granted"]) {
      expect(notices).toContain(part);
    }
  });

  test("Bun's copyright line and the MIT text stand under Bun's heading, though no package brings them", async () => {
    const server = await tempRoot();
    mkdirSync(join(server, "node_modules"));
    const notices = noticesText(server, "bun's notices", [], []);
    const bun = notices.slice(notices.indexOf(`# Bun ${BUN_VERSION}`), notices.indexOf("# The tailscale library"));
    for (const part of ["Copyright (c) the authors of Bun", "Permission is hereby granted, free of charge", 'THE SOFTWARE IS PROVIDED "AS IS"', "bun's notices"]) {
      expect(bun).toContain(part);
    }
  });

  test("the notices name the app's Mermaid package at the commit its lock file pins, with its licence", async () => {
    const server = await tempRoot();
    mkdirSync(join(server, "node_modules"));
    const repo = join(import.meta.dir, "..", "..");
    const module = mermaidModule(readFileSync(join(repo, "desktop", "app", "nsh.lock"), "utf8"), readFileSync(join(repo, "scripts", "notices", "nsh-mermaid-LICENSE"), "utf8"));
    const notices = noticesText(server, "", [], [module]);
    for (const part of ["# nsh-mermaid 0.8.0 (Apache-2.0), built into the app", "https://github.com/hisea/nsh-mermaid-2fa0 at 68a7d903ec8b539c15cb810fad928c7e388b7fe4", "Apache License", "TERMS AND CONDITIONS FOR USE"]) {
      expect(notices).toContain(part);
    }
    expect(() => mermaidModule(JSON.stringify({ packages: [] }), "")).toThrow("pins no nsh-mermaid commit");
  });

  test("one with no licence file and no standard text stops the build", async () => {
    const server = await tempRoot();
    writePackage(join(server, "node_modules", "closed"), { name: "closed", version: "1.0.0", license: "SEE LICENSE IN README" });
    expect(() => noticesText(server, "", [], [])).toThrow("closed 1.0.0 has no licence file");
  });
});

describe("the check of a release app", () => {
  test.skipIf(process.platform !== "darwin")("finds the SDK that may not be shipped, and a folder of the building machine", async () => {
    const app = join(await tempRoot(), "fixture.app");
    const server = join(app, "Contents", "Resources", "server");
    writePackage(join(server, "node_modules", "@anthropic-ai", "claude-agent-sdk"), { name: "@anthropic-ai/claude-agent-sdk" });
    writeFileSync(join(server, "built-at"), "/builder/of/this/source.ts");
    const problems = releaseProblems(app, "-", ["/builder/of"]).join("\n");
    expect(problems).toContain("the Claude SDK is shipped");
    expect(problems).toContain("server/built-at names /builder/of, a folder of this machine");
  });

  test.skipIf(process.platform !== "darwin")("reports each needed file the server lacks, start-project's skill included", async () => {
    const app = join(await tempRoot(), "fixture.app");
    const server = join(app, "Contents", "Resources", "server");
    for (const file of [
      "bun",
      "bin/operad.ts",
      "server.json",
      "THIRD-PARTY-NOTICES",
      "docs/user/index.md",
      "skills/lead/SKILL.md",
      "src/connection/tailnet/native/darwin-arm64/libtailscale.dylib",
    ]) {
      writeAt(server, file, "x");
    }
    mkdirSync(join(server, "node_modules"));
    expect(releaseProblems(app, "-", [])).toEqual(["the server has no skills/start-project/SKILL.md"]);
    writeAt(server, "skills/start-project/SKILL.md", "x");
    expect(releaseProblems(app, "-", [])).toEqual([]);
  });
});

/** What a Bun child started in `folder` asked a package registry of the test's own for, on loading and resolving the SDK. */
async function askedForTheSdk(folder: string): Promise<string[]> {
  const asked: string[] = [];
  const registry = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      asked.push(new URL(request.url).pathname);
      return new Response("not found", { status: 404 });
    },
  });
  try {
    const source = join(folder, "src", "agents", "claude");
    mkdirSync(source, { recursive: true });
    writeFileSync(
      join(source, "probe.ts"),
      `const name = "@anthropic-ai/claude-agent-sdk";
try { await import(name); } catch {}
try { Bun.resolveSync(name, import.meta.dir); } catch {}
`,
    );
    const home = await tempRoot();
    const child = Bun.spawn([process.execPath, "--no-env-file", "--config=/dev/null", join(source, "probe.ts")], {
      cwd: home,
      env: { HOME: home, BUN_CONFIG_REGISTRY: `http://127.0.0.1:${registry.port}/`, BUN_INSTALL_CACHE_DIR: join(home, "cache") },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(await child.exited).toBe(0);
    return asked;
  } finally {
    await registry.stop(true);
  }
}

function underNodeModules(folder: string): boolean {
  if (existsSync(join(folder, "node_modules"))) return true;
  return dirname(folder) !== folder && underNodeModules(dirname(folder));
}

describe("the SDK that is not shipped", () => {
  test.skipIf(process.platform === "win32")("is never fetched by Bun itself for a server with its own node_modules", async () => {
    const server = await tempRoot();
    // Without the folder Bun does ask, so the silence below means something.
    if (!underNodeModules(server)) expect(await askedForTheSdk(server)).not.toEqual([]);
    mkdirSync(join(server, "node_modules"));
    expect(await askedForTheSdk(server)).toEqual([]);
  });

  test.skipIf(process.platform !== "darwin")("and a release server without node_modules is refused", async () => {
    const app = join(await tempRoot(), "fixture.app");
    mkdirSync(join(app, "Contents", "Resources", "server"), { recursive: true });
    expect(releaseProblems(app, "-", [])).toContain("the server has no node_modules");
  });
});

/** Writes `text` at `file` under `root`, its folders made. */
function writeAt(root: string, file: string, text: string | Uint8Array): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

describe("what a release build is given", () => {
  test("only the flags that map this machine's folders away: nothing else of its environment", () => {
    expect(buildEnvironment("/Users/someone", "/work/out")).toEqual({
      RUSTFLAGS: "--remap-path-prefix=/Users/someone=/builder --remap-path-prefix=/work/out=/build",
      CFLAGS: "-ffile-prefix-map=/Users/someone=/builder -ffile-prefix-map=/work/out=/build",
    });
  });

  /** A repository of one commit whose app has the updater a build for a server has. */
  function fixtureRepo(): string {
    const repo = tempRootSync();
    const updater = { source: "runtime", allowHttp: true, publicKey: "k", packages: { roots: ["k"], source: "runtime", allowHttp: true } };
    writeAt(repo, "desktop/app/nsh.json", JSON.stringify({ name: "fixture", version: "1.0.0", updater }));
    const git = (...args: string[]): void => {
      execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo });
    };
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "one");
    return repo;
  }

  test("the app staged for it stores no PATH, though one was given", () => {
    const repo = fixtureRepo();
    const stored = (release: Parameters<typeof stageApp>[0]["release"]): string => {
      const { staged } = stageApp({ repo, commit: "HEAD", out: tempRootSync(), launchPath: "/opt/given/bin", release });
      return readFileSync(join(staged, "launchpath.ts"), "utf8");
    };
    expect(stored({})).toContain("LAUNCH_PATH: string | undefined = undefined;");
    // Any other build stores the one given.
    expect(stored(undefined)).toContain('LAUNCH_PATH: string | undefined = "/opt/given/bin";');
  });

  test("a release looks at the GitHub releases and nowhere else; another build asks the server it is given", () => {
    const repo = fixtureRepo();
    const staged = (release: Parameters<typeof stageApp>[0]["release"]) => {
      const { config, staged } = stageApp({ repo, commit: "HEAD", out: tempRootSync(), launchPath: "/opt/given/bin", release });
      return { updater: config["updater"], module: readFileSync(join(staged, "releasebuild.ts"), "utf8") };
    };
    const release = staged({});
    // No `source`, so the app's code can name no other address; no `allowHttp`; no `packages`.
    expect(release.updater).toEqual({ url: "https://github.com/hisea/operad/releases/latest/download/latest.json", publicKey: "k" });
    expect(release.module).toContain("RELEASE_BUILD: boolean = true;");
    const own = staged(undefined);
    expect(own.updater).toMatchObject({ source: "runtime", allowHttp: true, packages: { source: "runtime" } });
    expect(own.updater).not.toHaveProperty("url");
    expect(own.module).toContain("RELEASE_BUILD: boolean = false;");
  });
});

describe("the size report", () => {
  test("gives the app and the archive, then what makes the app up", async () => {
    const root = await tempRoot();
    const app = join(root, "fixture.app");
    const sizes: Record<string, number> = {
      "Contents/Resources/server/bun": 3_000_000,
      "Contents/Resources/server/node_modules/a/index.js": 2_000_000,
      "Contents/Resources/server/src/connection/tailnet/native/darwin-arm64/libtailscale.dylib": 1_000_000,
      "Contents/Resources/server/src/index.ts": 500_000,
      "Contents/MacOS/fixture": 4_000_000,
    };
    for (const [file, size] of Object.entries(sizes)) writeAt(app, file, new Uint8Array(size));
    writeAt(root, "fixture.tar.gz", new Uint8Array(1_500_000));
    expect(sizeReport(app, join(root, "fixture.tar.gz"))).toEqual([
      "app 10.5 MB, archive 1.5 MB",
      "  Bun: 3.0 MB",
      "  packages (pi and what it needs): 2.0 MB",
      "  tailscale library: 1.0 MB",
      "  server code, manual, skills and notices: 0.5 MB",
      "  the app itself: 4.0 MB",
    ]);
  });
});

describe("the operad script of the app", () => {
  test.skipIf(process.platform === "win32")("runs the copy's command line through a link and through a link to a link", async () => {
    const root = await tempRoot("operad script ");
    // A stand-in Bun: asked for the installer it names itself and a script, else it says what it was given.
    const bun = `#!/bin/sh\ncase "$*" in\n*app-server.ts*) printf '%s\\n%s\\n' "$0" /copy/bin/operad.ts ;;\n*) echo "$@" ;;\nesac\n`;
    const server = join(root, "staged");
    writeAt(server, "bun", bun);
    chmodSync(join(server, "bun"), 0o755);
    const app = join(root, "fixture.app");
    addServer(app, server);
    mkdirSync(join(root, "bin"));
    symlinkSync(join(app, "Contents", "Resources", "bin", "operad"), join(root, "bin", "operad"));
    symlinkSync(join("bin", "operad"), join(root, "second"));
    for (const link of [join(root, "bin", "operad"), join(root, "second")]) {
      const done = Bun.spawnSync({ cmd: [link, "doctor", "--port", "1"], env: { PATH: "/usr/bin:/bin" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      expect([done.stderr.toString(), done.stdout.toString()]).toEqual(["", "--no-env-file --config=/dev/null /copy/bin/operad.ts doctor --port 1\n"]);
    }
  });
});

/** A package as an archive, so it is installed as a folder of its own, the way one from a registry is. */
async function packed(into: string, name: string, manifest: Record<string, unknown>, files: readonly string[] = []): Promise<string> {
  const root = await tempRoot();
  writeAt(root, "package/package.json", JSON.stringify({ name, version: "1.0.0", ...manifest }));
  for (const file of files) writeAt(root, join("package", file), "x");
  const archive = `${name.replace("/", "-").replace("@", "")}.tgz`;
  mkdirSync(into, { recursive: true });
  const made = Bun.spawnSync({ cmd: ["tar", "-czf", join(into, archive), "-C", root, "package"], stdout: "ignore", stderr: "pipe" });
  expect(made.stderr.toString()).toBe("");
  return `file:./vendor/${archive}`;
}

describe("the packages a release installs", () => {
  test.skipIf(process.platform === "win32")("leave out the SDK and what only it needs, development packages, maps and other platforms' programs", async () => {
    const server = await tempRoot();
    const vendor = join(server, "vendor");
    const tui = await packed(vendor, "@earendil-works/pi-tui", {}, [
      "native/win32/prebuilds/win32-arm64/a.node",
      "native/win32/prebuilds/win32-x64/a.node",
      "native/darwin/prebuilds/darwin-x64/a.node",
      "native/darwin/prebuilds/darwin-arm64/a.node",
      "native/linux/prebuilds/linux-arm64/a.node",
      "native/linux/prebuilds/linux-x64/a.node",
    ]);
    const kept = await packed(vendor, "kept", { bin: { kept: "index.js" } }, ["index.js", "index.js.map"]);
    const sdk = await packed(vendor, "@anthropic-ai/claude-agent-sdk", {}, ["index.js"]);
    const development = await packed(vendor, "development", {}, ["index.js"]);
    writeFileSync(
      join(server, "package.json"),
      JSON.stringify({
        name: "fixture",
        dependencies: { "@anthropic-ai/claude-agent-sdk": sdk, "@earendil-works/pi-tui": tui, kept },
        devDependencies: { development },
      }),
    );
    // Both installs get a temporary folder and a cache of this test's own. Bun leaves the folders it unpacked the
    // archives into, and its shared cache answers with what an earlier run unpacked from an archive of the same name.
    // The environment is given, or a child has the TMPDIR this run started with and not this file's.
    const scratch = await tempRoot();
    const own = { TMPDIR: scratch, BUN_TMPDIR: scratch, BUN_INSTALL_CACHE_DIR: join(scratch, "cache") };
    const locked = Bun.spawnSync({
      cmd: [process.execPath, "install", "--lockfile-only"],
      cwd: server,
      env: { ...process.env, ...own },
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(locked.exitCode).toBe(0);
    const before = Object.keys(own).map((name) => [name, process.env[name]] as const);
    Object.assign(process.env, own);
    try {
      installPackages(server);
    } finally {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    const modules = join(server, "node_modules");
    const left = readdirSync(modules, { recursive: true, encoding: "utf8" })
      .filter((path) => lstatSync(join(modules, path)).isFile() && !path.endsWith("package.json"))
      .sort();
    expect(left).toEqual(["@earendil-works/pi-tui/native/darwin/prebuilds/darwin-arm64/a.node", "kept/index.js"]);
    expect(existsSync(join(modules, "@anthropic-ai", "claude-agent-sdk"))).toBe(false);
    expect(existsSync(join(modules, "development"))).toBe(false);
    expect(existsSync(join(modules, ".bin"))).toBe(false);
  });
});

describe("the signatures of a release's server", () => {
  test.each([
    { identity: "-", timestamp: "--timestamp=none" },
    { identity: "Developer ID Application: A (T)", timestamp: "--timestamp" },
  ])("sign each Mach-O file, in the order of their paths, for $identity", async ({ identity, timestamp }) => {
    const app = join(await tempRoot(), "fixture.app");
    const server = join(app, "Contents", "Resources", "server");
    const machO = new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0, 0]);
    for (const file of ["node_modules/a/a.node", "bun", "src/lib.dylib"]) writeAt(server, file, machO);
    writeAt(server, "src/index.ts", "not a program");
    const calls: string[][] = [];
    let entitlements = "";
    signServer(app, identity, (command) => {
      const at = command.indexOf("--entitlements");
      if (at >= 0) entitlements = readFileSync(command[at + 1] ?? "", "utf8");
      calls.push(command.map((word, index) => (at >= 0 && index === at + 1 ? "<plist>" : word)));
    });
    const options = ["codesign", "--force", "--options", "runtime", timestamp];
    expect(calls).toEqual([
      [...options, "--entitlements", "<plist>", "--sign", identity, join(server, "bun")],
      [...options, "--sign", identity, join(server, "node_modules/a/a.node")],
      [...options, "--sign", identity, join(server, "src/lib.dylib")],
    ]);
    expect([...entitlements.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1])).toEqual([...BUN_ENTITLEMENTS]);
  });
});
