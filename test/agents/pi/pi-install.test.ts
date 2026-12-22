import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, win32 } from "node:path";
import { BUN_SCRIPT_FLAGS } from "../../../src/platform/index.ts";
import {
  PI_FLOOR,
  PI_PACKAGE,
  PI_VERSION,
  PiInstallError,
  commandLine,
  compareVersions,
  entryOf,
  findPi,
  homePiPackageDir,
  loadPi,
  piPresent,
  signInCommandFor,
  unfoundCommand,
} from "../../../src/agents/pi/pi-install.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";

afterAll(cleanupTempRoots);

type ExportsShape = "conditions" | "string" | "dot-string";

interface Fixture {
  readonly prefix: string;
  readonly bin: string;
  readonly dir: string;
}

function installPi(
  root: string,
  layout: "bun" | "npm",
  options: { version?: string; name?: string; shape?: ExportsShape; chain?: number } = {},
): Fixture {
  const packageRoot =
    layout === "bun"
      ? join(root, ".bun", "install", "global", "node_modules")
      : join(root, "npm", "lib", "node_modules");
  const dir = join(packageRoot, "@earendil-works", "pi-coding-agent");
  mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
  const shape = options.shape ?? "conditions";
  const exportsField =
    shape === "conditions"
      ? {
          ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
          "./rpc-entry": { import: "./dist/bundle/rpc-entry.js" },
        }
      : shape === "dot-string"
        ? { ".": "./dist/index.js" }
        : "./dist/index.js";
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: options.name ?? PI_PACKAGE,
      version: options.version ?? "1.5.0",
      exports: exportsField,
      bin: { pi: "dist/bundle/cli.js" },
    }),
  );
  writeFileSync(join(dir, "dist", "index.js"), 'export const marker = "fixture-pi";\n');
  writeFileSync(join(dir, "dist", "bundle", "cli.js"), "#!/usr/bin/env node\n");
  chmodSync(join(dir, "dist", "bundle", "cli.js"), 0o755);
  const binDir = layout === "bun" ? join(root, ".bun", "bin") : join(root, "npm", "bin");
  mkdirSync(binDir, { recursive: true });
  const target = join(dir, "dist", "bundle", "cli.js");
  const link = join(binDir, "pi");
  const hops = options.chain ?? 0;
  let next = target;
  for (let hop = hops; hop >= 1; hop -= 1) {
    const hopPath = join(binDir, `pi-${hop}`);
    symlinkSync(next, hopPath);
    next = hopPath;
  }
  symlinkSync(next, link);
  return { prefix: root, bin: binDir, dir };
}

function writePiPackage(dir: string, version: string, marker: string, options: { name?: string; manifestVersion?: string } = {}): string {
  mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: options.name ?? PI_PACKAGE,
      version: options.manifestVersion ?? version,
      exports: { ".": { import: "./dist/index.js" } },
      bin: { pi: "dist/bundle/cli.js" },
    }),
  );
  writeFileSync(join(dir, "dist", "index.js"), `export const marker = ${JSON.stringify(marker)};\n`);
  writeFileSync(join(dir, "dist", "bundle", "cli.js"), "#!/usr/bin/env node\n");
  chmodSync(join(dir, "dist", "bundle", "cli.js"), 0o755);
  return dir;
}

interface LauncherFixture {
  readonly home: string;
  readonly agent: string;
  readonly bin: string;
  readonly launcher: string;
  readonly packageDir: string;
}

function installLauncher(
  root: string,
  options: {
    readonly version?: string;
    readonly versionText?: string;
    readonly manifestVersion?: string;
    readonly marker?: string;
    readonly release?: boolean;
    readonly link?: boolean;
    readonly script?: string;
  } = {},
): LauncherFixture {
  const home = join(root, "home");
  const agent = join(home, ".pi", "agent");
  const launcher = join(agent, "bin", "pi");
  mkdirSync(join(agent, "bin"), { recursive: true });
  writeFileSync(launcher, options.script ?? "#!/bin/sh\nexit 42\n");
  chmodSync(launcher, 0o755);
  const version = options.version ?? "1.6.0";
  const packageDir = join(agent, "install", "releases", version, "node_modules", PI_PACKAGE);
  if (options.release !== false) {
    writePiPackage(packageDir, version, options.marker ?? `pi-${version}`, {
      ...(options.manifestVersion === undefined ? {} : { manifestVersion: options.manifestVersion }),
    });
  }
  mkdirSync(join(agent, "install"), { recursive: true });
  writeFileSync(join(agent, "install", "current-version"), options.versionText ?? `${version}\n`);
  const bin = options.link === false ? join(agent, "bin") : join(home, ".local", "bin");
  if (options.link !== false) {
    mkdirSync(bin, { recursive: true });
    symlinkSync(launcher, join(bin, "pi"));
  }
  return { home, agent, bin, launcher, packageDir };
}

