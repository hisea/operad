import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { EARLIER_SERVICE_LABEL } from "../../src/cli/earlier-names.ts";
import { serviceSpecOf } from "../../src/cli/main.ts";
import { moveNodeService, runningService, type NodeMove } from "../../src/cli/node-move.ts";
import {
  installService,
  launchAgentText,
  presentService,
  realServiceHost,
  systemdUnitText,
  uninstallService,
  type ServiceHost,
  type ServiceSpec,
} from "../../src/cli/service.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const OLD = "io.operad.test.old";
const NEW = "io.operad.test.new";
const AGENTS = "/Users/me/Library/LaunchAgents";
const UNITS = "/Users/me/.config/systemd/user";
const DIR = "/home/me/.operad-node";

function spec(platform: NodeJS.Platform, extra: Partial<ServiceSpec> = {}): ServiceSpec {
  return {
    platform,
    label: NEW,
    replaces: OLD,
    program: ["/usr/local/bin/bun", `${DIR}/current/bin/operad.ts`],
    arguments: ["node", "run", "--dir", DIR],
    home: DIR,
    port: 0,
    path: "/usr/bin",
    ...extra,
  };
}

/** Thrown by the fake where a test cuts a run short, as a kill would. */
class Killed extends Error {}

/**
 * Files in memory and a service manager that knows which services are loaded
 * (launchd) or enabled (systemd). `dieAt` ends the run before the step whose
 * description starts with it; `refuses` makes a command fail.
 */
function machine(platform: NodeJS.Platform, options: { refuses?: string; dieAt?: string } = {}) {
  const files = new Map<string, string>();
  const up = new Set<string>();
  const steps: string[] = [];
  let dieAt = options.dieAt;
  let dead = false;
  const step = (text: string): void => {
    dead ||= dieAt !== undefined && text.startsWith(dieAt);
    if (dead) throw new Killed(text);
    steps.push(text);
  };
  const under = (path: string): string[] => [...files.keys()].filter((one) => one === path || one.startsWith(`${path}/`));
  const answer = (command: readonly string[]): number => {
    const label = basename(command.at(-1) ?? "").replace(/\.(plist|service)$/, "");
    if (command.includes("bootstrap")) up.add(label);
    if (command.includes("bootout")) return up.delete(label) ? 0 : 3;
    if (command.includes("print")) return up.has(label) ? 0 : 113;
    if (command.includes("enable")) up.add(label);
    if (command.includes("disable")) up.delete(label);
    return 0;
  };
  const host: ServiceHost = {
    platform,
    uid: 501,
    userHome: "/Users/me",
    async run(command) {
      const line = command.join(" ");
      step(line);
      if (options.refuses !== undefined && line.startsWith(options.refuses)) return { code: 1, out: "refused" };
      return { code: answer(command), out: "" };
    },
    write(path, text) {
      step(`write ${path}`);
      files.set(path, text);
    },
    read: (path) => files.get(path),
    list: (folder) => [...files.keys()].filter((path) => dirname(path) === folder).map((path) => basename(path)),
    remove(path) {
      step(`remove ${path}`);
      for (const one of under(path)) files.delete(one);
    },
    exists: (path) => under(path).length > 0,
  };
  return { host, files, up, steps, revive: () => {
      dieAt = undefined;
      dead = false;
    } };
}

/** A machine with the earlier service installed and running. */
function withEarlier(platform: "darwin" | "linux", options: { refuses?: string; dieAt?: string } = {}) {
  const at = machine(platform, options);
  const earlier = spec(platform, { label: OLD, replaces: undefined });
  if (platform === "darwin") at.files.set(`${AGENTS}/${OLD}.plist`, launchAgentText(earlier));
  else {
    at.files.set(`${UNITS}/${OLD}.service`, systemdUnitText(earlier));
    at.files.set(`${UNITS}/${OLD}.service.d/path.conf`, '[Service]\nEnvironment="PATH=/opt/bin"\n');
  }
  at.up.add(OLD);
  return at;
}

