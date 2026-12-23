import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { programOf } from "../../src/cli/app-server.ts";
import { launchAgentText, systemdUnitText, type ServiceSpec } from "../../src/cli/service.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const OLD = "io.operad.test.old";
const NEW = "io.operad.test.new";
const CHILD = join(import.meta.dir, "..", "fixtures", "move-service.ts");
const DIR = "/home/me/.operad-node";
const DROP_IN = '[Service]\nEnvironment="PATH=/opt/bin"\n';

/**
 * `launchctl` and `systemctl` that keep in files what is enabled and what is
 * loaded, log what they are asked, and after doing the call named by
 * FAKE_KILL_AT kill the process that asked.
 */
const script = (name: string): string => `#!/bin/sh
echo "${name} $*" >> "$FAKE_LOG"
s="$FAKE_STATE"
eval "last=\\\${$#}"
label=\${last##*/}; label=\${label%.plist}; label=\${label%.service}
code=0
case "${name} $1 $2" in
  "launchctl bootstrap"*) : > "$s/loaded/$label";;
  "launchctl bootout"*) if [ -e "$s/loaded/$label" ]; then rm "$s/loaded/$label"; else code=3; fi;;
  "launchctl print"*) [ -e "$s/loaded/$label" ] || code=113;;
  "systemctl --user enable") : > "$s/enabled/$label"; if [ "$3" = --now ]; then : > "$s/loaded/$label"; fi;;
  "systemctl --user disable") rm -f "$s/enabled/$label"; if [ "$3" = --now ]; then rm -f "$s/loaded/$label"; fi;;
  "systemctl --user start")
    : > "$s/loaded/$label"
    other=$(sed -n 's/^Conflicts=//p' "$s/units/$last")
    if [ -n "$other" ]; then rm -f "$s/loaded/\${other%.service}"; fi;;
esac
case "${name} $*" in "$FAKE_KILL_AT"*) kill -9 $PPID;; esac
exit $code
`;

interface Kill {
  /** The start of the manager call after which the child dies. */
  readonly at?: string | undefined;
  /** The end of the path after whose writing the child dies. */
  readonly afterWrite?: string | undefined;
}

/** A machine in a folder: the service files in `units`, the manager's state beside them. */
async function machine() {
  const root = realpathSync(await tempRoot("operad-fake-manager-"));
  const units = join(root, "units");
  const log = join(root, "calls.log");
  for (const folder of ["bin", "units", "enabled", "loaded"]) mkdirSync(join(root, folder));
  for (const name of ["launchctl", "systemctl"]) {
    writeFileSync(join(root, "bin", name), script(name));
    chmodSync(join(root, "bin", name), 0o755);
  }
  const marks = (kind: "enabled" | "loaded") => ({
    all: (): string[] => readdirSync(join(root, kind)).sort(),
    set(labels: readonly string[]): void {
      for (const label of readdirSync(join(root, kind))) rmSync(join(root, kind, label));
      for (const label of labels) writeFileSync(join(root, kind, label), "");
    },
  });
  return {
    units,
    enabled: marks("enabled"),
    loaded: marks("loaded"),
    /** Runs the job in a child of its own, and says how it ended. */
    async run(job: unknown, kill: Kill = {}): Promise<NodeJS.Signals | number> {
      const child = Bun.spawn({
        cmd: [process.execPath, CHILD, JSON.stringify(job)],
        env: {
          PATH: `${join(root, "bin")}:/usr/bin:/bin`,
          FAKE_STATE: root,
          FAKE_LOG: log,
          FAKE_KILL_AT: kill.at ?? "never",
          ...(kill.afterWrite === undefined ? {} : { KILL_AFTER_WRITE: kill.afterWrite }),
        },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "inherit",
      });
      await child.exited;
      return child.signalCode ?? child.exitCode ?? -1;
    },
    calls: (): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
  };
}

type Machine = Awaited<ReturnType<typeof machine>>;
type Platform = "darwin" | "linux";