function installHomePi(root: string, version = PI_VERSION): { readonly home: string; readonly dir: string } {
  const home = join(root, "home");
  const dir = homePiPackageDir(home);
  mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: PI_PACKAGE,
      version,
      exports: { ".": { import: "./dist/index.js" } },
      bin: { pi: "dist/bundle/cli.js" },
    }),
  );
  writeFileSync(join(dir, "dist", "index.js"), 'export const marker = "home-pi";\n');
  writeFileSync(join(dir, "dist", "bundle", "cli.js"), "#!/usr/bin/env node\n");
  chmodSync(join(dir, "dist", "bundle", "cli.js"), 0o755);
  const bin = join(dir, "..", "..", ".bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(dir, "dist", "bundle", "cli.js"), join(bin, "pi"));
  return { home, dir };
}

describe("findPi", () => {
  test("finds a bun global install and an npm global install", async () => {
    const root = await tempRoot();
    const bun = installPi(join(root, "a"), "bun");
    const npm = installPi(join(root, "b"), "npm");
    const fromBun = findPi("pi", { path: bun.bin });
    expect(fromBun.dir).toContain(join(".bun", "install", "global", "node_modules"));
    expect(fromBun.version).toBe("1.5.0");
    const fromNpm = findPi("pi", { path: npm.bin });
    expect(fromNpm.dir).toContain(join("npm", "lib", "node_modules"));
    expect(fromNpm.entry.endsWith(join("dist", "index.js"))).toBe(true);
  });

  test("follows a chain of symlinks to the package", async () => {
    const root = await tempRoot();
    const pi = installPi(root, "npm", { chain: 3 });
    const found = findPi("pi", { path: pi.bin });
    expect(found.dir.endsWith(join("@earendil-works", "pi-coding-agent"))).toBe(true);
  });

  test("a wrapper script is refused, naming its path and the command setting", async () => {
    const root = await tempRoot();
    const pi = installPi(root, "npm");
    const wrapperDir = join(root, "wrapper");
    mkdirSync(wrapperDir, { recursive: true });
    const wrapper = join(wrapperDir, "pi");
    writeFileSync(wrapper, `#!/bin/sh\nexec bun ${join(pi.dir, "dist", "bundle", "cli.js")} "$@"\n`);
    chmodSync(wrapper, 0o755);
    let error: unknown;
    try {
      findPi("pi", { path: wrapperDir });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PiInstallError);
    expect((error as Error).message).toContain(wrapper);
    expect((error as Error).message).toContain("command");
    expect(findPi(join(pi.dir, "dist", "bundle", "cli.js")).version).toBe("1.5.0");
  });

  test("no pi on PATH names pi and the floor", async () => {
    const root = await tempRoot();
    const empty = join(root, "empty");
    mkdirSync(empty);
    expect(() => findPi("pi", { path: empty })).toThrow(new RegExp(PI_FLOOR.replace(/\./g, "\\.")));
    expect(() => findPi("pi", { path: empty })).toThrow(/pi command/);
  });

  test("with no pi on PATH, the pi operad installed in the home is used", async () => {
    const root = await tempRoot();
    const home = installHomePi(root);
    const found = findPi("pi", { path: "", home: home.home });
    expect(found.dir).toBe(home.dir);
    expect(found.version).toBe(PI_VERSION);
    expect(found.command).toBe(process.execPath);
    expect(found.args.at(-1)).toBe(join(home.dir, "dist", "bundle", "cli.js"));
    expect(((await loadPi(found)) as unknown as { marker: string }).marker).toBe("home-pi");
  });

  test("a server the desktop app carries falls back to its own pi, after the home's; a checkout does not", async () => {
    const root = await tempRoot();
    const server = join(root, "server");
    const dir = join(server, "node_modules", PI_PACKAGE);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: PI_PACKAGE, version: PI_VERSION, exports: "./dist/index.js", bin: { pi: "dist/index.js" } }),
    );
    writeFileSync(join(dir, "dist", "index.js"), "");
    const home = join(root, "home");
    const options = { home, path: "", root: server };

    expect(piPresent(home, "", server)).toBe(false);
    expect(() => findPi("pi", options)).toThrow(PiInstallError);

    writeFileSync(join(server, "server.json"), JSON.stringify({ version: "1.0.0" }));
    expect(piPresent(home, "", server)).toBe(true);
    expect(findPi("pi", options).realPath).toBe(dir);

    const own = installHomePi(root);
    expect(findPi("pi", options).realPath).toBe(own.dir);
  });

  test("a pi on PATH wins over the home's pi", async () => {
    const root = await tempRoot();
    const user = installPi(root, "npm", { version: "1.5.0" });
    const home = installHomePi(root);
    const found = findPi("pi", { path: user.bin, home: home.home });
    expect(found.dir).toBe(user.dir);
    expect(found.version).toBe("1.5.0");
  });

  test("a command set by name or path does not fall back to the home's pi", async () => {
    const root = await tempRoot();
    const home = installHomePi(root);
    expect(() => findPi("/nowhere/pi", { path: "", home: home.home })).toThrow(PiInstallError);
    expect(() => findPi("other-pi", { path: "", home: home.home })).toThrow(PiInstallError);
  });

  test("a home with no pi names both the PATH and the install command", async () => {
    const root = await tempRoot();
    const empty = join(root, "empty");
    mkdirSync(empty);
    expect(() => findPi("pi", { path: empty, home: join(root, "home") })).toThrow(/home has no pi installed/);
    expect(() => findPi("pi", { path: empty, home: join(root, "home") })).toThrow(/turn the `pi` plugin on again/);
  });

  test("the home's pi below the floor is refused, naming both versions", async () => {
    const root = await tempRoot();
    const home = installHomePi(root, "1.4.9");
    expect(() => findPi("pi", { path: "", home: home.home })).toThrow(/1\.4\.9/);
    expect(() => findPi("pi", { path: "", home: home.home })).toThrow(/1\.5\.0/);
  });

  test("a package.json with another name all the way up is refused", async () => {
    const root = await tempRoot();
    const pi = installPi(root, "npm", { name: "not-pi" });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "also-not-pi" }));
    expect(() => findPi("pi", { path: pi.bin })).toThrow(/not inside a @earendil-works\/pi-coding-agent package/);
  });

  test("exports[\".\"] as a conditions object, as a string, and as a bare string", async () => {
    const root = await tempRoot();
    for (const shape of ["conditions", "dot-string", "string"] as const) {
      const pi = installPi(join(root, shape), "bun", { shape });
      const found = findPi("pi", { path: pi.bin });
      expect(found.entry.endsWith(join("dist", "index.js"))).toBe(true);
      expect(((await loadPi(found)) as unknown as { marker: string }).marker).toBe("fixture-pi");
    }
    expect(entryOf({ ".": { import: { default: "./x.js" } } })).toBe("./x.js");
    expect(entryOf({ ".": { types: "./x.d.ts" } })).toBeUndefined();
    expect(entryOf(undefined)).toBeUndefined();
  });

  test("an exports entry that is not a file in the package is refused", async () => {
    const root = await tempRoot();
    const pi = installPi(root, "npm");
    const manifest = join(pi.dir, "package.json");
    for (const entry of ["./dist/missing.js", "../../../outside.js"]) {
      writeFileSync(
        manifest,
        JSON.stringify({ name: PI_PACKAGE, version: "1.5.0", exports: { ".": { import: entry } } }),
      );
      writeFileSync(join(root, "npm", "lib", "node_modules", "outside.js"), "export {};\n");
      expect(() => findPi("pi", { path: pi.bin })).toThrow(/not a file in the package/);
    }
  });

  test("a version below the floor is refused naming both versions", async () => {
    const root = await tempRoot();
    const pi = installPi(root, "npm", { version: "1.4.9" });
    expect(() => findPi("pi", { path: pi.bin })).toThrow(/1\.4\.9/);
    expect(() => findPi("pi", { path: pi.bin })).toThrow(/1\.5\.0/);
  });

  test("a prerelease of the floor is below it; a prerelease above it is accepted", async () => {
    const root = await tempRoot();
    const below = installPi(join(root, "below"), "npm", { version: "1.5.0-beta.1" });
    expect(() => findPi("pi", { path: below.bin })).toThrow(/1\.5\.0-beta\.1/);
    const above = installPi(join(root, "above"), "npm", { version: "1.6.0-beta.1" });
    expect(findPi("pi", { path: above.bin }).version).toBe("1.6.0-beta.1");
  });

  test("version order: numbers by value, a prerelease under its release", () => {
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.5.0", "1.5.0")).toBe(0);
    expect(compareVersions("1.5.0-rc.1", "1.5.0")).toBeLessThan(0);
    expect(compareVersions("1.5.0-rc.2", "1.5.0-rc.10")).toBeLessThan(0);
    expect(compareVersions("1.5.0-alpha", "1.5.0-1")).toBeGreaterThan(0);
  });

  test("a command given as a path is used as it is", async () => {
    const root = await tempRoot();
    const pi = installPi(root, "bun");
    expect(findPi(join(pi.bin, "pi"), { path: "" }).version).toBe("1.5.0");
    expect(() => findPi(join(root, "nowhere", "pi"), { path: "" })).toThrow(PiInstallError);
  });

  test("an npm .cmd shim is followed with an injected Windows lookup", async () => {
    const root = await tempRoot();
    const npm = join(root, "npm");
    const dir = join(npm, "node_modules", "@earendil-works", "pi-coding-agent");
    mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: PI_PACKAGE,
        version: PI_VERSION,
        exports: { ".": { import: "./dist/index.js" } },
        bin: { pi: "dist/bundle/cli.js" },
      }),
    );
    writeFileSync(join(dir, "dist", "index.js"), 'export const marker = "shim-pi";\n');
    const script = join(dir, "dist", "bundle", "cli.js");
    writeFileSync(script, "#!/usr/bin/env node\n");
    const shim = "C:\\npm\\pi.cmd";
    const windowsScript =
      "C:\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js";
    const text = `@ECHO off\r\n"%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js" %*\r\n`;
    const toActual = (path: string): string => {
      const normalized = win32.normalize(path);
      const prefix = "c:\\npm\\";
      return normalized.toLowerCase().startsWith(prefix)
        ? join(npm, normalized.slice(prefix.length).split("\\").join("/"))
        : normalized;
    };
    const commandHost = {
      platform: "win32" as const,
      path: "C:\\npm",
      cwd: "C:\\work",
      env: { PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      scriptRunner: "C:\\bun\\bun.exe",
      exists: (path: string) => path.toLowerCase() === shim.toLowerCase() || existsSync(toActual(path)),
      executable: (path: string) => path.toLowerCase() === shim.toLowerCase() || existsSync(toActual(path)),
      read: (path: string) => (path.toLowerCase() === shim.toLowerCase() ? text : undefined),
    };
    const options = {
      platform: "win32" as const,
      commandHost,
      path: "C:\\npm",
      cwd: "C:\\work",
      realpath: toActual,
    };
    const found = findPi(shim, options);
    expect(found.dir).toBe(dir);
    expect(found.realPath).toBe(realpathSync(script));
    expect(found.command).toBe("C:\\bun\\bun.exe");
    expect(found.args).toEqual([...BUN_SCRIPT_FLAGS, windowsScript]);
    expect(unfoundCommand(shim, options)).toEqual({
      command: "C:\\bun\\bun.exe",
      args: [...BUN_SCRIPT_FLAGS, windowsScript],
    });
    expect(signInCommandFor(undefined, shim, options)).toBe("pi");
    expect(signInCommandFor("openai", shim, options)).toBe("pi auth login openai");
  });

  test("a terminal's command line keeps backslashes inside POSIX quoting", () => {
    expect(
      commandLine({
        command: "C:\\Program Files\\bun\\bun.exe",
        args: ["--no-env-file", "--config=\\\\.\\nul", "C:\\home\\cli.js"],
      }),
    ).toBe("'C:\\Program Files\\bun\\bun.exe' --no-env-file '--config=\\\\.\\nul' 'C:\\home\\cli.js'");
  });

  test("the pinned pi version is the one the package ships", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(manifest.dependencies?.[PI_PACKAGE]).toBe(PI_VERSION);
  });

  test("piPresent sees a pi on PATH or installed in the home", async () => {
    const root = await tempRoot();
    const pi = installPi(root, "npm");
    expect(piPresent(join(root, "no-home"), pi.bin)).toBe(true);
    const home = installHomePi(root);
    expect(piPresent(home.home, "")).toBe(true);
    expect(piPresent(join(root, "no-home"), "")).toBe(false);
  });
});

