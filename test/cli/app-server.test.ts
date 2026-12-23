import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  chooseServer,
  installCopy,
  installedService,
  prepareServer,
  programOf,
  pruneCopies,
  wholeCopy,
  type InstalledService,
  type PrepareOptions,
} from "../../src/cli/app-server.ts";
import { launchAgentText, type ServiceHost } from "../../src/cli/service.ts";
import * as clone from "../../src/platform/clone.ts";
import { compareServerVersions, packagedServer, saidVersion } from "../../src/platform/packaged.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const LABEL = "io.operad.test";

/** A server folder as the app carries one: its version, its Bun and its command line. */
function writeServer(folder: string, version: string): string {
  mkdirSync(join(folder, "bin"), { recursive: true });
  writeFileSync(join(folder, "server.json"), JSON.stringify({ version }));
  writeFileSync(join(folder, "bun"), "bun");
  writeFileSync(join(folder, "bin", "operad.ts"), `// ${version}\n`);
  return folder;
}

interface World {
  readonly from: string;
  readonly into: string;
  readonly plist: string;
  readonly serviceDir: string;
}

async function world(bundled: string): Promise<World> {
  const root = await tempRoot("operad-app-server-");
  const serviceDir = join(root, "services");
  mkdirSync(serviceDir);
  const into = join(root, "copies & more");
  mkdirSync(into);
  return { from: writeServer(join(root, "app"), bundled), into, serviceDir, plist: join(serviceDir, `${LABEL}.plist`) };
}

function writeService(plist: string, program: readonly string[]): void {
  writeFileSync(
    plist,
    launchAgentText({ platform: "darwin", label: LABEL, program, home: "/home/me/.operad", port: 8766, path: "/usr/bin" }),
  );
}

/** launchd as far as the app asks it: whether the service is loaded, and it stays so for `lingers` more looks after a bootout. */
function launchd(state: { loaded: boolean; lingers?: number; refuses?: boolean }) {
  const commands: string[] = [];
  const waits: number[] = [];
  let lingers = state.lingers ?? 0;
  let leaving = false;
  const host: ServiceHost = {
    platform: "darwin",
    uid: 501,
    userHome: "/Users/me",
    run(command) {
      const verb = command[1] ?? "";
      commands.push(verb);
      if (verb === "print") {
        if (leaving) {
          if (lingers > 0) lingers -= 1;
          else state.loaded = false;
        }
        return Promise.resolve({ code: state.loaded ? 0 : 113, out: "" });
      }
      if (verb === "bootout") leaving = true;
      // launchd loads nothing over a service that has not gone yet.
      if (verb === "bootstrap" && state.loaded) return Promise.resolve({ code: 37, out: "Operation already in progress" });
      if (verb === "bootstrap" && state.refuses === true) return Promise.resolve({ code: 5, out: "Input/output error" });
      if (verb === "bootstrap") state.loaded = true;
      return Promise.resolve({ code: 0, out: "" });
    },
    write: () => {},
    remove: () => {},
    read: () => undefined,
    list: () => [],
    exists: existsSync,
  };
  return { host, commands, waits, wait: (ms: number) => (waits.push(ms), Promise.resolve()) };
}

function options(at: World, host: ReturnType<typeof launchd>, running: readonly string[] = []): PrepareOptions {
  return {
    from: at.from,
    into: at.into,
    host: host.host,
    label: LABEL,
    serviceDir: at.serviceDir,
    commands: () => Promise.resolve(running),
    wait: host.wait,
  };
}

describe("which server copy is used", () => {
  const app = (version: string, whole = true): InstalledService => ({ kind: "app", version, whole });

  test("versions compare by their numbers", () => {
    expect(compareServerVersions("0.7.10", "0.7.9")).toBeGreaterThan(0);
    expect(compareServerVersions("0.8.0", "0.7.9999")).toBeGreaterThan(0);
    expect(compareServerVersions("0.7.2414", "0.7.2414")).toBe(0);
  });

  test("with no service the bundled server is copied once", () => {
    expect(chooseServer("1.0.2", [], { kind: "none" })).toEqual({ version: "1.0.2", copy: true, repoint: false });
    expect(chooseServer("1.0.2", ["1.0.2"], { kind: "none" })).toEqual({ version: "1.0.2", copy: false, repoint: false });
  });

  test("a newer bundled server is copied and the service pointed at it", () => {
    expect(chooseServer("1.0.3", ["1.0.2"], app("1.0.2"))).toEqual({ version: "1.0.3", copy: true, repoint: true });
  });

  test("an older bundled server leaves a newer one alone", () => {
    expect(chooseServer("1.0.1", ["1.0.3"], app("1.0.3"))).toEqual({ version: "1.0.3", copy: false, repoint: false });
    expect(chooseServer("1.0.1", ["1.0.3"], { kind: "none" })).toEqual({ version: "1.0.3", copy: false, repoint: false });
  });

  test("the same version changes nothing", () => {
    expect(chooseServer("1.0.2", ["1.0.2"], app("1.0.2"))).toEqual({ version: "1.0.2", copy: false, repoint: false });
  });

  test("a service from anywhere else is left alone, whatever its version", () => {
    expect(chooseServer("9.0.0", [], { kind: "other" })).toEqual({ version: undefined, copy: false, repoint: false });
  });

  test("a half-written copy the service runs from is made again", () => {
    expect(chooseServer("1.0.2", [], app("1.0.2", false))).toEqual({ version: "1.0.2", copy: true, repoint: true });
    // A newer copy that is not whole is not one to keep.
    expect(chooseServer("1.0.2", [], app("1.0.3", false))).toEqual({ version: "1.0.2", copy: true, repoint: true });
  });
});