const fileOf = (platform: Platform, label: string): string => `${label}.${platform === "darwin" ? "plist" : "service"}`;

function spec(platform: NodeJS.Platform, label: string, serviceDir: string, replaces?: string): ServiceSpec {
  return {
    platform,
    label,
    serviceDir,
    replaces,
    program: ["/opt/bun", "/src/bin/operad.ts"],
    arguments: ["node", "run", "--dir", DIR],
    home: DIR,
    port: 0,
    path: "/usr/bin",
  };
}

/** A machine with the earlier service installed and running, on Linux with a drop-in folder. */
async function withEarlier(platform: Platform): Promise<Machine> {
  const at = await machine();
  const text = platform === "darwin" ? launchAgentText : systemdUnitText;
  writeFileSync(join(at.units, fileOf(platform, OLD)), text(spec(platform, OLD, at.units)));
  if (platform === "linux") {
    mkdirSync(join(at.units, `${OLD}.service.d`));
    writeFileSync(join(at.units, `${OLD}.service.d`, "path.conf"), DROP_IN);
    at.enabled.set([OLD]);
  }
  at.loaded.set([OLD]);
  return at;
}

/** Only the new service is left: enabled, its file there, nothing else loaded, the drop-ins with it. */
function expectMoved(at: Machine, platform: Platform, where: string): void {
  const files = platform === "darwin" ? [fileOf(platform, NEW)] : [fileOf(platform, NEW), `${NEW}.service.d`];
  expect([where, readdirSync(at.units).sort()]).toEqual([where, files]);
  expect([where, at.loaded.all()]).toEqual([where, [NEW]]);
  if (platform === "linux") {
    expect([where, at.enabled.all()]).toEqual([where, [NEW]]);
    expect(readFileSync(join(at.units, `${NEW}.service.d`, "path.conf"), "utf8")).toBe(DROP_IN);
  }
}

const uid = process.getuid?.() ?? 0;

/** Every step of each way over that changes something. */
const CUTS: Readonly<Record<Platform, readonly (Kill & { readonly step: string })[]>> = {
  darwin: [
    { step: "new plist written", afterWrite: `${NEW}.plist` },
    { step: "new one bootstrapped", at: "launchctl bootstrap" },
    { step: "old one booted out", at: `launchctl bootout gui/${uid}/${OLD}` },
  ],
  linux: [
    { step: "drop-ins copied", afterWrite: `${NEW}.service.d/path.conf` },
    { step: "unit written", afterWrite: `${NEW}.service` },
    { step: "enabled", at: "systemctl --user enable" },
    { step: "old one disabled", at: "systemctl --user disable" },
    { step: "started", at: "systemctl --user start" },
  ],
};

describe("a worker node's daemon killed in the middle of its own way over", () => {
  const move = (platform: Platform, at: Machine, running: string) => ({ kind: "move", spec: spec(platform, NEW, at.units, OLD), dir: DIR, running });

  test("the next start finishes it: after the service starts the daemon again, and after a reboot under either service that starts then", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      for (const cut of CUTS[platform]) {
        for (const next of ["restarted", OLD, NEW]) {
          const at = await withEarlier(platform);
          const where = `${platform}, ${cut.step}, then ${next}`;
          expect([where, await at.run(move(platform, at, OLD), cut)]).toEqual([where, "SIGKILL"]);
          let running: string;
          if (next === "restarted") {
            // The service that is still loaded starts its daemon again.
            running = at.loaded.all().includes(OLD) ? OLD : NEW;
          } else {
            // A reboot: launchd loads every agent file, systemd starts what is enabled.
            const starts = platform === "darwin" ? [OLD, NEW].filter((label) => existsSync(join(at.units, fileOf(platform, label)))) : at.enabled.all();
            expect([where, starts.length > 0]).toEqual([where, true]);
            if (!starts.includes(next)) continue;
            at.loaded.set(starts);
            running = next;
          }
          const ended = await at.run(move(platform, at, running));
          // It moved: the manager starts the new service's daemon, which removes what is left.
          if (ended === 3) expect([where, await at.run(move(platform, at, NEW))]).toEqual([where, 0]);
          else expect([where, running, ended]).toEqual([where, NEW, 0]);
          expectMoved(at, platform, where);
        }
      }
    }
  });

  test("the new service's daemon killed while it removes the old one finishes at its next start", async () => {
    for (const [platform, at_] of [
      ["darwin", `launchctl bootout gui/${uid}/${OLD}`],
      ["linux", "systemctl --user disable --now"],
      ["linux", "systemctl --user daemon-reload"],
    ] as const) {
      const at = await withEarlier(platform);
      expect(await at.run(move(platform, at, OLD))).toBe(3);
      expect(await at.run(move(platform, at, NEW), { at: at_ })).toBe("SIGKILL");
      expect(await at.run(move(platform, at, NEW))).toBe(0);
      expectMoved(at, platform, `${platform}, ${at_}`);
    }
  });
});