const onlyNew = {
  darwin: [`${AGENTS}/${NEW}.plist`],
  linux: [`${UNITS}/${NEW}.service`, `${UNITS}/${NEW}.service.d/path.conf`],
};

const files = (at: ReturnType<typeof machine>): string[] => [...at.files.keys()].sort();

describe("installing over the service of the earlier name", () => {
  test("launchd: the old agent is unloaded and removed before the new one is written", async () => {
    const at = withEarlier("darwin");
    await installService(spec("darwin"), at.host);
    expect(files(at)).toEqual(onlyNew.darwin);
    expect([...at.up]).toEqual([NEW]);
    expect(at.steps.indexOf(`remove ${AGENTS}/${OLD}.plist`)).toBeGreaterThan(-1);
    expect(at.steps.indexOf(`remove ${AGENTS}/${OLD}.plist`)).toBeLessThan(at.steps.indexOf(`write ${AGENTS}/${NEW}.plist`));
  });

  test("systemd: the old unit is disabled and removed first, and its drop-in folder moves", async () => {
    const at = withEarlier("linux");
    await installService(spec("linux"), at.host);
    expect(files(at)).toEqual(onlyNew.linux);
    expect(at.files.get(`${UNITS}/${NEW}.service.d/path.conf`)).toContain("PATH=/opt/bin");
    expect([...at.up]).toEqual([NEW]);
    expect(at.steps.indexOf(`systemctl --user disable --now ${OLD}.service`)).toBeGreaterThan(-1);
    expect(at.steps.indexOf(`systemctl --user disable --now ${OLD}.service`)).toBeLessThan(
      at.steps.indexOf(`write ${UNITS}/${NEW}.service`),
    );
  });

  test("a machine without the old service is not asked about it", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const at = machine(platform);
      await installService(spec(platform), at.host);
      expect(at.steps.filter((line) => line.includes(OLD))).toEqual([]);
    }
  });

  test("a drop-in file the new folder has with other text is kept, and so is the old folder", async () => {
    const at = withEarlier("linux");
    at.files.set(`${UNITS}/${NEW}.service.d/path.conf`, "mine\n");
    await installService(spec("linux"), at.host);
    expect(at.files.get(`${UNITS}/${NEW}.service.d/path.conf`)).toBe("mine\n");
    expect(at.files.has(`${UNITS}/${OLD}.service.d/path.conf`)).toBe(true);
  });

  test("launchd: an old agent that stays loaded stops the install, so that there are not two", async () => {
    const at = withEarlier("darwin", { refuses: `launchctl bootout gui/501/${OLD}` });
    await expect(installService(spec("darwin"), at.host)).rejects.toThrow("bootout");
    expect(files(at)).toEqual([`${AGENTS}/${OLD}.plist`]);
  });

  test("Windows deletes the old task", async () => {
    const at = machine("win32");
    await installService(spec("win32", { home: "C:\\op" }), at.host);
    expect(at.steps).toContain(`schtasks /Delete /TN ${OLD} /F`);
  });

  test("uninstalling removes the old one too", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const at = withEarlier(platform);
      await uninstallService(spec(platform), at.host);
      expect(files(at).filter((path) => path.endsWith(".plist") || path.endsWith(".service"))).toEqual([]);
      expect([...at.up]).toEqual([]);
    }
  });

  test("a run killed before any of its steps is put right by the next one", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const whole = withEarlier(platform);
      await installService(spec(platform), whole.host);
      expect(whole.steps.length).toBeGreaterThan(3);
      for (const cut of whole.steps) {
        const at = withEarlier(platform, { dieAt: cut });
        await expect(installService(spec(platform), at.host)).rejects.toThrow(Killed);
        at.revive();
        // Never both loaded or enabled.
        expect(at.up.size).toBeLessThan(2);
        await installService(spec(platform), at.host);
        expect([cut, ...files(at)]).toEqual([cut, ...onlyNew[platform]]);
        expect([...at.up]).toEqual([NEW]);
      }
    }
  });

  test("stop and restart act on the old service while it is the only one", () => {
    const at = withEarlier("darwin");
    expect(presentService(spec("darwin"), at.host).label).toBe(OLD);
    at.files.set(`${AGENTS}/${NEW}.plist`, "");
    expect(presentService(spec("darwin"), at.host).label).toBe(NEW);
  });
});