describe("a server copy", () => {
  test("is whole only with its version and its Bun", async () => {
    const at = await world("1.0.0");
    installCopy(at.from, at.into, "1.0.0");
    expect(wholeCopy(at.into, "1.0.0")).toBe(true);
    expect(wholeCopy(at.into, "1.0.1")).toBe(false);
    rmSync(programOf(join(at.into, "1.0.0")).bun);
    expect(wholeCopy(at.into, "1.0.0")).toBe(false);
    installCopy(at.from, at.into, "1.0.0");
    expect(wholeCopy(at.into, "1.0.0")).toBe(true);
    expect(readdirSync(at.into)).toEqual(["1.0.0"]);
  });

  test.if(process.platform === "darwin")("is cloned, its links kept as links, where the disk can", async () => {
    const at = await world("1.0.0");
    symlinkSync("bin/operad.ts", join(at.from, "link"));
    const cloned = spyOn(clone, "cloneTree");
    try {
      installCopy(at.from, at.into, "1.0.0");
      expect(cloned.mock.results.map((result) => result.value)).toEqual([true]);
    } finally {
      cloned.mockRestore();
    }
    expect(wholeCopy(at.into, "1.0.0")).toBe(true);
    expect(readlinkSync(join(at.into, "1.0.0", "link"))).toBe("bin/operad.ts");
    expect(readFileSync(programOf(join(at.into, "1.0.0")).script, "utf8")).toBe("// 1.0.0\n");
  });

  test("where it cannot be cloned every file is copied, and nothing of the try is left in it", async () => {
    const at = await world("1.0.0");
    symlinkSync("bin/operad.ts", join(at.from, "link"));
    const tried: string[] = [];
    installCopy(at.from, at.into, "1.0.0", {
      clone: (_from, to) => {
        tried.push(to);
        mkdirSync(to);
        writeFileSync(join(to, "half"), "half");
        return false;
      },
    });
    expect(tried).toHaveLength(1);
    expect(wholeCopy(at.into, "1.0.0")).toBe(true);
    expect(readlinkSync(join(at.into, "1.0.0", "link"))).toBe("bin/operad.ts");
    expect(existsSync(join(at.into, "1.0.0", "half"))).toBe(false);
    expect(readdirSync(at.into)).toEqual(["1.0.0"]);
  });

  test("a folder that says no server is not one", async () => {
    const root = await tempRoot();
    expect(packagedServer(root)).toBeUndefined();
    writeFileSync(join(root, "server.json"), JSON.stringify({ version: "../1" }));
    expect(packagedServer(root)).toBeUndefined();
  });

  test("says its packaged version; a source checkout its short commit, or nothing without one", async () => {
    const source = await tempRoot();
    const packaged = await tempRoot();
    writeFileSync(join(packaged, "server.json"), JSON.stringify({ version: "0.7.2792" }));
    const commit = "0123456789abcdef0123456789abcdef01234567";
    for (const [root, given, said] of [
      [packaged, undefined, "0.7.2792"],
      [packaged, commit, "0.7.2792"],
      [source, commit, "0123456789ab"],
      [source, undefined, undefined],
    ] as const) {
      expect(saidVersion(root, given)).toBe(said);
    }
  });

  test("a process killed while copying leaves no copy, and the next run makes it and clears the rest", async () => {
    const at = await world("1.0.0");
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "../fixtures/server-copy-kill-child.ts"), at.from, at.into, "1.0.0"],
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    expect(existsSync(join(at.into, "1.0.0"))).toBe(false);
    expect(wholeCopy(at.into, "1.0.0")).toBe(false);
    expect(readdirSync(at.into)).toEqual([`.partial-1.0.0-${child.pid}`]);

    const host = launchd({ loaded: false });
    const prepared = await prepareServer(options(at, host));
    expect(prepared.script).toBe(programOf(join(prepared.script, "../..")).script);
    expect(readdirSync(at.into)).toEqual(["1.0.0"]);
    expect(wholeCopy(at.into, "1.0.0")).toBe(true);
  });

  test("older copies go, but the newest of them, one in use, and a newer one stay", async () => {
    const at = await world("1.0.0");
    for (const version of ["1.0.1", "1.0.2", "1.0.3", "1.0.4", "1.0.6"]) writeServer(join(at.into, version), version);
    mkdirSync(join(at.into, ".partial-1.0.5-11"));
    mkdirSync(join(at.into, ".partial-1.0.5-12"));
    pruneCopies(at.into, "1.0.4", [`${join(at.into, "1.0.1", "bun")} serve`], (pid) => pid === 12);
    expect(readdirSync(at.into).sort()).toEqual([".partial-1.0.5-12", "1.0.1", "1.0.3", "1.0.4", "1.0.6"]);
  });

  test("nothing older goes when the processes cannot be listed", async () => {
    const at = await world("1.0.0");
    for (const version of ["1.0.1", "1.0.2", "1.0.3"]) writeServer(join(at.into, version), version);
    pruneCopies(at.into, "1.0.3", undefined);
    expect(readdirSync(at.into).sort()).toEqual(["1.0.1", "1.0.2", "1.0.3"]);
  });
});