describe("a process killed between two steps of the way over", () => {
  test("serve install: the next run finishes it, with launchd and with systemd", async () => {
    const cuts: Readonly<Record<Platform, readonly Kill[]>> = {
      darwin: [{ at: `launchctl bootout gui/${uid}/${OLD}` }, { afterWrite: `${NEW}.plist` }, { at: "launchctl bootstrap" }],
      linux: [
        { afterWrite: `${NEW}.service.d/path.conf` },
        { at: "systemctl --user disable" },
        { at: "systemctl --user daemon-reload" },
        { afterWrite: `${NEW}.service` },
        { at: "systemctl --user enable" },
      ],
    };
    for (const platform of ["darwin", "linux"] as const) {
      for (const cut of cuts[platform]) {
        const at = await withEarlier(platform);
        const where = `${platform}, ${cut.at ?? cut.afterWrite}`;
        const job = { kind: "install", spec: spec(platform, NEW, at.units, OLD) };
        expect([where, await at.run(job, cut)]).toEqual([where, "SIGKILL"]);
        expect([where, at.loaded.all().length < 2]).toEqual([where, true]);
        expect([where, await at.run(job)]).toEqual([where, 0]);
        expectMoved(at, platform, where);
      }
    }
  });

  test("the desktop app: the next start finishes it", async () => {
    for (const cut of ["launchctl bootout gui", "launchctl print", "launchctl bootstrap"]) {
      const at = await machine();
      const root = realpathSync(await tempRoot("operad-app-move-"));
      const into = join(root, "copies");
      const from = join(root, "app");
      for (const folder of [from, join(into, "1.0.0")]) {
        const version = folder === from ? "1.0.1" : "1.0.0";
        mkdirSync(dirname(programOf(folder).script), { recursive: true });
        writeFileSync(programOf(folder).bun, "");
        writeFileSync(programOf(folder).script, "");
        writeFileSync(join(folder, "server.json"), JSON.stringify({ version }));
      }
      const installed = programOf(join(into, "1.0.0"));
      writeFileSync(join(at.units, `${OLD}.plist`), launchAgentText({ ...spec("darwin", OLD, at.units), program: [installed.bun, installed.script] }));
      const job = { kind: "prepare", options: { from, into, label: NEW, replaces: OLD, serviceDir: at.units } };
      expect([cut, await at.run(job, { at: cut })]).toEqual([cut, "SIGKILL"]);
      // Never two agent files to load at login.
      expect(readdirSync(at.units).filter((name) => name.endsWith(".plist")).length).toBeLessThan(2);
      expect([cut, await at.run(job)]).toEqual([cut, 0]);
      expect([cut, readdirSync(at.units)]).toEqual([cut, [`${NEW}.plist`]]);
      const plist = readFileSync(join(at.units, `${NEW}.plist`), "utf8");
      expect(plist).toContain(`<string>${NEW}</string>`);
      expect(plist).toContain(programOf(join(into, "1.0.1")).script);
      expect(at.calls()).toContain(`launchctl bootstrap gui/${uid} ${join(at.units, `${NEW}.plist`)}`);
    }
  });
});