function move(
  at: ReturnType<typeof machine>,
  platform: NodeJS.Platform,
  running: string | undefined,
  log: string[] = [],
  dir: string = DIR,
): NodeMove {
  const stopping = () => false;
  return { spec: spec(platform), host: at.host, dir, server: "https://mac.example.ts.net", running, log: (line) => void log.push(line), stopping };
}

describe("a worker node's own way over", () => {
  test("systemd: from the old service it enables the new unit, disables the old and starts the new, which ends it", async () => {
    const at = withEarlier("linux");
    expect(await moveNodeService(move(at, "linux", OLD))).toBe("moved");
    expect(at.steps.filter((line) => line.startsWith("systemctl"))).toEqual([
      "systemctl --user daemon-reload",
      `systemctl --user enable ${NEW}.service`,
      `systemctl --user disable ${OLD}.service`,
      `systemctl --user start --no-block ${NEW}.service`,
    ]);
    const unit = at.files.get(`${UNITS}/${NEW}.service`) ?? "";
    expect(unit).toContain(`Conflicts=${OLD}.service\nAfter=${OLD}.service\n`);
    expect(at.files.get(`${UNITS}/${NEW}.service.d/path.conf`)).toContain("PATH=/opt/bin");

    // The new service's daemon removes what is left.
    expect(await moveNodeService(move(at, "linux", NEW))).toBe("go");
    expect(files(at)).toEqual(onlyNew.linux);
    expect([...at.up]).toEqual([NEW]);
  });

  test("launchd: the new agent is loaded before the old one is booted out, and then removes its file", async () => {
    const at = withEarlier("darwin");
    expect(await moveNodeService(move(at, "darwin", OLD))).toBe("moved");
    expect(at.steps.indexOf(`launchctl bootstrap gui/501 ${AGENTS}/${NEW}.plist`)).toBeLessThan(
      at.steps.indexOf(`launchctl bootout gui/501/${OLD}`),
    );
    expect([...at.up]).toEqual([NEW]);
    expect(await moveNodeService(move(at, "darwin", NEW))).toBe("go");
    expect(files(at)).toEqual(onlyNew.darwin);
  });

  test("killed before any step, something still starts at boot and the next run finishes", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const whole = withEarlier(platform);
      await moveNodeService(move(whole, platform, OLD));
      await moveNodeService(move(whole, platform, NEW));
      expect(whole.steps.length).toBeGreaterThan(3);
      for (const cut of whole.steps) {
        const at = withEarlier(platform, { dieAt: cut });
        // The move catches a failed step, so the kill shows as a run that ends early.
        if ((await moveNodeService(move(at, platform, OLD))) === "moved") await moveNodeService(move(at, platform, NEW));
        at.revive();
        // launchd loads each agent file at login; systemd starts the enabled units.
        const starts = platform === "darwin" ? [OLD, NEW].filter((label) => at.files.has(`${AGENTS}/${label}.plist`)) : [...at.up];
        expect([cut, starts.length > 0]).toEqual([cut, true]);
        at.up.clear();
        for (const label of starts) at.up.add(label);
        if (starts.includes(OLD)) expect(await moveNodeService(move(at, platform, OLD))).toBe("moved");
        await moveNodeService(move(at, platform, NEW));
        expect([cut, ...files(at)]).toEqual([cut, ...onlyNew[platform]]);
      }
    }
  });

  test("a move the manager refuses keeps the old service and says the one command", async () => {
    for (const [platform, refuses] of [
      ["linux", "systemctl --user start"],
      ["linux", "systemctl --user enable"],
      ["darwin", "launchctl bootstrap"],
    ] as const) {
      const at = withEarlier(platform, { refuses });
      const log: string[] = [];
      expect(await moveNodeService(move(at, platform, OLD, log))).toBe("go");
      expect(at.files.has(platform === "darwin" ? `${AGENTS}/${OLD}.plist` : `${UNITS}/${OLD}.service`)).toBe(true);
      expect(at.up.has(OLD)).toBe(true);
      expect(log.at(-1)).toContain("could not move");
      expect(log.at(-1)).toContain(`node join https://mac.example.ts.net --dir ${DIR}`);
    }
  });

  test("launchd: an old agent that cannot be booted out leaves it alone, with the new one unloaded and gone", async () => {
    const at = withEarlier("darwin", { refuses: `launchctl bootout gui/501/${OLD}` });
    const log: string[] = [];
    expect(await moveNodeService(move(at, "darwin", OLD, log))).toBe("go");
    expect([...at.up]).toEqual([OLD]);
    expect(files(at)).toEqual([`${AGENTS}/${OLD}.plist`]);
    expect(log.at(-1)).toContain("could not move");
  });

  test("a command that fails while the daemon is being stopped undoes nothing", async () => {
    for (const [platform, refuses] of [
      ["darwin", `launchctl bootout gui/501/${OLD}`],
      ["linux", "systemctl --user start"],
    ] as const) {
      const at = withEarlier(platform, { refuses });
      expect(await moveNodeService({ ...move(at, platform, OLD), stopping: () => true })).toBe("moved");
      expect(at.files.has(platform === "darwin" ? `${AGENTS}/${NEW}.plist` : `${UNITS}/${NEW}.service`)).toBe(true);
      expect(at.up.has(NEW)).toBe(true);
    }
  });

  test("a daemon a person started, or another folder's service, changes nothing", async () => {
    for (const [running, dir] of [
      [undefined, DIR],
      [OLD, "/elsewhere"],
      [NEW, "/elsewhere"],
    ] as const) {
      const at = withEarlier("linux");
      expect(await moveNodeService(move(at, "linux", running, [], dir))).toBe("go");
      expect(at.steps).toEqual([]);
    }
  });

  test("which service runs a daemon: launchd's environment, systemd's control group", () => {
    const group = (label: string) => () => `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${label}.service\n`;
    expect(runningService("linux", {}, group("io.operad.node"))).toBe("io.operad.node");
    expect(runningService("linux", {}, group("tmux"))).toBeUndefined();
    expect(
      runningService("linux", {}, () => {
        throw new Error("no /proc");
      }),
    ).toBeUndefined();
    expect(runningService("darwin", { XPC_SERVICE_NAME: "io.operad.node" })).toBe("io.operad.node");
    expect(runningService("darwin", { XPC_SERVICE_NAME: "0" })).toBeUndefined();
  });

  test("the real host reads, lists and removes a drop-in folder", async () => {
    const root = await tempRoot("operad-units-");
    const host = realServiceHost("linux");
    const folder = join(root, "x.service.d");
    host.write(join(folder, "path.conf"), "text\n", "utf8");
    expect(host.read(join(folder, "path.conf"))).toBe("text\n");
    expect(host.read(join(folder, "none"))).toBeUndefined();
    expect(host.list(folder)).toEqual(["path.conf"]);
    expect(host.list(join(root, "none"))).toEqual([]);
    expect(readFileSync(join(folder, "path.conf"), "utf8")).toBe("text\n");
    host.remove(folder);
    expect(existsSync(folder)).toBe(false);
  });
});

describe("which label a service takes the place of", () => {
  test("serve's own takes the earlier one's; a label given by hand takes none", () => {
    const settings = { home: "/home/me/.operad", port: 8766 };
    expect(serviceSpecOf(settings, {}, "darwin").replaces).toBe(EARLIER_SERVICE_LABEL);
    expect(serviceSpecOf(settings, { OPERAD_SERVICE_LABEL: "io.operad.test.own" }, "darwin").replaces).toBeUndefined();
  });
});