describe("what the service runs", () => {
  test("a copy of the app's, a source checkout, a file that does not say, and none", async () => {
    const at = await world("1.0.0");
    expect(installedService(at.plist, at.into)).toEqual({ kind: "none" });
    installCopy(at.from, at.into, "1.0.0");
    const own = programOf(join(at.into, "1.0.0"));
    writeService(at.plist, [own.bun, "--no-env-file", own.script]);
    expect(installedService(at.plist, at.into)).toEqual({ kind: "app", version: "1.0.0", whole: true });
    writeService(at.plist, ["/opt/bun", "/src/operad/bin/operad.ts"]);
    expect(installedService(at.plist, at.into)).toEqual({ kind: "other", bun: "/opt/bun", script: "/src/operad/bin/operad.ts" });
    writeFileSync(at.plist, "<plist></plist>");
    expect(installedService(at.plist, at.into)).toEqual({ kind: "other" });
  });
});

describe("preparing the server", () => {
  async function serving(bundled: string, installed: string): Promise<World> {
    const at = await world(bundled);
    const old = writeServer(join(at.into, installed), installed);
    writeService(at.plist, [programOf(old).bun, "--no-env-file", programOf(old).script]);
    return at;
  }

  test("a newer app copies its server, points the service at it and waits for the old one to unload", async () => {
    const at = await serving("1.0.1", "1.0.0");
    const before = readFileSync(at.plist, "utf8");
    const host = launchd({ loaded: true, lingers: 2 });
    const prepared = await prepareServer(options(at, host));
    expect(prepared).toMatchObject({ service: "app", restarted: true });
    expect(host.commands).toEqual(["print", "bootout", "print", "print", "print", "bootstrap"]);
    expect(host.waits).toEqual([100, 100]);
    expect(prepared.script.endsWith(join("1.0.1", "bin", "operad.ts"))).toBe(true);
    // Only the folder of the program changes.
    expect(readFileSync(at.plist, "utf8")).toBe(before.replaceAll("/1.0.0/", "/1.0.1/"));
    expect(installedService(at.plist, join(prepared.script, "../../.."))).toEqual({ kind: "app", version: "1.0.1", whole: true });
    expect(readdirSync(at.into).sort()).toEqual(["1.0.0", "1.0.1"]);
  });

  test("a server that takes as long to stop as launchd lets it is waited for before the new one is loaded", async () => {
    const at = await serving("1.0.1", "1.0.0");
    // 20 seconds of looks 100 ms apart: with tasks running, ending their commands and agents takes a while.
    const host = launchd({ loaded: true, lingers: 200 });
    expect(await prepareServer(options(at, host))).toMatchObject({ service: "app", restarted: true });
    expect(host.commands.at(-1)).toBe("bootstrap");
    expect(host.waits).toHaveLength(200);
  });

  test("a service that is not loaded is rewritten and not started", async () => {
    const at = await serving("1.0.1", "1.0.0");
    const host = launchd({ loaded: false });
    const prepared = await prepareServer(options(at, host));
    expect(prepared.restarted).toBe(false);
    expect(host.commands).toEqual(["print"]);
    expect(readFileSync(at.plist, "utf8")).toContain("/1.0.1/");
  });

  test("a service launchd refuses to load again is an error", async () => {
    const at = await serving("1.0.1", "1.0.0");
    const host = launchd({ loaded: true, refuses: true });
    await expect(prepareServer(options(at, host))).rejects.toThrow("launchctl bootstrap failed: Input/output error");
  });

  test("an older app runs the newer server and touches nothing", async () => {
    const at = await serving("1.0.0", "1.0.1");
    const before = readFileSync(at.plist, "utf8");
    const host = launchd({ loaded: true });
    const prepared = await prepareServer(options(at, host));
    expect(prepared.script.endsWith(join("1.0.1", "bin", "operad.ts"))).toBe(true);
    expect(host.commands).toEqual([]);
    expect(readFileSync(at.plist, "utf8")).toBe(before);
    expect(readdirSync(at.into)).toEqual(["1.0.1"]);
  });

  test("a service from a source checkout is neither copied over nor changed", async () => {
    const at = await world("1.0.1");
    writeService(at.plist, ["/opt/bun", "/src/operad/bin/operad.ts"]);
    const before = readFileSync(at.plist, "utf8");
    const host = launchd({ loaded: true });
    expect(await prepareServer(options(at, host))).toEqual({
      bun: "/opt/bun",
      script: "/src/operad/bin/operad.ts",
      service: "other",
      restarted: false,
    });
    expect(host.commands).toEqual([]);
    expect(readFileSync(at.plist, "utf8")).toBe(before);
    expect(readdirSync(at.into)).toEqual([]);
  });

  test("a service file that does not say what it runs is left as it is, and the app uses its own server", async () => {
    const at = await world("1.0.1");
    writeFileSync(at.plist, "<plist></plist>");
    const prepared = await prepareServer(options(at, launchd({ loaded: true })));
    expect(prepared).toMatchObject({ service: "other", restarted: false });
    expect(prepared.script.endsWith(join("1.0.1", "bin", "operad.ts"))).toBe(true);
    expect(readFileSync(at.plist, "utf8")).toBe("<plist></plist>");
  });
});

