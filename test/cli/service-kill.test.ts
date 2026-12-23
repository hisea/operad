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

/**
 * `launchctl` and `systemctl` that log what they are asked, hold nothing
 * loaded, and at the call named by FAKE_KILL_AT kill the process that asked.
 */
async function fakeManager() {
  const root = await tempRoot("operad-fake-bin-");
  const log = join(root, "calls.log");
  for (const name of ["launchctl", "systemctl"]) {
    const file = join(root, name);
    writeFileSync(
      file,
      `#!/bin/sh
echo "${name} $*" >> "$FAKE_LOG"
case "${name} $*" in "$FAKE_KILL_AT"*) kill -9 $PPID; exit 1;; esac
case "$*" in print*) exit 113;; esac
`,
    );
    chmodSync(file, 0o755);
  }
  return {
    log,
    /** Runs the job in a child of its own; `killAt` is the start of the call that kills it. */
    async run(job: unknown, killAt?: string): Promise<NodeJS.Signals | number> {
      rmSync(log, { force: true });
      const child = Bun.spawn({
        cmd: [process.execPath, CHILD, JSON.stringify(job)],
        env: { PATH: `${root}:/usr/bin:/bin`, FAKE_LOG: log, FAKE_KILL_AT: killAt ?? "never" },
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      });
      await child.exited;
      return child.signalCode ?? child.exitCode ?? -1;
    },
    calls: (): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
  };
}

function spec(platform: NodeJS.Platform, label: string, serviceDir: string, replaces?: string): ServiceSpec {
  return { platform, label, serviceDir, replaces, program: ["/opt/bun", "/src/bin/operad.ts"], home: "/home/me/.operad", port: 8766, path: "/usr/bin" };
}

describe("a process killed between two steps of the way over", () => {
  test("serve install: the next run finishes it, with launchd and with systemd", async () => {
    const cases = [
      { platform: "darwin", file: (label: string) => `${label}.plist`, text: launchAgentText, cuts: [`launchctl bootout gui`, "launchctl bootstrap"] },
      {
        platform: "linux",
        file: (label: string) => `${label}.service`,
        text: systemdUnitText,
        cuts: ["systemctl --user disable", "systemctl --user daemon-reload", "systemctl --user enable"],
      },
    ] as const;
    for (const one of cases) {
      for (const cut of one.cuts) {
        const manager = await fakeManager();
        const units = await tempRoot("operad-units-");
        writeFileSync(join(units, one.file(OLD)), one.text(spec(one.platform, OLD, units)));
        const job = { kind: "install", spec: spec(one.platform, NEW, units, OLD) };
        expect([cut, await manager.run(job, cut)]).toEqual([cut, "SIGKILL"]);
        expect([cut, await manager.run(job)]).toEqual([cut, 0]);
        expect([cut, readdirSync(units)]).toEqual([cut, [one.file(NEW)]]);
      }
    }
  });

  test("the desktop app: the next start finishes it", async () => {
    for (const cut of ["launchctl bootout gui", "launchctl print", "launchctl bootstrap"]) {
      const manager = await fakeManager();
      const root = realpathSync(await tempRoot("operad-app-move-"));
      const into = join(root, "copies");
      const services = join(root, "services");
      mkdirSync(services);
      const from = join(root, "app");
      for (const folder of [from, join(into, "1.0.0")]) {
        const version = folder === from ? "1.0.1" : "1.0.0";
        mkdirSync(dirname(programOf(folder).script), { recursive: true });
        writeFileSync(programOf(folder).bun, "");
        writeFileSync(programOf(folder).script, "");
        writeFileSync(join(folder, "server.json"), JSON.stringify({ version }));
      }
      const installed = programOf(join(into, "1.0.0"));
      writeFileSync(join(services, `${OLD}.plist`), launchAgentText({ ...spec("darwin", OLD, services), program: [installed.bun, installed.script] }));
      const job = { kind: "prepare", options: { from, into, label: NEW, replaces: OLD, serviceDir: services } };
      expect([cut, await manager.run(job, cut)]).toEqual([cut, "SIGKILL"]);
      // Never two agent files to load at login.
      expect(readdirSync(services).filter((name) => name.endsWith(".plist")).length).toBeLessThan(2);
      expect([cut, await manager.run(job)]).toEqual([cut, 0]);
      expect([cut, readdirSync(services)]).toEqual([cut, [`${NEW}.plist`]]);
      const plist = readFileSync(join(services, `${NEW}.plist`), "utf8");
      expect(plist).toContain(`<string>${NEW}</string>`);
      expect(plist).toContain(programOf(join(into, "1.0.1")).script);
      expect(manager.calls()).toContain(`launchctl bootstrap gui/${process.getuid?.() ?? 0} ${join(services, `${NEW}.plist`)}`);
    }
  });
});