describe("findPi with pi's usual installer", () => {
  test("reads the release named by current-version without running the launcher", async () => {
    const root = await tempRoot();
    const pi = installLauncher(root, {
      link: false,
      script: '#!/bin/sh\ntouch "$0.ran"\nexit 1\n',
    });
    const found = findPi("pi", { path: pi.bin });
    expect(found.version).toBe("1.6.0");
    expect(found.dir).toBe(pi.packageDir);
    expect(found.entry).toBe(join(pi.packageDir, "dist", "index.js"));
    expect(found.realPath).toBe(pi.launcher);
    expect(existsSync(`${pi.launcher}.ran`)).toBe(false);
  });

  const rows: readonly {
    readonly name: string;
    readonly run: (root: string) => void;
  }[] = [
    {
      name: "no version file is still another shell script",
      run: (root) => {
        const pi = installLauncher(root, { link: false });
        const versionFile = join(pi.agent, "install", "current-version");
        rmSync(versionFile);
        expect(() => findPi("pi", { path: pi.bin })).toThrow(/not inside a @earendil-works\/pi-coding-agent package \(a shell wrapper cannot be followed\)/);
      },
    },
    {
      name: "bad version text is refused",
      run: (root) => {
        for (const versionText of ["1.6.0 extra\n", ".\n", "..\n", "1.6.0\nsecond\n", "\n"]) {
          const pi = installLauncher(root, { versionText, link: false });
          expect(() => findPi("pi", { path: pi.bin })).toThrow(PiInstallError);
          expect(() => findPi("pi", { path: pi.bin })).toThrow(/current-version: version is missing or not a version/);
          rmSync(join(root, "home"), { recursive: true, force: true });
        }
      },
    },
    {
      name: "a version that leaves the folder is refused even when a package is there",
      run: (root) => {
        const pi = installLauncher(root, { versionText: "../outside\n", link: false });
        writePiPackage(join(pi.agent, "install", "outside", "node_modules", PI_PACKAGE), "1.6.0", "outside-pi");
        expect(() => findPi("pi", { path: pi.bin })).toThrow(PiInstallError);
        expect(() => findPi("pi", { path: pi.bin })).toThrow(/not a version/);
      },
    },
    {
      name: "a missing release is refused as not a package",
      run: (root) => {
        const pi = installLauncher(root, { version: "1.7.0", release: false, link: false });
        expect(() => findPi("pi", { path: pi.bin })).toThrow(PiInstallError);
        expect(() => findPi("pi", { path: pi.bin })).toThrow(/not a @earendil-works\/pi-coding-agent package/);
        expect(() => findPi("pi", { path: pi.bin })).toThrow(/releases\/1\.7\.0/);
      },
    },
    {
      name: "a release below the floor is refused naming both versions",
      run: (root) => {
        const pi = installLauncher(root, { version: "1.4.9", link: false });
        expect(() => findPi("pi", { path: pi.bin })).toThrow(/1\.4\.9/);
        expect(() => findPi("pi", { path: pi.bin })).toThrow(/1\.5\.0/);
      },
    },
    {
      name: "another shell script keeps its refusal",
      run: (root) => {
        const pi = installPi(root, "npm");
        const wrapperDir = join(root, "wrapper");
        mkdirSync(wrapperDir, { recursive: true });
        const wrapper = join(wrapperDir, "pi");
        writeFileSync(wrapper, "#!/bin/sh\nexit 1\n");
        chmodSync(wrapper, 0o755);
        expect(() => findPi("pi", { path: wrapperDir })).toThrow(PiInstallError);
        expect(() => findPi("pi", { path: wrapperDir })).toThrow(/shell wrapper cannot be followed/);
        expect(findPi(join(pi.dir, "dist", "bundle", "cli.js")).version).toBe("1.5.0");
      },
    },
    {
      name: "the link in .local/bin finds the launcher's release",
      run: (root) => {
        const pi = installLauncher(root, { link: true });
        const found = findPi("pi", { path: pi.bin });
        expect(found.version).toBe("1.6.0");
        expect(found.dir).toBe(pi.packageDir);
        expect(found.entry).toBe(join(pi.packageDir, "dist", "index.js"));
        expect(found.realPath).toBe(pi.launcher);
      },
    },
  ];

  for (const row of rows) {
    test(row.name, async () => {
      row.run(await tempRoot());
    });
  }

  test("starts pi's own program with the node the installer keeps when it is there", async () => {
    const root = await tempRoot();
    const pi = installLauncher(root);
    const nodeDir = join(pi.home, ".local", "share", "pi-node", "current", "bin");
    mkdirSync(nodeDir, { recursive: true });
    const node = join(nodeDir, "node");
    writeFileSync(node, "#!/bin/sh\nexit 0\n");
    chmodSync(node, 0o755);
    const found = findPi("pi", { path: pi.bin });
    expect(found.command).toBe(node);
    expect(found.args).toEqual([join(pi.packageDir, "dist", "bundle", "cli.js")]);
    expect(unfoundCommand("pi", { path: pi.bin })).toEqual({ command: node, args: found.args });
    const cli = join(pi.packageDir, "dist", "bundle", "cli.js");
    expect(signInCommandFor(undefined, "pi", { path: pi.bin })).toBe(`${node} ${cli}`);
    expect(signInCommandFor("openai", "pi", { path: pi.bin })).toBe(`${node} ${cli} auth login openai`);
    const home = installHomePi(join(root, "own"));
    const homeNodeDir = join(root, ".local", "share", "pi-node", "current", "bin");
    mkdirSync(homeNodeDir, { recursive: true });
    const homeNode = join(homeNodeDir, "node");
    writeFileSync(homeNode, "#!/bin/sh\nexit 0\n");
    const own = findPi("pi", { path: "", home: home.home });
    expect(own.command).toBe(homeNode);
    expect(own.args).toEqual([join(home.dir, "dist", "bundle", "cli.js")]);
  });

  test("a located package also starts pi's program with the installer's node", async () => {
    const root = await tempRoot();
    const pi = installPi(root, "npm");
    const nodeDir = join(root, ".local", "share", "pi-node", "current", "bin");
    mkdirSync(nodeDir, { recursive: true });
    const node = join(nodeDir, "node");
    writeFileSync(node, "#!/bin/sh\nexit 0\n");
    const program = join(pi.dir, "dist", "bundle", "cli.js");
    const found = findPi("pi", { path: pi.bin });
    expect(found.command).toBe(node);
    expect(found.args).toEqual([program]);
    expect(signInCommandFor(undefined, "pi", { path: pi.bin })).toBe(`${node} ${program}`);
  });

  test("the next session uses the new version, and one already loaded keeps its own", async () => {
    const root = await tempRoot();
    const pi = installLauncher(root, { version: "1.5.0", marker: "one" });
    const first = findPi("pi", { path: pi.bin });
    const firstPi = (await loadPi(first)) as unknown as { marker: string };
    expect(firstPi.marker).toBe("one");
    writeFileSync(join(pi.agent, "install", "current-version"), "1.6.0\n");
    expect(() => findPi("pi", { path: pi.bin })).toThrow(/not a @earendil-works\/pi-coding-agent package/);
    writePiPackage(join(pi.agent, "install", "releases", "1.6.0", "node_modules", PI_PACKAGE), "1.6.0", "two");
    const second = findPi("pi", { path: pi.bin });
    expect(second.version).toBe("1.6.0");
    expect(second.dir).not.toBe(first.dir);
    const secondPi = (await loadPi(second)) as unknown as { marker: string };
    expect(secondPi.marker).toBe("two");
    expect(firstPi.marker).toBe("one");
  });
});