describe("a service installed under the earlier label", () => {
  const OLD = "io.operad.test.old";

  async function earlier(program: (at: World) => readonly string[]) {
    const at = await world("1.0.1");
    const old = join(at.serviceDir, `${OLD}.plist`);
    writeFileSync(old, launchAgentText({ platform: "darwin", label: OLD, program: program(at), home: "/home/me/.operad", port: 8766, path: "/opt/bin" }));
    return { at, old };
  }

  test("from an app moves to the new label with the same home, port and PATH, on the newer server", async () => {
    const { at, old } = await earlier((at) => {
      const copy = programOf(writeServer(join(at.into, "1.0.0"), "1.0.0"));
      return [copy.bun, copy.script];
    });
    const before = readFileSync(old, "utf8");
    const host = launchd({ loaded: false });
    const prepared = await prepareServer({ ...options(at, host), replaces: OLD });
    expect(prepared).toMatchObject({ service: "app", restarted: true });
    expect(readdirSync(at.serviceDir)).toEqual([`${LABEL}.plist`]);
    expect(readFileSync(at.plist, "utf8")).toBe(before.replace(`>${OLD}<`, `>${LABEL}<`).replaceAll("/1.0.0/", "/1.0.1/"));
    expect(host.commands).toContain("bootstrap");
  });

  test("that stays loaded keeps its file, and the new one is neither written nor loaded", async () => {
    const { at, old } = await earlier((at) => {
      const copy = programOf(writeServer(join(at.into, "1.0.0"), "1.0.0"));
      return [copy.bun, copy.script];
    });
    const before = readFileSync(old, "utf8");
    const host = launchd({ loaded: true, lingers: Number.POSITIVE_INFINITY });
    await expect(prepareServer({ ...options(at, host), replaces: OLD })).rejects.toThrow("launchctl bootout gui/501/io.operad.test.old failed");
    expect(readFileSync(old, "utf8")).toBe(before);
    expect(existsSync(at.plist)).toBe(false);
    expect(host.commands).not.toContain("bootstrap");
  });

  test("from a source checkout is left as it is", async () => {
    const { at, old } = await earlier(() => ["/opt/bun", "/src/operad/bin/operad.ts"]);
    const before = readFileSync(old, "utf8");
    const host = launchd({ loaded: true });
    const prepared = await prepareServer({ ...options(at, host), replaces: OLD });
    expect(prepared).toMatchObject({ service: "other", script: "/src/operad/bin/operad.ts" });
    expect(readFileSync(old, "utf8")).toBe(before);
    expect(readdirSync(at.serviceDir)).toEqual([`${OLD}.plist`]);
    expect(host.commands).toEqual([]);
  });
});
